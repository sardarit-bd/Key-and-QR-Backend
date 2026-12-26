import crypto from "crypto";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import orderRepository from "./order.repository.js";
import giftWorkflowService, { computeMessageGroupHash } from "../gift/giftWorkflow.service.js";
import tagRepository from "../tag/tag.repository.js";
import productRepository from "../product/product.repository.js";
import stripe from "../../config/stripe.js";
import env from "../../config/env.js";
import Order from "./order.model.js";
import Tag from "../tag/tag.model.js";
import mongoose from "mongoose";
import pendingQuoteRepository from "../pendingQuote/pendingQuote.repository.js";
import PAYMENT_CONFIG from "../../config/payment.config.js";
import PAYMENT_STATUS from "../../config/paymentStatus.js";
import sendEmail from "../../utils/sendEmail.js";
import {
  orderConfirmationTemplate,
  adminNewOrderAlertTemplate,
  shippingConfirmationTemplate,
} from "../../templates/emailTemplates.js";
import logger from "../../utils/logger.js";
import { generateGuestAccessToken } from "../../utils/jwt.js";
import User from "../../models/user.model.js";
import Quote from "../quote/quote.model.js";
import QuoteAssignment from "../quoteAssignment/quoteAssignment.model.js";
import { enqueueOutboxEvent, triggerOutboxWakeup } from "../outbox/outbox.service.js";
import { OUTBOX_EVENT_TYPES } from "../../jobs/outboxWorker.job.js";
import PendingQuote from "../../models/pendingQuote.model.js";
import ReceivedQuote from "../received-quote/receivedQuote.model.js";
import scanRepository from "../scan/scan.repository.js";
import {
  isValidPreClaimInitialScan,
  buildBackfillReceivedQuotePayload,
} from "./giftClaimInitialQuote.utils.js";
import { getDayKey } from "../../utils/dateUtils.js";

// ============================================================
// HELPER: Build order items from cart
// ============================================================

const buildOrderItems = async (items, isGuest = false) => {
  if (!items || items.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "At least one item is required");
  }

  // Validate unique products
  const productIds = items.map((item) => item.productId);
  const uniqueIds = new Set(productIds);
  if (uniqueIds.size !== productIds.length) {
    throw new AppError(httpStatus.BAD_REQUEST, "Duplicate products in cart");
  }

  const orderItems = [];
  let subtotal = 0;

  for (const item of items) {
    // Validate product exists
    const product = await productRepository.getProductById(item.productId);
    if (!product) {
      throw new AppError(
        httpStatus.NOT_FOUND,
        `Product ${item.productId} not found`,
      );
    }

    // Validate stock
    if (product.stock < (item.quantity || 1)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Not enough stock for ${product.name}. Available: ${product.stock}`,
      );
    }

    const unitPrice = product.price;
    const quantity = item.quantity || 1;
    const itemSubtotal = unitPrice * quantity;
    subtotal += itemSubtotal;

    orderItems.push({
      product: product._id,
      quantity: quantity,
      unitPrice: unitPrice,
      subtotal: itemSubtotal,
      purchaseType: item.purchaseType || "self",
      giftOption:
        item.purchaseType === "gift" ? item.giftOption || "same" : "same",
      giftMessage:
        item.purchaseType === "gift" ? item.giftMessage || null : null,
      giftMessages:
        item.purchaseType === "gift" && Array.isArray(item.giftMessages)
          ? item.giftMessages
          : [],
      assignedTags: [],
    });
  }

  return { items: orderItems, subtotal };
};

// ============================================================
// HELPER: Calculate order totals
// ============================================================

const calculateTotals = (subtotal, shippingCost = 0, discount = 0) => {
  const grandTotal = subtotal + shippingCost - discount;
  return {
    subtotal,
    shippingCost,
    discount,
    grandTotal: Math.max(grandTotal, 0),
  };
};

// ============================================================
// HELPER: Create Stripe line items
// ============================================================

const createStripeLineItems = (order) => {
  const lineItems = [];

  // Multi-product: use items
  if (order.items && order.items.length > 0) {
    for (const item of order.items) {
      const product = item.product || {};
      lineItems.push({
        price_data: {
          currency: PAYMENT_CONFIG.getCurrency(),
          product_data: {
            name: product.name || "Product",
            images: product.image?.url ? [product.image.url] : [],
          },
          unit_amount: Math.round(item.unitPrice * 100),
        },
        quantity: item.quantity,
      });
    }
  } else if (order.product) {
    // Legacy: single product
    const product = order.product || {};
    lineItems.push({
      price_data: {
        currency: PAYMENT_CONFIG.getCurrency(),
        product_data: {
          name: product.name || "Product",
          images: product.image?.url ? [product.image.url] : [],
        },
        unit_amount: Math.round((order.product.price || 0) * 100),
      },
      quantity: order.quantity || 1,
    });
  }

  // Include shipping charge if present
  if (order.shippingCost && order.shippingCost > 0) {
    lineItems.push({
      price_data: {
        currency: PAYMENT_CONFIG.getCurrency(),
        product_data: {
          name: "Shipping",
        },
        unit_amount: Math.round(order.shippingCost * 100),
      },
      quantity: 1,
    });
  }

  return lineItems;
};

// ============================================================
// HELPER: Get product stock with caching (for backend)
// ============================================================

const _stockCache = new Map();
const _STOCK_CACHE_TTL = 5000;

const getCachedStock = async (productId) => {
  const cacheKey = `stock_${productId}`;
  const cached = _stockCache.get(cacheKey);

  if (cached && Date.now() - cached.timestamp < _STOCK_CACHE_TTL) {
    return cached.stock;
  }

  const product = await productRepository.getProductById(productId);
  const stock = product?.stock || 0;

  _stockCache.set(cacheKey, {
    stock,
    timestamp: Date.now(),
  });

  return stock;
};

const invalidateStockCache = (productId) => {
  const cacheKey = `stock_${productId}`;
  _stockCache.delete(cacheKey);
};

// ============================================================
// HELPER: Safely retrieve all tag IDs for an order
// ============================================================

export const getOrderTagIds = async (orderId, orderDoc = null) => {
  const tagIds = new Set();
  if (orderId) {
    try {
      const tagsByOrder = await Tag.find({ assignedOrderId: orderId }).select("_id");
      for (const t of tagsByOrder) {
        tagIds.add(t._id.toString());
      }
    } catch {}
  }
  if (orderDoc) {
    if (orderDoc.items && Array.isArray(orderDoc.items)) {
      for (const item of orderDoc.items) {
        if (item.assignedTags && Array.isArray(item.assignedTags)) {
          for (const t of item.assignedTags) {
            const id = t?._id?.toString() || t?.toString();
            if (id) tagIds.add(id);
          }
        }
      }
    }
    if (orderDoc.assignedTags && Array.isArray(orderDoc.assignedTags)) {
      for (const item of orderDoc.assignedTags) {
        const id = item?.tag?._id?.toString() || item?.tag?.toString() || item?._id?.toString() || item?.toString();
        if (id) tagIds.add(id);
      }
    }
    if (orderDoc.assignedTag) {
      const id = orderDoc.assignedTag?._id?.toString() || orderDoc.assignedTag?.toString();
      if (id) tagIds.add(id);
    }
  }
  return Array.from(tagIds);
};

/**
 * Resolve total required physical tag count for an order (multi-item or legacy quantity).
 */
const getOrderRequiredQty = (order) => {
  if (order?.items && order.items.length > 0) {
    return order.items.reduce((sum, item) => sum + (item.quantity || 1), 0);
  }
  return order?.quantity || 1;
};

/**
 * Derive accurate fulfillmentStatus from tagAssignmentStatus.
 */
const resolveFulfillmentStatusForAssignment = (tagAssignmentStatus) => {
  if (tagAssignmentStatus === "complete") return "assigned";
  if (tagAssignmentStatus === "partial") return "partially_assigned";
  return "pending";
};

/**
 * Single source of truth for Tag.owner when assigning a physical tag to an order:
 * - Gift orders: ALWAYS null until the intended recipient explicitly claims the tag.
 * - Unpaid/non-paid orders: ALWAYS null (payment must be verified first).
 * - Paid personal orders with a logged-in buyer: order.user.
 * - Paid guest personal orders: null until claimed after email verification.
 */
const resolveTagOwnerForOrder = (order) => {
  if (!order) return null;
  if (order.purchaseType === "gift") return null;
  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) return null;
  return order.user || null;
};

// ============================================================
// HELPER: Centralized & Atomic Inventory Management
// ============================================================

/**
 * Atomically deduct inventory for all items in an order.
 * Idempotent: Skips if order.isStockDeducted is already true.
 */
const deductOrderInventory = async (order, session = null) => {
  if (order.isStockDeducted) {
    logger.info(`Inventory already deducted for order ${order._id} — skipping duplicate deduction`);
    return order;
  }

  const itemsToDeduct = (order.items && order.items.length > 0)
    ? order.items
    : (order.product ? [{ product: order.product, quantity: order.quantity || 1 }] : []);

  for (const item of itemsToDeduct) {
    const prodId = item.product?._id || item.product;
    const qty = item.quantity || 1;
    const updatedProduct = await productRepository.decreaseStock(prodId, qty, session);
    if (!updatedProduct) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Not enough stock available for product ID: ${prodId}`
      );
    }
    invalidateStockCache(prodId);
  }

  order.isStockDeducted = true;
  order.stockDeductedAt = new Date();
  return order;
};

/**
 * Atomically restore inventory for all items in an order upon cancellation/return/refund.
 * Idempotent: Only restores if order.isStockDeducted is true.
 */
const restoreOrderInventory = async (order, session = null) => {
  if (!order.isStockDeducted) {
    logger.info(`Inventory was not deducted for order ${order._id} — skipping restock`);
    return order;
  }

  const itemsToRestore = (order.items && order.items.length > 0)
    ? order.items
    : (order.product ? [{ product: order.product, quantity: order.quantity || 1 }] : []);

  for (const item of itemsToRestore) {
    const prodId = item.product?._id || item.product;
    const qty = item.quantity || 1;
    await productRepository.increaseStock(prodId, qty, session);
    invalidateStockCache(prodId);
  }

  order.isStockDeducted = false;
  return order;
};

// ============================================================
// PRIVATE HELPER FUNCTIONS
// ============================================================

/**
 * Build shipping address from payload
 */
const buildShippingAddress = (payload) => ({
  fullName: payload.fullName || payload.shippingAddress?.fullName || null,
  email: payload.email || payload.shippingAddress?.email || null,
  phone: payload.phone || payload.shippingAddress?.phone || null,
  address: payload.address || payload.shippingAddress?.address || null,
  city: payload.city || payload.shippingAddress?.city || null,
  state: payload.state || payload.shippingAddress?.state || null,
  postalCode: payload.postalCode || payload.shippingAddress?.postalCode || null,
  country: payload.country || payload.shippingAddress?.country || null,
});

/**
 * Build guest customer data from payload
 */
const buildGuestCustomer = (payload) => ({
  fullName: payload.guestCustomer?.fullName || payload.fullName || null,
  email: payload.guestCustomer?.email || payload.email || null,
  phone: payload.guestCustomer?.phone || payload.phone || null,
});

/**
 * Ensure order tags are editable
 */
const ensureOrderTagsEditable = (order) => {
  if (["shipped", "delivered"].includes(order.fulfillmentStatus)) {
    throw new AppError(
      400,
      "Tags cannot be changed after the order has been shipped or delivered",
    );
  }

  if (["cancelled", "returned"].includes(order.fulfillmentStatus)) {
    throw new AppError(
      400,
      "Tags cannot be manually changed for cancelled or returned orders",
    );
  }
};

/**
 * Get tag ID from various formats
 */
const getTagId = (item) => {
  const value = item?.tag || item;
  if (!value) return null;
  if (value._id) return value._id.toString();
  return value.toString();
};

/**
 * Build tag assignment status — single source of truth
 * Used by: webhook, admin assignment, manual update, unassign
 */
const buildTagAssignmentStatus = (assignedCount, requiredQty) => {
  if (assignedCount === 0) return "pending_assignment";
  if (assignedCount < requiredQty) return "partial";
  return "complete";
};

/**
 * Ensure tag is available for order assignment
 */
const ensureTagAvailableForOrder = async (tagId, orderId, orderUserId) => {
  const tag = await tagRepository.findById(tagId);

  if (!tag) {
    throw new AppError(404, "Tag not found");
  }

  if (!tag.isActive) {
    throw new AppError(400, "This tag is disabled");
  }

  if (tag.assignedOrderId && tag.assignedOrderId.toString() !== orderId.toString()) {
    throw new AppError(400, "This tag is already assigned to another order");
  }

  if (tag.owner && (!orderUserId || tag.owner.toString() !== orderUserId.toString())) {
    throw new AppError(
      400,
      "This tag is already assigned to another user/order",
    );
  }

  const existingOrderWithTag = await Order.findOne({
    _id: { $ne: orderId },
    fulfillmentStatus: { $nin: ["cancelled", "returned"] },
    $or: [{ assignedTag: tagId }, { "assignedTags.tag": tagId }],
  });

  if (existingOrderWithTag) {
    throw new AppError(
      400,
      "This tag is already assigned to another active order",
    );
  }

  return tag;
};

/**
 * Build checkout metadata for Stripe
 */
const buildCheckoutMetadata = (order) => {
  const metadata = {
    orderId: order._id.toString(),
  };

  if (order.user) {
    metadata.userId = order.user.toString();
  }

  if (order.isGuestOrder && order.guestCustomer) {
    metadata.guestEmail = order.guestCustomer.email;
    metadata.guestName = order.guestCustomer.fullName;
    metadata.isGuestOrder = "true";
  }

  return metadata;
};

/**
 * Get customer email for Stripe
 */
const getCustomerEmail = (order) => {
  return order.isGuestOrder ? order.guestCustomer?.email : order.user?.email;
};

/**
 * Handle existing order update for checkout
 */
const handleExistingOrder = async (userId, payload, isGuest) => {
  const order = await orderRepository.findById(payload.orderId);

  if (!order) {
    throw new AppError(httpStatus.NOT_FOUND, "Order not found");
  }

  // Authorization check
  if (!isGuest) {
    if (order.user.toString() !== userId.toString()) {
      throw new AppError(httpStatus.FORBIDDEN, "Unauthorized");
    }
  } else {
    if (order.guestCustomer?.email !== payload.guestCustomer?.email) {
      throw new AppError(httpStatus.FORBIDDEN, "Invalid guest access");
    }
  }

  if (order.paymentStatus === "paid") {
    throw new AppError(httpStatus.BAD_REQUEST, "Order already paid");
  }

  // Update shipping address if provided
  if (payload.address || payload.fullName) {
    const shippingAddress = {
      fullName: payload.fullName || order.shippingAddress?.fullName,
      email: payload.email || order.shippingAddress?.email,
      phone: payload.phone || order.shippingAddress?.phone,
      address: payload.address || order.shippingAddress?.address,
      city: payload.city || order.shippingAddress?.city,
      postalCode: payload.postalCode || order.shippingAddress?.postalCode,
      country: payload.country || order.shippingAddress?.country,
    };
    await orderRepository.updateOrder(payload.orderId, { shippingAddress });

    // Also update guest customer if guest
    if (isGuest && payload.guestCustomer) {
      await orderRepository.updateOrder(payload.orderId, {
        guestCustomer: {
          fullName: payload.guestCustomer.fullName || shippingAddress.fullName,
          email: payload.guestCustomer.email || shippingAddress.email,
          phone: payload.guestCustomer.phone || shippingAddress.phone,
        },
      });
    }
  }

  return order;
};

// ============================================================
// PUBLIC SERVICE FUNCTIONS
// ============================================================

/**
 * Create Order (Supports both Guest & Authenticated)
 */

const createOrder = async (userId, payload, isGuest = false) => {
  let items = [];
  let subtotal = 0;

  // ************* Multi-product checkout *************
  if (payload.items && payload.items.length > 0) {
    // Validate unique products
    const productIds = payload.items.map(
      (item) => item.productId || item.product,
    );
    const uniqueIds = new Set(productIds);
    if (uniqueIds.size !== productIds.length) {
      throw new AppError(httpStatus.BAD_REQUEST, "Duplicate products in cart");
    }

    // Parallel product validation and price calculation
    const productChecks = payload.items.map(async (item) => {
      // Support both productId and product field names
      const productId = item.productId || item.product;

      const product = await productRepository.getProductById(productId);
      if (!product) {
        throw new AppError(
          httpStatus.NOT_FOUND,
          `Product ${productId} not found`,
        );
      }

      // Check stock
      const stock = await getCachedStock(productId);
      if (stock < (item.quantity || 1)) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          `Not enough stock for ${product.name}. Available: ${stock}`,
        );
      }

      const quantity = item.quantity || 1;
      const unitPrice = product.price;
      const itemSubtotal = unitPrice * quantity;

      return {
        product: product._id,
        quantity: quantity,
        unitPrice: unitPrice,
        subtotal: itemSubtotal,
        purchaseType: item.purchaseType || "self",
        giftOption:
          item.purchaseType === "gift" ? item.giftOption || "same" : "same",
        giftMessage:
          item.purchaseType === "gift" ? item.giftMessage || null : null,
        giftMessages:
          item.purchaseType === "gift" && Array.isArray(item.giftMessages)
            ? item.giftMessages
            : [],
        assignedTags: [],
      };
    });

    const results = await Promise.all(productChecks);
    items = results;

    // Calculate subtotal
    subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
  }
  // ************* Legacy: single product checkout *************
  else if (payload.productId) {
    const product = await productRepository.getProductById(payload.productId);
    if (!product) {
      throw new AppError(httpStatus.NOT_FOUND, "Product not found");
    }

    const stock = await getCachedStock(payload.productId);
    if (stock < (payload.quantity || 1)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Not enough stock available");
    }

    const quantity = payload.quantity || 1;
    const unitPrice = product.price;
    subtotal = unitPrice * quantity;

    items = [
      {
        product: product._id,
        quantity: quantity,
        unitPrice: unitPrice,
        subtotal: subtotal,
        purchaseType: payload.purchaseType || "self",
        giftOption:
          payload.purchaseType === "gift" ? payload.giftOption || "same" : "same",
        giftMessage:
          payload.purchaseType === "gift" ? payload.giftMessage || null : null,
        giftMessages:
          payload.purchaseType === "gift" && Array.isArray(payload.giftMessages)
            ? payload.giftMessages
            : [],
        assignedTags: [],
      },
    ];
  } else {
    throw new AppError(httpStatus.BAD_REQUEST, "No products specified");
  }

  // ************* Calculate order totals *************
  const totals = calculateTotals(subtotal, 0, 0);

  // ************* Build shipping address *************
  const shippingAddress = {
    fullName: payload.fullName || payload.shippingAddress?.fullName || null,
    email: payload.email || payload.shippingAddress?.email || null,
    phone: payload.phone || payload.shippingAddress?.phone || null,
    address: payload.address || payload.shippingAddress?.address || null,
    city: payload.city || payload.shippingAddress?.city || null,
    state: payload.state || payload.shippingAddress?.state || null,
    postalCode:
      payload.postalCode || payload.shippingAddress?.postalCode || null,
    country: payload.country || payload.shippingAddress?.country || null,
  };

  // ************* Build guest customer data *************
  let guestCustomer = null;
  if (isGuest) {
    guestCustomer = {
      fullName: payload.guestCustomer?.fullName || payload.fullName || null,
      email: payload.guestCustomer?.email || payload.email || null,
      phone: payload.guestCustomer?.phone || payload.phone || null,
    };
  }

  // ************* Resolve unified gift message from payload root or items *************
  const fallbackGiftItem = items.find(
    (i) =>
      i.purchaseType === "gift" &&
      i.giftMessage &&
      typeof i.giftMessage === "string" &&
      i.giftMessage.trim() !== ""
  );
  const resolvedGiftMessage =
    payload.giftMessage &&
      typeof payload.giftMessage === "string" &&
      payload.giftMessage.trim() !== ""
      ? payload.giftMessage.trim()
      : fallbackGiftItem?.giftMessage?.trim() || null;

  const resolvedGiftSenderName =
    payload.giftSenderName && typeof payload.giftSenderName === "string" && payload.giftSenderName.trim() !== ""
      ? payload.giftSenderName.trim()
      : (payload.senderName && typeof payload.senderName === "string" && payload.senderName.trim() !== ""
          ? payload.senderName.trim()
          : null);

  const resolvedGiftOption =
    payload.giftOption ||
    (items.some((i) => i.giftOption === "different") ? "different" : "same");

  let resolvedGiftMessages = [];
  if (Array.isArray(payload.giftMessages) && payload.giftMessages.length > 0) {
    resolvedGiftMessages = payload.giftMessages;
  } else {
    const giftItemsWithMessages = items.filter(
      (i) => i.purchaseType === "gift" && Array.isArray(i.giftMessages) && i.giftMessages.length > 0
    );
    if (giftItemsWithMessages.length > 0) {
      resolvedGiftMessages = giftItemsWithMessages.flatMap((i) => i.giftMessages);
    }
  }

  if (resolvedGiftOption === "different" && resolvedGiftMessages.length > 0) {
    resolvedGiftMessages = resolvedGiftMessages.map((gm, idx) => ({
      tagIndex: Number(gm.tagIndex) || idx + 1,
      recipientName: gm.recipientName ? String(gm.recipientName).trim() : null,
      message: String(gm.message || "").trim(),
      assignedTag: gm.assignedTag || null,
      quote: gm.quote || null,
    }));
  }

  const isGiftOrder =
    payload.purchaseType === "gift" ||
    Boolean(resolvedGiftMessage) ||
    resolvedGiftMessages.length > 0 ||
    items.some((i) => i.purchaseType === "gift");

  // ************* Build order data *************
  const orderData = {
    user: userId || null,
    guestCustomer,
    items,
    subtotal: totals.subtotal,
    shippingCost: totals.shippingCost,
    discount: totals.discount,
    grandTotal: totals.grandTotal,
    purchaseType: isGiftOrder ? "gift" : (payload.purchaseType || "self"),
    giftOption: resolvedGiftOption,
    giftMessage: isGiftOrder ? resolvedGiftMessage : null,
    giftMessages: isGiftOrder ? resolvedGiftMessages : [],
    giftMessageStatus:
      isGiftOrder && (resolvedGiftMessage || resolvedGiftMessages.length > 0)
        ? "pending"
        : "none",
    giftStatus: isGiftOrder ? "pending_claim" : "none",
    giftSenderName: isGiftOrder ? (resolvedGiftSenderName || null) : null,
    shippingAddress,
    isGuestOrder: isGuest,
    idempotencyKey: payload.idempotencyKey || null,
    idempotencyPayloadHash: payload.idempotencyPayloadHash || null,
    // Legacy fields for backward compatibility
    product: items[0]?.product || null,
    quantity: items[0]?.quantity || 1,
    assignedTag: null,
    assignedTags: [],
  };

  // ************* Create order *************
  const order = await orderRepository.createOrder(orderData);

  // Gift messages remain attached to the Order while unpaid and only enter
  // the Admin PendingQuote workflow once Stripe payment is confirmed.
  return order;
};

/**
 * Create Checkout (Supports both Guest & Authenticated)
 */
const createCheckout = async (userId, payload, isGuest = false) => {
  let order;

  if (payload.orderId) {
    order = await orderRepository.findById(payload.orderId);
    if (!order) {
      throw new AppError(httpStatus.NOT_FOUND, "Order not found");
    }

    // Authorization check
    if (!isGuest) {
      if (order.user?.toString() !== userId?.toString()) {
        throw new AppError(httpStatus.FORBIDDEN, "Unauthorized");
      }
    } else {
      if (order.guestCustomer?.email !== payload.guestCustomer?.email) {
        throw new AppError(httpStatus.FORBIDDEN, "Invalid guest access");
      }
    }

    if (order.paymentStatus === PAYMENT_STATUS.SUCCEEDED) {
      throw new AppError(httpStatus.BAD_REQUEST, "Order already paid");
    }

    // Update shipping address
    if (payload.address || payload.fullName) {
      const shippingAddress = {
        fullName: payload.fullName || order.shippingAddress?.fullName,
        email: payload.email || order.shippingAddress?.email,
        phone: payload.phone || order.shippingAddress?.phone,
        address: payload.address || order.shippingAddress?.address,
        city: payload.city || order.shippingAddress?.city,
        state: payload.state || payload.shippingAddress?.state || order.shippingAddress?.state || null,
        postalCode: payload.postalCode || order.shippingAddress?.postalCode,
        country: payload.country || order.shippingAddress?.country,
      };
      await orderRepository.updateOrder(payload.orderId, { shippingAddress });
    }
  } else {
    // Idempotency check: reuse existing pending order only if same idempotencyKey, customer, AND payload
    let idempotencyFilter = null;
    let payloadHash = null;
    if (payload.idempotencyKey) {
      const normalizedForHash = {
        items: Array.isArray(payload.items) ? payload.items : undefined,
        productId: payload.productId || undefined,
        quantity: payload.quantity || undefined,
        purchaseType: payload.purchaseType || "self",
        giftOption: payload.giftOption || "same",
        giftMessage: payload.giftMessage || null,
        giftMessages: Array.isArray(payload.giftMessages) ? payload.giftMessages : undefined,
        shippingAddress: {
          fullName: payload.fullName || payload.shippingAddress?.fullName || null,
          email: (payload.email || payload.shippingAddress?.email || "").toLowerCase().trim() || null,
          phone: payload.phone || payload.shippingAddress?.phone || null,
          address: payload.address || payload.shippingAddress?.address || null,
          city: payload.city || payload.shippingAddress?.city || null,
          state: payload.state || payload.shippingAddress?.state || null,
          postalCode: payload.postalCode || payload.shippingAddress?.postalCode || null,
          country: payload.country || payload.shippingAddress?.country || null,
        },
      };
      payloadHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(normalizedForHash))
        .digest("hex");
      payload = { ...payload, idempotencyPayloadHash: payloadHash };

      idempotencyFilter = {
        idempotencyKey: payload.idempotencyKey,
        paymentStatus: PAYMENT_STATUS.PENDING,
      };
      if (!isGuest && userId) {
        idempotencyFilter.user = userId;
      } else {
        const guestEmail = (payload.guestCustomer?.email || payload.email || "").toLowerCase().trim();
        if (guestEmail) {
          idempotencyFilter["guestCustomer.email"] = guestEmail;
        }
      }
      const existingOrder = await Order.findOne(idempotencyFilter);
      if (existingOrder) {
        if (
          existingOrder.idempotencyPayloadHash &&
          existingOrder.idempotencyPayloadHash !== payloadHash
        ) {
          throw new AppError(
            httpStatus.CONFLICT,
            "Idempotency key already used with a different checkout payload."
          );
        }
        return existingOrder;
      }
    }

    try {
      order = await createOrder(userId, payload, isGuest);
    } catch (createErr) {
      // Concurrency recovery: if a simultaneous request inserted the same idempotencyKey first
      if (
        createErr?.code === 11000 &&
        idempotencyFilter &&
        (createErr?.keyPattern?.idempotencyKey || String(createErr?.message || "").includes("idempotencyKey"))
      ) {
        const racedOrder = await Order.findOne(idempotencyFilter);
        if (racedOrder) {
          if (
            racedOrder.idempotencyPayloadHash &&
            payloadHash &&
            racedOrder.idempotencyPayloadHash !== payloadHash
          ) {
            throw new AppError(
              httpStatus.CONFLICT,
              "Idempotency key already used with a different checkout payload."
            );
          }
          return racedOrder;
        }
        throw new AppError(
          httpStatus.CONFLICT,
          "Duplicate checkout request detected. Please retry."
        );
      }
      throw createErr;
    }
  }

  // Session creation moved to Payment Service
  return order;
};

/**
 * Create Manual Order (Admin Feature)
 */
const createManualOrder = async (payload) => {
  // Support both legacy single-product payload and multi-item payload
  const rawItems =
    Array.isArray(payload.items) && payload.items.length > 0
      ? payload.items
      : [
          {
            productId: payload.productId,
            quantity: payload.quantity || 1,
            purchaseType:
              payload.purchaseType === "gift" ||
              Boolean(payload.giftMessage && payload.giftMessage.trim()) ||
              (Array.isArray(payload.giftMessages) && payload.giftMessages.length > 0)
                ? "gift"
                : "self",
            giftOption: payload.giftOption || "same",
            giftMessage: payload.giftMessage || null,
            giftSenderName: payload.giftSenderName || null,
            giftMessages: Array.isArray(payload.giftMessages) ? payload.giftMessages : [],
          },
        ];

  const items = [];
  let subtotal = 0;
  let totalQuantity = 0;

  for (const raw of rawItems) {
    const product = await productRepository.getProductById(raw.productId || raw.product);
    if (!product) {
      throw new AppError(httpStatus.NOT_FOUND, "Product not found");
    }
    const qty = Math.max(1, Number(raw.quantity) || 1);
    const productDeducted = await productRepository.decreaseStock(product._id, qty);
    if (!productDeducted) {
      throw new AppError(httpStatus.BAD_REQUEST, `Not enough stock available for product ${product.name}`);
    }
    invalidateStockCache(product._id);

    const unitPrice = product.price;
    const itemSubtotal = unitPrice * qty;
    subtotal += itemSubtotal;
    totalQuantity += qty;

    const itemIsGift =
      raw.purchaseType === "gift" ||
      payload.purchaseType === "gift" ||
      Boolean(raw.giftMessage && String(raw.giftMessage).trim()) ||
      (Array.isArray(raw.giftMessages) && raw.giftMessages.length > 0);

    const itemGiftMsg =
      itemIsGift && typeof raw.giftMessage === "string" && raw.giftMessage.trim() !== ""
        ? raw.giftMessage.trim()
        : null;

    items.push({
      product: product._id,
      quantity: qty,
      unitPrice,
      subtotal: itemSubtotal,
      purchaseType: itemIsGift ? "gift" : "self",
      giftOption: raw.giftOption === "different" ? "different" : "same",
      giftMessage: itemGiftMsg,
      giftMessages: Array.isArray(raw.giftMessages) ? raw.giftMessages : [],
      assignedTags: [],
    });
  }

  const grandTotal = subtotal;
  const isGiftOrder = items.some((i) => i.purchaseType === "gift");
  const resolvedGiftOption =
    payload.giftOption === "different" || items.some((i) => i.giftOption === "different")
      ? "different"
      : "same";
  const normalizedGiftMessage =
    (typeof payload.giftMessage === "string" && payload.giftMessage.trim()) ||
    items.find((i) => i.giftMessage)?.giftMessage ||
    null;
  const normalizedGiftSender =
    typeof payload.giftSenderName === "string" && payload.giftSenderName.trim() !== ""
      ? payload.giftSenderName.trim()
      : null;

  const shippingAddress = {
    fullName: payload.fullName,
    email: payload.email,
    phone: payload.phone || null,
    address: payload.address,
    city: payload.city,
    state: payload.state || "",
    postalCode: payload.postalCode,
    country: payload.country || "US",
  };

  const guestCustomer = {
    fullName: payload.fullName,
    email: payload.email,
    phone: payload.phone || null,
  };

  const allowedSources = ["website", "etsy", "tiktok", "other", "manual"];
  const normalizedSource = allowedSources.includes((payload.orderSource || "").toLowerCase())
    ? payload.orderSource.toLowerCase()
    : "manual";

  const orderData = {
    user: null,
    guestCustomer,
    items,
    subtotal,
    shippingCost: 0,
    discount: 0,
    grandTotal,
    purchaseType: isGiftOrder ? "gift" : "self",
    giftOption: resolvedGiftOption,
    giftMessage: normalizedGiftMessage,
    giftMessages: items.flatMap((i) => i.giftMessages || []),
    giftSenderName: normalizedGiftSender,
    giftMessageStatus: isGiftOrder ? "pending" : "none",
    giftStatus: isGiftOrder ? "pending_claim" : "none",
    shippingAddress,
    isGuestOrder: true,
    orderSource: normalizedSource,
    paymentStatus: "paid", // manual/Etsy/TikTok order is pre-paid
    isStockDeducted: true,
    stockDeductedAt: new Date(),
    fulfillmentStatus: "pending",
    // Legacy fields
    product: items[0].product,
    quantity: totalQuantity,
    assignedTag: null,
    assignedTags: [],
    tagAssignmentStatus: "pending_assignment",
  };

  const order = await orderRepository.createOrder(orderData);

  // Create 1 PendingQuote per physical gift unit
  if (isGiftOrder) {
    try {
      const docsToCreate = [];
      let runningTagIndex = 1;
      const now = new Date();
      for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
        const item = items[itemIdx];
        if (item.purchaseType !== "gift") continue;

        if (item.giftOption === "different" && Array.isArray(item.giftMessages) && item.giftMessages.length > 0) {
          for (let u = 0; u < item.quantity; u++) {
            const entry = item.giftMessages[u] || item.giftMessages[0];
            const msgText = String(entry?.message || item.giftMessage || normalizedGiftMessage || "").trim();
            if (!msgText) continue;
            docsToCreate.push({
              text: msgText,
              category: "other",
              author: entry?.recipientName ? `For: ${entry.recipientName}` : (normalizedGiftSender || payload.fullName || null),
              recipientName: entry?.recipientName || null,
              giftSenderName: normalizedGiftSender || payload.fullName || null,
              type: "gift",
              order: order._id,
              orderItemIndex: itemIdx,
              tagIndex: entry?.tagIndex || runningTagIndex,
              messageGroupHash: computeMessageGroupHash(order._id, msgText),
              status: "pending",
              assignmentStatus: "unassigned",
              auditHistory: [{ action: "created", timestamp: now, newText: msgText }],
            });
            runningTagIndex += 1;
          }
        } else {
          const msgText = String(item.giftMessage || normalizedGiftMessage || "").trim();
          if (msgText) {
            const hash = computeMessageGroupHash(order._id, msgText);
            for (let u = 0; u < item.quantity; u++) {
              docsToCreate.push({
                text: msgText,
                category: "other",
                author: normalizedGiftSender || payload.fullName || null,
                recipientName: null,
                giftSenderName: normalizedGiftSender || payload.fullName || null,
                type: "gift",
                order: order._id,
                orderItemIndex: itemIdx,
                tagIndex: runningTagIndex,
                messageGroupHash: hash,
                status: "pending",
                assignmentStatus: "unassigned",
                auditHistory: [{ action: "created", timestamp: now, newText: msgText }],
              });
              runningTagIndex += 1;
            }
          }
        }
      }

      if (docsToCreate.length > 0) {
        await PendingQuote.create(docsToCreate);
        await giftWorkflowService.recalculateOrderGiftAndFulfillmentState(order._id);
      }
    } catch (pqErr) {
      logger.error("Failed to create PendingQuote(s) for manual/Etsy/TikTok gift order:", pqErr);
    }
  }

  return order;
};

/**
 * Create Stripe Checkout Session
 */
const createCheckoutSession = async (orderId, idempotencyKey = null) => {
  const order = await orderRepository.findById(orderId);
  if (!order) {
    throw new AppError(httpStatus.NOT_FOUND, "Order not found");
  }

  // Reuse an existing open Stripe Checkout Session if present to prevent duplicates
  let previousSessionExpired = false;
  if (order.stripeSessionId) {
    try {
      const existingSession = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
      if (existingSession && existingSession.status === "open" && existingSession.url) {
        return existingSession;
      }
      // Session is expired or no longer open — must rotate Stripe idempotency key for new session
      previousSessionExpired = true;
    } catch (retrieveErr) {
      logger.warn(`Could not retrieve existing Stripe session ${order.stripeSessionId}: ${retrieveErr.message}`);
      previousSessionExpired = true;
    }
  }

  // ✅ Build line items
  const lineItems = createStripeLineItems(order);

  // Build metadata
  const metadata = {
    orderId: orderId.toString(),
  };

  if (order.user) {
    metadata.userId = order.user.toString();
  }

  if (order.isGuestOrder && order.guestCustomer) {
    metadata.guestEmail = order.guestCustomer.email;
    metadata.guestName = order.guestCustomer.fullName;
    metadata.isGuestOrder = "true";
  }

  const rawEmail = order.isGuestOrder
    ? (order.guestCustomer?.email || order.shippingAddress?.email || null)
    : (order.user?.email || order.shippingAddress?.email || null);
  const customerEmail =
    typeof rawEmail === "string" && rawEmail.trim().length > 0
      ? rawEmail.trim()
      : undefined;

  // ✅ Generate guest access token for guest orders
  let guestAccessToken = null;
  if (order.isGuestOrder) {
    guestAccessToken = generateGuestAccessToken(order._id);
  }

  // ✅ Use centralized config for URLs
  const successUrl = PAYMENT_CONFIG.getSuccessUrl(orderId, guestAccessToken);
  const cancelUrl = PAYMENT_CONFIG.getCancelUrl();

  // Determine & persist Stripe session idempotency key:
  // - If recreating after an expired session, derive a deterministic replacement key from the expired stripeSessionId
  //   so concurrent retries share the exact same key and cannot create multiple replacement sessions.
  // - If retrying an initial creation before stripeSessionId was saved, reuse the persisted key.
  let sessionIdempotencyKey = order.stripeSessionIdempotencyKey || null;
  if (previousSessionExpired || !sessionIdempotencyKey) {
    const nextKey = previousSessionExpired
      ? `checkout_session_${orderId}_replace_${order.stripeSessionId}`
      : (idempotencyKey
          ? `checkout_session_${orderId}_${idempotencyKey}`
          : `checkout_session_${orderId}_init`);

    if (nextKey !== sessionIdempotencyKey) {
      sessionIdempotencyKey = nextKey;
      await orderRepository.updateOrder(orderId, {
        stripeSessionIdempotencyKey: sessionIdempotencyKey,
      });
    }
  }

  // ✅ Create Stripe session with config values
  // Prefill customer_email only when already known; otherwise Stripe Hosted Checkout collects it directly
  const sessionParams = {
    payment_method_types: PAYMENT_CONFIG.getPaymentMethodTypes(),
    mode: PAYMENT_CONFIG.stripe.mode,
    line_items: lineItems,
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: metadata,
    payment_intent_data: {
      metadata: metadata,
    },
  };
  if (customerEmail) {
    sessionParams.customer_email = customerEmail;
  }

  const session = await stripe.checkout.sessions.create(
    sessionParams,
    { idempotencyKey: sessionIdempotencyKey }
  );

  await orderRepository.updateOrder(orderId, { stripeSessionId: session.id });

  return session;
};

/**
 * Validated payment status transitions.
 * Rule: A paid order can NEVER be downgraded to pending/processing/failed/cancelled.
 */
const PROTECTED_PAID_STATUSES = [
  PAYMENT_STATUS.SUCCEEDED,
  PAYMENT_STATUS.REFUNDED,
  PAYMENT_STATUS.PARTIAL_REFUNDED,
];

const canTransitionPaymentStatus = (fromStatus, toStatus) => {
  if (!toStatus || fromStatus === toStatus) return false;
  if (fromStatus === PAYMENT_STATUS.SUCCEEDED) {
    return (
      toStatus === PAYMENT_STATUS.REFUNDED ||
      toStatus === PAYMENT_STATUS.PARTIAL_REFUNDED
    );
  }
  if (
    fromStatus === PAYMENT_STATUS.REFUNDED ||
    fromStatus === PAYMENT_STATUS.PARTIAL_REFUNDED
  ) {
    return toStatus === PAYMENT_STATUS.REFUNDED;
  }
  return true;
};

/**
 * Safely transition an Order's paymentStatus with atomic guard against
 * downgrading paid/refunded orders due to out-of-order or duplicate webhooks.
 */
const recordPaymentStatusTransition = async (
  orderId,
  targetStatus,
  {
    source = "system",
    eventId = null,
    stripeSessionId = null,
    stripePaymentIntentId = null,
    note = null,
  } = {}
) => {
  const order = await Order.findById(orderId);
  if (!order) return null;

  if (!canTransitionPaymentStatus(order.paymentStatus, targetStatus)) {
    return order;
  }

  const filter = { _id: orderId };
  // Never downgrade paid or refunded orders when transitioning to non-refund states
  if (
    targetStatus !== PAYMENT_STATUS.REFUNDED &&
    targetStatus !== PAYMENT_STATUS.PARTIAL_REFUNDED
  ) {
    filter.paymentStatus = { $nin: PROTECTED_PAID_STATUSES };
  }

  const setPayload = { paymentStatus: targetStatus };
  if (stripeSessionId && !order.stripeSessionId) {
    setPayload.stripeSessionId = stripeSessionId;
  }
  if (stripePaymentIntentId && !order.stripePaymentIntentId) {
    setPayload.stripePaymentIntentId = stripePaymentIntentId;
  }

  const auditEntry = {
    fromStatus: order.paymentStatus,
    toStatus: targetStatus,
    source,
    eventId,
    stripeSessionId: stripeSessionId || order.stripeSessionId || null,
    stripePaymentIntentId: stripePaymentIntentId || order.stripePaymentIntentId || null,
    note,
    at: new Date(),
  };

  const updated = await Order.findOneAndUpdate(
    filter,
    {
      $set: setPayload,
      $push: { paymentAuditLog: auditEntry },
    },
    { returnDocument: "after" }
  );

  return updated || order;
};

/**
 * Confirm Payment & Assign Tags
 *
 * Called by the Stripe webhook handler AFTER webhook-level idempotency,
 * or by authoritative Stripe reconciliation.
 * Uses MongoDB withTransaction for full atomicity:
 *   - Amount/currency verification, tag assignment, and order update commit together.
 */
const confirmPaymentAndAssignTag = async (
  orderId,
  paymentIntentId,
  stripeCustomerEmail = null,
  verification = null,
) => {
  const session = await mongoose.startSession();

  try {
    const result = await session.withTransaction(async () => {
      // ✅ 1. GET ORDER WITH LOCK (inside transaction)
      const order = await Order.findById(orderId).session(session);
      if (!order) {
        throw new AppError(httpStatus.NOT_FOUND, "Order not found");
      }

      // ✅ 1.5 FINANCIAL CONSISTENCY CHECK: Verify Stripe amount & currency against stored Order
      if (verification && typeof verification === "object") {
        const expectedAmountCents = Math.round(Number(order.grandTotal || 0) * 100);
        const expectedCurrency = (PAYMENT_CONFIG.getCurrency?.() || "usd").toLowerCase();

        if (
          typeof verification.amountTotalCents === "number" &&
          expectedAmountCents > 0 &&
          verification.amountTotalCents !== expectedAmountCents
        ) {
          await Order.updateOne(
            { _id: orderId },
            {
              $push: {
                paymentAuditLog: {
                  fromStatus: order.paymentStatus,
                  toStatus: order.paymentStatus,
                  source: verification.source || "verification",
                  eventId: verification.eventId || null,
                  stripePaymentIntentId: paymentIntentId || null,
                  note: `Amount mismatch: expected ${expectedAmountCents} cents, Stripe reported ${verification.amountTotalCents} cents`,
                  at: new Date(),
                },
              },
            },
            { session }
          );
          throw new AppError(
            httpStatus.BAD_REQUEST,
            "Stripe payment amount does not match order total",
            "PAYMENT_AMOUNT_MISMATCH"
          );
        }

        if (
          verification.currency &&
          verification.currency.toString().toLowerCase() !== expectedCurrency
        ) {
          await Order.updateOne(
            { _id: orderId },
            {
              $push: {
                paymentAuditLog: {
                  fromStatus: order.paymentStatus,
                  toStatus: order.paymentStatus,
                  source: verification.source || "verification",
                  eventId: verification.eventId || null,
                  stripePaymentIntentId: paymentIntentId || null,
                  note: `Currency mismatch: expected ${expectedCurrency}, Stripe reported ${verification.currency}`,
                  at: new Date(),
                },
              },
            },
            { session }
          );
          throw new AppError(
            httpStatus.BAD_REQUEST,
            "Stripe payment currency does not match order currency",
            "PAYMENT_CURRENCY_MISMATCH"
          );
        }
      }

      // ✅ 2. ALREADY PAID — idempotent
      if (order.paymentStatus === PAYMENT_STATUS.SUCCEEDED && order.isStockDeducted) {
        logger.info(`Order ${orderId} already paid and stock deducted — returning`);
        return order;
      }

      // ✅ 3. CANCELLED CHECK WITH STRIPE VERIFICATION (SEC-03 Payment Integrity)
      // If order was marked cancelled due to a client race, but Stripe confirms payment succeeded,
      // recover the order to fulfill the customer's purchase!
      if (order.fulfillmentStatus === "cancelled") {
        let isStripePaid = false;
        try {
          const verifiedPi = await stripe.paymentIntents.retrieve(paymentIntentId);
          if (verifiedPi && verifiedPi.status === "succeeded") {
            isStripePaid = true;
          }
        } catch (verifyErr) {
          logger.warn(`Could not verify payment intent ${paymentIntentId} for cancelled order ${orderId}: ${verifyErr.message}`);
        }

        if (isStripePaid) {
          logger.warn(`⚠️ Order ${orderId} was marked cancelled, but Stripe confirmed successful payment intent ${paymentIntentId}. Reviving order for fulfillment.`);
          // Clear cancellation state and proceed with fulfillment inside transaction
          order.fulfillmentStatus = "pending";
          order.cancellationReason = null;
          order.cancelledAt = null;
          order.cancelledBy = null;
        } else {
          throw new AppError(
            httpStatus.BAD_REQUEST,
            "Cannot confirm payment for cancelled order",
          );
        }
      }

      // ✅ 4. VERIFY PAYMENT INTENT
      let paymentIntent;
      try {
        paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

        if (paymentIntent.status !== "succeeded") {
          throw new AppError(
            httpStatus.BAD_REQUEST,
            `Payment not completed. Status: ${paymentIntent.status}`,
          );
        }

        const expectedGrandTotal = Math.round((order.grandTotal || 0) * 100);
        const expectedSubtotal = Math.round((order.subtotal || 0) * 100);

        // Account for shipping, discounts, and floating point rounding
        const isAmountMatch =
          paymentIntent.amount === expectedGrandTotal ||
          paymentIntent.amount === expectedSubtotal ||
          Math.abs(paymentIntent.amount - expectedGrandTotal) <= 1 ||
          Math.abs(paymentIntent.amount - expectedSubtotal) <= 1;

        if (!isAmountMatch) {
          logger.warn(
            `Payment amount difference for order ${orderId}. Expected GrandTotal: ${expectedGrandTotal} or Subtotal: ${expectedSubtotal}, Received: ${paymentIntent.amount}`
          );
          if (paymentIntent.amount < Math.min(expectedGrandTotal, expectedSubtotal)) {
            throw new AppError(
              httpStatus.BAD_REQUEST,
              `Payment amount insufficient. Expected: ${expectedGrandTotal}, Received: ${paymentIntent.amount}`,
            );
          }
        }

        if (
          paymentIntent.currency.toLowerCase() !==
          PAYMENT_CONFIG.getCurrency().toLowerCase()
        ) {
          throw new AppError(
            httpStatus.BAD_REQUEST,
            `Currency mismatch. Expected: ${PAYMENT_CONFIG.getCurrency()}, Received: ${paymentIntent.currency}`,
          );
        }
      } catch (error) {
        if (error.type === "StripeInvalidRequestError") {
          throw new AppError(httpStatus.BAD_REQUEST, "Invalid payment intent ID");
        }
        throw error;
      }

      // ✅ 5. ATOMIC STOCK DEDUCTION (inside transaction, idempotent)
      try {
        await deductOrderInventory(order, session);
      } catch (stockError) {
        logger.error(`⚠️ Stock deduction warning for order ${orderId}: ${stockError.message}`);
      }

      // ✅ 6. CALCULATE REQUIRED TAGS
      let requiredQty = 0;
      if (order.items && order.items.length > 0) {
        requiredQty = order.items.reduce(
          (sum, item) => sum + (item.quantity || 1),
          0,
        );
      } else {
        requiredQty = order.quantity || 1;
      }

      // ✅ 6. ATOMIC TAG ASSIGNMENT FOR SELF ITEMS ONLY (best-effort — payment confirmation never fails)
      // Gift items are intentionally NOT auto-assigned at payment confirmation; they enter
      // PendingQuote review and are assigned physical QR Tags only after Admin approval.
      const assignedTags = [];
      const orderItems = Array.isArray(order.items) ? order.items : [];
      const selfItems = orderItems.filter(
        (item) => (item.purchaseType || order.purchaseType || "self") === "self"
      );
      const selfRequiredQty =
        orderItems.length > 0
          ? selfItems.reduce((sum, item) => sum + (item.quantity || 1), 0)
          : order.purchaseType === "gift"
            ? 0
            : (order.quantity || 1);

      if (selfRequiredQty > 0) {
        try {
          const tagOwner = order.user || null;
          const found = await tagRepository.findAndAssignMultipleTags(
            selfRequiredQty,
            tagOwner,
            orderId,
            session,
            null,
          );

          if (found && found.length > 0) {
            assignedTags.push(...found);

            // Update ONLY self order items with assigned tags
            if (selfItems.length > 0) {
              let tagIndex = 0;
              for (const item of selfItems) {
                const itemTagCount = item.quantity || 1;
                const itemTags = found.slice(
                  tagIndex,
                  tagIndex + itemTagCount,
                );
                if (itemTags.length > 0) {
                  await Order.updateOne(
                    { _id: orderId, "items._id": item._id },
                    { $set: { "items.$.assignedTags": itemTags } },
                    { session },
                  );
                }
                tagIndex += itemTagCount;
              }
            }

            // If purchaser has an active subscription/premium status AND owns the assigned tags
            // (i.e. personal order, not an unclaimed gift tag), elevate newly assigned tags
            if (tagOwner && order.user && assignedTags.length > 0) {
              const buyerUser = await User.findById(order.user).session(session).lean();
              if (buyerUser?.isPremium || buyerUser?.subscriptionTier === "subscriber") {
                await Tag.updateMany(
                  { _id: { $in: assignedTags } },
                  { subscriptionType: "subscriber" },
                  { session },
                );
              }
            }
          }
        } catch (tagError) {
          logger.error(`⚠️ Tag assignment error for order ${orderId}: ${tagError.message}`);
        }
      }

      const tagAssignmentStatus = buildTagAssignmentStatus(
        assignedTags.length,
        requiredQty,
      );

      // ✅ 7. BUILD UPDATE DATA - paymentStatus is ALWAYS PERMANENTLY "paid"
      // Fulfillment status is "assigned" if all tags assigned, else "pending"
      const updateData = {
        paymentStatus: PAYMENT_STATUS.SUCCEEDED,
        stripePaymentIntentId: paymentIntentId,
        isStockDeducted: true,
        stockDeductedAt: order.stockDeductedAt || new Date(),
        tagAssignmentStatus,
        fulfillmentStatus: resolveFulfillmentStatusForAssignment(tagAssignmentStatus),
      };

      if (order.purchaseType === "gift") {
        updateData.giftStatus = order.giftStatus === "claimed" ? "claimed" : "pending_claim";
      }

      // Persist email collected by Stripe Hosted Checkout onto the Order for confirmation & gift communication
      const normalizedStripeEmail =
        typeof stripeCustomerEmail === "string" && stripeCustomerEmail.trim().length > 0
          ? stripeCustomerEmail.trim().toLowerCase()
          : null;
      if (normalizedStripeEmail) {
        if (!order.shippingAddress?.email) {
          updateData["shippingAddress.email"] = normalizedStripeEmail;
        }
        if (order.isGuestOrder && !order.guestCustomer?.email) {
          updateData["guestCustomer.email"] = normalizedStripeEmail;
        }
      }

      if (assignedTags.length > 0) {
        updateData.assignedTag = assignedTags[0];
        updateData.assignedTags = assignedTags.map((tagId) => ({
          tag: tagId,
          assignedAt: new Date(),
          assignedBy: "auto",
        }));
      }

      const rawSource = verification?.source || "stripe_confirmation";
      const auditSource =
        rawSource === "customer_status_check" ||
        rawSource === "scheduled_reconciliation" ||
        rawSource === "webhook"
          ? rawSource
          : rawSource.startsWith("checkout.session.") || rawSource.startsWith("payment_intent.")
            ? "webhook"
            : rawSource;
      const auditNote = verification?.eventType
        ? `Payment confirmed via Stripe (${auditSource}: ${verification.eventType})`
        : `Payment confirmed via Stripe (${auditSource})`;

      updateData.$push = {
        paymentAuditLog: {
          fromStatus: order.paymentStatus,
          toStatus: PAYMENT_STATUS.SUCCEEDED,
          source: auditSource,
          eventId: verification?.eventId || null,
          stripeSessionId: verification?.sessionId || order.stripeSessionId || null,
          stripePaymentIntentId: paymentIntentId || null,
          note: auditNote,
          at: new Date(),
        },
      };

      // ✅ 8. UPDATE ORDER (inside transaction — same session)
      const updatedOrder = await orderRepository.updateOrder(
        orderId,
        updateData,
        session,
      );

      // ✅ Ensure 1 PendingQuote per physical gift unit exists for PAID gift/mixed orders
      const hasGiftItems =
        order.purchaseType === "gift" ||
        orderItems.some((i) => i.purchaseType === "gift");
      if (hasGiftItems) {
        try {
          const existingPending = await PendingQuote.findOne({ order: orderId, type: "gift" }).session(session);
          if (!existingPending) {
            let senderName = order.giftSenderName || null;
            if (!senderName && order.user) {
              const u = await User.findById(order.user).select("name").session(session);
              senderName = u?.name || null;
            }
            if (!senderName) {
              senderName = order.shippingAddress?.fullName || order.guestCustomer?.fullName || "A loved one";
            }

            const docsToCreate = [];
            let runningTagIndex = 1;
            const now = new Date();

            if (orderItems.length > 0) {
              for (let itemIdx = 0; itemIdx < orderItems.length; itemIdx++) {
                const item = orderItems[itemIdx];
                const isItemGift = (item.purchaseType || order.purchaseType) === "gift";
                if (!isItemGift) continue;

                const qty = Math.max(1, Number(item.quantity) || 1);
                const itemMsgs = Array.isArray(item.giftMessages) && item.giftMessages.length > 0
                  ? item.giftMessages
                  : order.giftOption === "different" && Array.isArray(order.giftMessages)
                    ? order.giftMessages
                    : [];

                if ((item.giftOption === "different" || order.giftOption === "different") && itemMsgs.length > 0) {
                  for (let u = 0; u < qty; u++) {
                    const gm = itemMsgs[u] || itemMsgs[0];
                    const msgText = String(gm?.message || item.giftMessage || order.giftMessage || "").trim();
                    if (!msgText) continue;
                    docsToCreate.push({
                      text: msgText,
                      user: order.user || null,
                      order: orderId,
                      orderItemIndex: itemIdx,
                      type: "gift",
                      author: gm?.recipientName ? `For: ${gm.recipientName}` : senderName,
                      recipientName: gm?.recipientName || null,
                      giftSenderName: senderName,
                      tagIndex: gm?.tagIndex || runningTagIndex,
                      messageGroupHash: computeMessageGroupHash(orderId, msgText),
                      status: "pending",
                      assignmentStatus: "unassigned",
                      category: "other",
                      auditHistory: [{ action: "created", timestamp: now, newText: msgText }],
                    });
                    runningTagIndex += 1;
                  }
                } else {
                  const msgText = String(item.giftMessage || order.giftMessage || "").trim();
                  if (msgText) {
                    const hash = computeMessageGroupHash(orderId, msgText);
                    for (let u = 0; u < qty; u++) {
                      docsToCreate.push({
                        text: msgText,
                        user: order.user || null,
                        order: orderId,
                        orderItemIndex: itemIdx,
                        type: "gift",
                        author: senderName,
                        recipientName: null,
                        giftSenderName: senderName,
                        tagIndex: runningTagIndex,
                        messageGroupHash: hash,
                        status: "pending",
                        assignmentStatus: "unassigned",
                        category: "other",
                        auditHistory: [{ action: "created", timestamp: now, newText: msgText }],
                      });
                      runningTagIndex += 1;
                    }
                  }
                }
              }
            } else if (order.giftMessage && typeof order.giftMessage === "string" && order.giftMessage.trim() !== "") {
              const qty = Math.max(1, Number(order.quantity) || 1);
              const msgText = order.giftMessage.trim();
              const hash = computeMessageGroupHash(orderId, msgText);
              for (let u = 0; u < qty; u++) {
                docsToCreate.push({
                  text: msgText,
                  user: order.user || null,
                  order: orderId,
                  orderItemIndex: 0,
                  type: "gift",
                  author: senderName,
                  giftSenderName: senderName,
                  tagIndex: u + 1,
                  messageGroupHash: hash,
                  status: "pending",
                  assignmentStatus: "unassigned",
                  category: "other",
                  auditHistory: [{ action: "created", timestamp: now, newText: msgText }],
                });
              }
            }

            if (docsToCreate.length > 0) {
              await PendingQuote.create(docsToCreate, { session, ordered: true });
              logger.info(`💌 Created ${docsToCreate.length} per-unit pending gift quote(s) for paid order ${orderId}`);
            }
          }
          await giftWorkflowService.recalculateOrderGiftAndFulfillmentState(orderId, session);
        } catch (pendingErr) {
          logger.warn(`Could not create pending quote during confirmPayment for order ${orderId}: ${pendingErr.message}`);
        }
      }

      logger.info(
        `✅ Order ${orderId} confirmed as PAID (source: ${auditSource}) with ${assignedTags.length}/${requiredQty} tags assigned (fulfillmentStatus: ${updateData.fulfillmentStatus})`,
      );

      // Atomic Transactional Outbox: persist notification events in the SAME transaction
      const shortOrderRef = `#${String(orderId).slice(-8).toUpperCase()}`;
      const isGiftOrder = Boolean(updatedOrder?.isGift || updatedOrder?.purchaseType === "gift");
      const buyerId = updatedOrder?.user?._id || updatedOrder?.user || null;

      if (buyerId) {
        await enqueueOutboxEvent(
          {
            eventKey: `order_paid:${orderId}`,
            eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
            payload: {
              recipientId: String(buyerId),
              type: isGiftOrder ? "gift_order_confirmed" : "payment_succeeded",
              title: isGiftOrder ? "Gift Order Confirmed" : "Payment Confirmed",
              message: isGiftOrder
                ? `Your gift order ${shortOrderRef} has been confirmed and is ready for fulfillment.`
                : `Your payment for order ${shortOrderRef} has been confirmed.`,
              entityType: isGiftOrder ? "gift" : "order",
              entityId: String(orderId),
              actionUrl: "/dashboard/user/orders",
              eventKey: `order_paid:${orderId}`,
              metadata: { orderRef: shortOrderRef, isGift: isGiftOrder },
            },
          },
          { session }
        );
      }

      await enqueueOutboxEvent(
        {
          eventKey: `admin_order_paid:${orderId}`,
          eventType: OUTBOX_EVENT_TYPES.NOTIFY_ADMINS,
          payload: {
            type: "admin_new_paid_order",
            title: isGiftOrder ? "New Paid Gift Order" : "New Paid Order",
            message: `Order ${shortOrderRef} has been paid and is ready for fulfillment.`,
            entityType: isGiftOrder ? "gift" : "order",
            entityId: String(orderId),
            actionUrl: isGiftOrder ? "/dashboard/admin/gift-messages" : "/dashboard/admin/orders",
            eventKey: `admin_order_paid:${orderId}`,
            metadata: { orderRef: shortOrderRef, isGift: isGiftOrder },
          },
        },
        { session }
      );

      return updatedOrder;
    });

    // ✅ Dispatch idempotent post-payment transactional emails (non-blocking)
    try {
      const confirmedOrder = result || (await Order.findById(orderId).populate("user", "email name").lean());
      if (confirmedOrder && confirmedOrder.paymentStatus === PAYMENT_STATUS.SUCCEEDED) {
        let customerEmail =
          stripeCustomerEmail ||
          confirmedOrder.shippingAddress?.email ||
          confirmedOrder.guestCustomer?.email ||
          confirmedOrder.user?.email ||
          null;
        if (!customerEmail && confirmedOrder.user) {
          const buyerDoc = await User.findById(confirmedOrder.user).select("email").lean();
          customerEmail = buyerDoc?.email || null;
        }

        // 1. Order Confirmation email to customer (idempotent)
        if (customerEmail) {
          const claimedCustomerEmail = await Order.findOneAndUpdate(
            { _id: orderId, "emailsSent.orderConfirmation": { $ne: true } },
            { $set: { "emailsSent.orderConfirmation": true } },
            { returnDocument: "after" }
          );
          if (claimedCustomerEmail) {
            try {
              await sendEmail({
                to: customerEmail,
                subject: `Order Confirmed (#${String(orderId).slice(-8).toUpperCase()}) — MyInspireTag`,
                html: orderConfirmationTemplate({ order: confirmedOrder }),
              });
              logger.info(`📧 Order confirmation email dispatched for order ${orderId}`);
            } catch (emailErr) {
              logger.warn(`⚠️ Order confirmation email failed for order ${orderId}: ${emailErr.message}`);
            }
          }
        }

        // 2. Admin New Order Alert email (idempotent)
        const adminRecipient = env.adminEmail || env.emailUser || null;
        if (adminRecipient) {
          const claimedAdminEmail = await Order.findOneAndUpdate(
            { _id: orderId, "emailsSent.adminNewOrderAlert": { $ne: true } },
            { $set: { "emailsSent.adminNewOrderAlert": true } },
            { returnDocument: "after" }
          );
          if (claimedAdminEmail) {
            try {
              await sendEmail({
                to: adminRecipient,
                subject: `New Paid Order (#${String(orderId).slice(-8).toUpperCase()}) — MyInspireTag`,
                html: adminNewOrderAlertTemplate({ order: confirmedOrder, customerEmail }),
              });
              logger.info(`📧 Admin new order alert email dispatched for order ${orderId}`);
            } catch (adminEmailErr) {
              logger.warn(`⚠️ Admin new order alert email failed for order ${orderId}: ${adminEmailErr.message}`);
            }
          }
        }
      }
    } catch (postEmailErr) {
      logger.warn(`⚠️ Post-payment email dispatch error for order ${orderId}: ${postEmailErr.message}`);
    }

    // Wake up background outbox worker immediately after transaction commit
    triggerOutboxWakeup();

    return result;
  } catch (error) {
    logger.error(`❌ Failed to confirm payment for order ${orderId}:`, error.message);
    throw error;
  } finally {
    session.endSession();
  }
};

/**
 * Claim Gift Order (Atomic, Per-Tag, Buyer-Isolated)
 *
 * Security & Ownership Rules:
 * - Only PAID gift orders can be claimed.
 * - The original buyer (order.user) cannot accidentally claim a gift intended for a recipient.
 * - Local recipient accounts must have verified their email before claiming.
 * - Multi-unit gift orders claim ONLY the specific scanned physical tag (never all tags at once).
 * - Uses atomic conditional update `{ _id: targetTagId, owner: null, isActive: true }` so
 *   concurrent claim attempts cannot create conflicting ownership.
 * - Idempotent if the same recipient retries claiming the same tag they already own.
 * - Returns 409 Conflict if another user already owns the tag.
 */
const claimGiftOrder = async (orderId, userId, tagCode = null) => {
  const session = await mongoose.startSession();
  try {
    const claimResult = await session.withTransaction(async () => {
      const order = await Order.findById(orderId).session(session);
      if (!order) {
        throw new AppError(httpStatus.NOT_FOUND, "Order not found");
      }

      if (order.purchaseType !== "gift") {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          "This order is not a gift order",
        );
      }

      if (order.paymentStatus !== "paid") {
        throw new AppError(httpStatus.BAD_REQUEST, "Gift order is not paid yet");
      }

      // Prevent buyer from accidentally claiming a gift tag intended for another recipient
      if (order.user && order.user.toString() === userId.toString()) {
        throw new AppError(
          httpStatus.FORBIDDEN,
          "The gift buyer cannot claim a gift tag intended for a recipient",
        );
      }

      const recipientUser = await User.findById(userId).session(session).lean();
      if (!recipientUser) {
        throw new AppError(httpStatus.NOT_FOUND, "Recipient account not found");
      }

      if (recipientUser.provider === "local" && recipientUser.isEmailVerified === false) {
        throw new AppError(
          httpStatus.FORBIDDEN,
          "Please verify your email address before claiming this gift tag",
        );
      }

      // ✅ Get all tags assigned to this gift order
      const allTags = await getOrderTagIds(orderId, order);
      if (!allTags || allTags.length === 0) {
        throw new AppError(
          httpStatus.BAD_REQUEST,
          "No tags assigned to this gift order",
        );
      }

      // ✅ Identify the single target physical tag (prevents IDOR & multi-tag theft)
      const normalizedTagCode = typeof tagCode === "string" ? tagCode.trim() : null;
      let targetTagId = allTags[0];

      if (normalizedTagCode) {
        const matchedTag = await Tag.findOne({ tagCode: normalizedTagCode, isActive: true }).session(session);
        if (!matchedTag || !allTags.includes(matchedTag._id.toString())) {
          throw new AppError(
            httpStatus.FORBIDDEN,
            "Invalid tag code for this gift order",
          );
        }
        targetTagId = matchedTag._id.toString();
      } else if (allTags.length > 1) {
        throw new AppError(
          httpStatus.FORBIDDEN,
          "Tag code is required to claim a tag from a gift order with multiple tags",
        );
      }

      const isRecipientSubscriber = Boolean(
        recipientUser?.isPremium || recipientUser?.subscriptionTier === "subscriber"
      );

      // ✅ Atomic conditional claim on ONLY the target physical tag
      const claimedAt = new Date();
      const claimedTag = await Tag.findOneAndUpdate(
        { _id: targetTagId, owner: null, isActive: true },
        {
          $set: {
            owner: userId,
            isActivated: true,
            activatedAt: claimedAt,
            giftClaimedAt: claimedAt,
            giftBuyer: order.user || null,
            ...(isRecipientSubscriber ? { subscriptionType: "subscriber" } : {}),
          },
        },
        { session, returnDocument: "after" },
      );

      if (!claimedTag) {
        const existingTag = await Tag.findById(targetTagId).session(session);
        if (!existingTag || !existingTag.isActive) {
          throw new AppError(httpStatus.NOT_FOUND, "Gift tag not found or inactive");
        }
        // Idempotent: same recipient retrying claim on the tag they already own
        if (existingTag.owner && existingTag.owner.toString() === userId.toString()) {
          return order;
        }
        throw new AppError(
          httpStatus.CONFLICT,
          "This gift tag has already been claimed by another user",
        );
      }

      // Compute accurate order-level gift claim status across all assigned tags
      const claimedTagCount = await Tag.countDocuments({
        _id: { $in: allTags },
        owner: { $ne: null },
      }).session(session);

      const nextGiftStatus =
        claimedTagCount >= allTags.length
          ? "claimed"
          : claimedTagCount > 0
            ? "partially_claimed"
            : "pending_claim";

      const updatedOrder = await Order.findByIdAndUpdate(
        orderId,
        {
          giftStatus: nextGiftStatus,
          giftClaimedBy: order.giftClaimedBy || userId,
          giftClaimedAt: order.giftClaimedAt || claimedAt,
        },
        { session, returnDocument: "after" },
      );

      // Associate recipientUser and physical tag on gift Quote matching this tag (or unassigned gift quote)
      await Quote.updateMany(
        {
          order: orderId,
          $or: [{ tag: targetTagId }, { tag: null }],
        },
        { recipientUser: userId, tag: targetTagId },
      ).session(session);

      // Immediately insert an initial ReceivedQuote record for the recipient user
      try {
        const giftQuote =
          (await Quote.findOne({ order: orderId, tag: targetTagId, isGift: true }).session(session)) ||
          (await Quote.findOne({ order: orderId, isGift: true }).session(session));
        if (giftQuote) {
          const existingReceived = await ReceivedQuote.findOne({
            user: userId,
            quote: giftQuote._id,
          }).session(session);

          if (!existingReceived) {
            const todayKey = getDayKey();
            await ReceivedQuote.create(
              [
                {
                  user: userId,
                  quote: giftQuote._id,
                  order: orderId,
                  categorySlug: "gift",
                  receivedAt: claimedAt,
                  source: "personal",
                  dayKey: todayKey,
                  isRead: true,
                  metadata: {
                    orderId: orderId.toString(),
                    tagId: targetTagId,
                    sourceType: "personal_gift",
                    giftSenderName: giftQuote.giftSenderName || giftQuote.author || null,
                  },
                },
              ],
              { session }
            );
          }
        }
      } catch (recvErr) {
        logger.warn("Failed to create initial ReceivedQuote in claimGiftOrder:", recvErr);
      }

      // Backfill the guest's pre-claim non-gift Initial Quote from ScanHistory (idempotent, no new reveal)
      try {
        const lastTagScan = await scanRepository.getLastScan(targetTagId);
        if (isValidPreClaimInitialScan(lastTagScan, claimedTag)) {
          const existingInitialReceived = await ReceivedQuote.findOne({
            user: userId,
            quote: lastTagScan.quote._id,
            source: { $ne: "personal" },
          }).session(session);

          if (!existingInitialReceived) {
            const backfillPayload = buildBackfillReceivedQuotePayload({
              userId,
              lastScan: lastTagScan,
              tag: claimedTag,
              orderId,
            });
            await ReceivedQuote.create([backfillPayload], { session });
          }
        }
      } catch (backfillErr) {
        logger.warn("Failed to backfill pre-claim Initial Quote in claimGiftOrder:", backfillErr);
      }

      // Atomic Transactional Outbox: persist gift claim notifications in the SAME transaction
      const shortOrderRef = `#${String(orderId).slice(-8).toUpperCase()}`;
      await enqueueOutboxEvent(
        {
          eventKey: `gift_claimed:${orderId}:${userId}`,
          eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
          payload: {
            recipientId: String(userId),
            type: "gift_claimed",
            title: "Gift Tag Claimed",
            message: "You have successfully claimed your MyInspireTag gift. Your inspiration awaits!",
            entityType: "gift",
            entityId: String(orderId),
            actionUrl: "/dashboard/user",
            eventKey: `gift_claimed:${orderId}:${userId}`,
            metadata: { orderRef: shortOrderRef, tagCode: tagCode || null },
          },
        },
        { session }
      );

      const buyerId = order.user ? String(order.user) : null;
      if (buyerId && buyerId !== String(userId)) {
        await enqueueOutboxEvent(
          {
            eventKey: `gift_claimed_buyer:${orderId}:${userId}`,
            eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
            payload: {
              recipientId: buyerId,
              type: "gift_claimed_by_recipient",
              title: "Your Gift Was Claimed",
              message: `The recipient has claimed the gift tag from order ${shortOrderRef}.`,
              entityType: "gift",
              entityId: String(orderId),
              actionUrl: "/dashboard/user/orders",
              eventKey: `gift_claimed_buyer:${orderId}:${userId}`,
              metadata: { orderRef: shortOrderRef },
            },
          },
          { session }
        );
      }

      await enqueueOutboxEvent(
        {
          eventKey: `admin_gift_claimed:${orderId}:${userId}`,
          eventType: OUTBOX_EVENT_TYPES.NOTIFY_ADMINS,
          payload: {
            type: "admin_gift_claimed",
            title: "Gift Tag Claimed",
            message: `A gift tag from order ${shortOrderRef} was claimed by its recipient.`,
            entityType: "gift",
            entityId: String(orderId),
            actionUrl: "/dashboard/admin/orders",
            eventKey: `admin_gift_claimed:${orderId}:${userId}`,
            metadata: { orderRef: shortOrderRef },
          },
        },
        { session }
      );

      return updatedOrder;
    });

    // Wake up background outbox worker immediately after transaction commit
    triggerOutboxWakeup();

    return claimResult;
  } finally {
    session.endSession();
  }
};

/**
 * Get Order By ID
 */
const getOrderById = async (id) => {
  const order = await orderRepository.findById(id);
  if (!order) {
    throw new AppError(httpStatus.NOT_FOUND, "Order not found");
  }

  return orderRepository.normalizeOrder(order);
};

/**
 * Get Authenticated User's Orders with Pagination
 */
const getUserOrders = async (userId, page = 1, limit = 10, search = "", status = "", sort = "newest") => {
  const skip = (page - 1) * limit;

  const filter = { user: userId };

  // Status filter
  if (status && status !== "all") {
    if (status === "processing") {
      filter.fulfillmentStatus = { $in: ["pending", "assigned", "shipped"] };
    } else if (status === "completed") {
      filter.fulfillmentStatus = "delivered";
    } else {
      filter.fulfillmentStatus = status;
    }
  }

  // Search — match order ID or item names
  if (search) {
    // Search by order ID prefix or by item name
    filter.$or = [
      { _id: { $regex: search, $options: "i" } },
    ];

    // Also search by item name via aggregation or by first populating
    // For simplicity we add item name filtering via a pre-query
    const nameMatches = await Order.find(filter).select("_id").lean().then((orders) => orders.map((o) => o._id));
    if (nameMatches.length === 0) {
      // No ID matches — try searching by item names
      // We need to check if any item name matches; use aggregation for this
      const matchingByName = await Order.aggregate([
        { $match: { user: userId } },
        { $lookup: { from: "products", localField: "items.product", foreignField: "_id", as: "productDocs" } },
        { $match: { "productDocs.name": { $regex: search, $options: "i" } } },
        { $project: { _id: 1 } },
      ]);
      const nameIds = matchingByName.map((o) => o._id);
      if (nameIds.length > 0) {
        delete filter.$or;
        filter._id = { $in: nameIds };
      }
    }
  }

  const sortOrder = sort === "oldest" ? 1 : -1;

  const total = await Order.countDocuments(filter);
  const orders = await Order.find(filter)
    .populate("product", "name price image")
    .populate("items.product", "name price image")
    .populate("assignedTag", "tagCode")
    .populate("assignedTags.tag", "tagCode")
    .sort({ createdAt: sortOrder })
    .skip(skip)
    .limit(limit)
    .lean();

  const normalizedOrders = orders.map((order) =>
    orderRepository.normalizeOrder(order),
  );

  return {
    data: normalizedOrders,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1,
    },
  };
};

/**
 * Get User's Total Spent
 */
const getUserTotalSpent = async (userId) => {
  try {
    // Convert string ID to ObjectId safely
    let objectId;
    try {
      objectId = new mongoose.Types.ObjectId(userId);
    } catch (err) {
      console.error("Invalid userId format:", userId);
      return 0;
    }

    const result = await Order.aggregate([
      {
        $match: {
          user: objectId,
          paymentStatus: "paid",
        },
      },
      {
        $lookup: {
          from: "products",
          localField: "product",
          foreignField: "_id",
          as: "productData",
        },
      },
      {
        $unwind: {
          path: "$productData",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $group: {
          _id: null,
          total: {
            $sum: {
              $multiply: [
                { $ifNull: ["$productData.price", 0] },
                { $ifNull: ["$quantity", 1] },
              ],
            },
          },
        },
      },
    ]);

    return result[0]?.total || 0;
  } catch (error) {
    console.error("Error in getUserTotalSpent:", error);
    // Fallback to simple calculation
    try {
      const orders = await Order.find({
        user: userId,
        paymentStatus: "paid",
      }).populate("product", "price");

      return orders.reduce((sum, order) => {
        const price = order.product?.price || 0;
        const quantity = order.quantity || 1;
        return sum + price * quantity;
      }, 0);
    } catch (fallbackError) {
      console.error("Fallback calculation also failed:", fallbackError);
      return 0;
    }
  }
};

/**
 * Get All Orders (Admin) with Search & Filter
 */
const getAllOrders = async (
  page = 1,
  limit = 10,
  search = "",
  fulfillmentStatus = null,
  tagAssignmentStatus = null,
) => {
  const skip = (page - 1) * limit;

  const filter = {};
  if (fulfillmentStatus && fulfillmentStatus !== "all") {
    filter.fulfillmentStatus = fulfillmentStatus;
  }
  if (tagAssignmentStatus && tagAssignmentStatus !== "all") {
    filter.tagAssignmentStatus = tagAssignmentStatus;
  }

  let orders = await Order.find(filter)
    .populate("user", "name email")
    .populate("product", "name price image")
    .populate("items.product", "name price image")
    .populate("assignedTag", "tagCode")
    .populate("assignedTags.tag", "tagCode")
    .sort({ createdAt: -1 })
    .lean();

  let total = orders.length;

  // Search filter
  if (search && search.trim() !== "") {
    const searchLower = search.toLowerCase().trim();
    orders = orders.filter((order) => {
      if (order._id.toString().toLowerCase().includes(searchLower)) return true;
      if (order.user?.name?.toLowerCase().includes(searchLower)) return true;
      if (order.user?.email?.toLowerCase().includes(searchLower)) return true;
      if (order.product?.name?.toLowerCase().includes(searchLower)) return true;
      if (order.shippingAddress?.address?.toLowerCase().includes(searchLower))
        return true;
      if (order.shippingAddress?.fullName?.toLowerCase().includes(searchLower))
        return true;
      if (order.assignedTag?.tagCode?.toLowerCase().includes(searchLower))
        return true;
      if (
        order.isGuestOrder &&
        order.guestCustomer?.email?.toLowerCase().includes(searchLower)
      )
        return true;

      // ✅ Search items
      if (order.items && order.items.length > 0) {
        for (const item of order.items) {
          if (item.product?.name?.toLowerCase().includes(searchLower))
            return true;
        }
      }

      return false;
    });
    total = orders.length;
  }

  const paginatedOrders = orders.slice(skip, skip + limit);

  // ✅ Normalize each order
  const normalizedOrders = paginatedOrders.map((order) =>
    orderRepository.normalizeOrder(order),
  );

  return {
    meta: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPage: Math.ceil(total / limit),
    },
    data: normalizedOrders,
  };
};

/**
 * Get Order Stats (Admin)
 * Uses a single MongoDB aggregation pipeline instead of loading all Order documents into memory.
 */
const getOrderStats = async () => {
  const [agg] = await Order.aggregate([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        pending: {
          $sum: { $cond: [{ $eq: ["$fulfillmentStatus", "pending"] }, 1, 0] },
        },
        assigned: {
          $sum: { $cond: [{ $eq: ["$fulfillmentStatus", "assigned"] }, 1, 0] },
        },
        shipped: {
          $sum: { $cond: [{ $eq: ["$fulfillmentStatus", "shipped"] }, 1, 0] },
        },
        delivered: {
          $sum: { $cond: [{ $eq: ["$fulfillmentStatus", "delivered"] }, 1, 0] },
        },
        cancelled: {
          $sum: { $cond: [{ $eq: ["$fulfillmentStatus", "cancelled"] }, 1, 0] },
        },
        returned: {
          $sum: { $cond: [{ $eq: ["$fulfillmentStatus", "returned"] }, 1, 0] },
        },
        paid: {
          $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] },
        },
        unpaid: {
          $sum: { $cond: [{ $eq: ["$paymentStatus", "pending"] }, 1, 0] },
        },
        refunded: {
          $sum: { $cond: [{ $eq: ["$paymentStatus", "refunded"] }, 1, 0] },
        },
        guestOrders: {
          $sum: { $cond: [{ $eq: ["$isGuestOrder", true] }, 1, 0] },
        },
        authenticatedOrders: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $eq: ["$isGuestOrder", false] },
                  { $ne: [{ $ifNull: ["$user", null] }, null] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);

  if (!agg) {
    return {
      total: 0,
      pending: 0,
      assigned: 0,
      shipped: 0,
      delivered: 0,
      cancelled: 0,
      returned: 0,
      paid: 0,
      unpaid: 0,
      refunded: 0,
      guestOrders: 0,
      authenticatedOrders: 0,
    };
  }

  const { _id, ...stats } = agg;
  return stats;
};

/**
 * Get Guest Orders by Email
 */
const getGuestOrdersByEmail = async (email, page = 1, limit = 10) => {
  const skip = (page - 1) * limit;

  const filter = {
    isGuestOrder: true,
    "guestCustomer.email": email,
  };

  const [data, total] = await Promise.all([
    Order.find(filter)
      .populate("product", "name price image")
      .populate("assignedTag", "tagCode")
      .populate("assignedTags.tag", "tagCode")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Order.countDocuments(filter),
  ]);

  return {
    data,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPages: Math.ceil(total / limit),
      hasNextPage: page * limit < total,
      hasPrevPage: page > 1,
    },
  };
};

/**
 * Update Order (Admin)
 */
const updateOrder = async (id, payload, session = null, user = null) => {
  // Get order with session support if provided
  let order;
  if (session) {
    order = await orderRepository.findByIdWithSession(id, session);
  } else {
    order = await orderRepository.findById(id);
  }

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  // ✅ 1. CANCELLED/RETURNED ORDER BLOCK
  if (order.fulfillmentStatus === "cancelled") {
    throw new AppError(400, "Cannot update a cancelled order");
  }

  if (order.fulfillmentStatus === "returned") {
    throw new AppError(400, "Cannot update a returned order");
  }

  // ✅ 2. VALIDATE STATUS TRANSITION (MOVED UP FOR EARLY VALIDATION)
  const allowedTransitions = {
    pending: ["assigned", "partially_assigned", "cancelled", "pending_assignment"],
    pending_assignment: ["assigned", "partially_assigned", "cancelled"],
    partially_assigned: ["assigned", "cancelled"],
    assigned: ["shipped", "cancelled"],
    shipped: ["delivered"],
    delivered: ["returned"],
    cancelled: [],
    returned: [],
  };

  if (payload.fulfillmentStatus) {
    const currentStatus = order.fulfillmentStatus;
    const newStatus = payload.fulfillmentStatus;

    // Check if status is valid
    if (!allowedTransitions[currentStatus]?.includes(newStatus)) {
      throw new AppError(
        400,
        `Invalid status transition from "${currentStatus}" to "${newStatus}". Allowed: ${allowedTransitions[currentStatus]?.join(", ") || "none"}`,
      );
    }

    // ✅ 3. ADDITIONAL STATUS VALIDATIONS
    if (newStatus === "shipped") {
      // Must be paid before shipping
      if (
        order.paymentStatus !== "paid" &&
        order.paymentStatus !== "succeeded"
      ) {
        throw new AppError(400, "Order must be paid before shipping");
      }

      // Must have complete tag assignment
      const tagStatus =
        payload.tagAssignmentStatus || order.tagAssignmentStatus;
      if (tagStatus !== "complete") {
        throw new AppError(
          400,
          `Cannot ship order with incomplete tag assignment. Status: ${tagStatus}`,
        );
      }

      // Unresolved pending or rejected gifts must block shipping
      if (
        order.giftMessageStatus &&
        !["none", "approved"].includes(order.giftMessageStatus)
      ) {
        throw new AppError(
          400,
          `Cannot ship order while gift messages are unresolved (status: ${order.giftMessageStatus})`,
        );
      }
    }

    if (newStatus === "delivered") {
      if (order.fulfillmentStatus !== "shipped") {
        throw new AppError(400, "Order must be shipped before delivery");
      }
    }

    if (newStatus === "returned") {
      // Check return window (if delivered)
      if (order.fulfillmentStatus === "delivered" && order.deliveredAt) {
        const returnWindowDays = 3;
        const now = new Date();
        const deliveredAt = new Date(order.deliveredAt);
        const diffTime = now - deliveredAt;
        const diffDays = diffTime / (1000 * 60 * 60 * 24);

        if (diffDays > returnWindowDays) {
          throw new AppError(
            400,
            `Return request is allowed only within ${returnWindowDays} days of delivery`,
          );
        }
      }
    }

    if (newStatus === "cancelled") {
      // Cannot cancel if already shipped
      if (["shipped", "delivered"].includes(order.fulfillmentStatus)) {
        throw new AppError(
          400,
          `Cannot cancel order after it has been ${order.fulfillmentStatus}`,
        );
      }
    }
  }

  // ✅ 4. BACKWARD COMPATIBILITY: SINGLE TAG ASSIGNMENT
  if (payload.assignedTag) {
    if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
      throw new AppError(400, "Cannot assign a tag to an unpaid order");
    }
    const orderHasGift =
      order.purchaseType === "gift" ||
      (Array.isArray(order.items) && order.items.some((i) => i.purchaseType === "gift"));
    if (orderHasGift) {
      throw new AppError(
        400,
        "GIFT_ASSIGNMENT_REQUIRES_GIFT_WORKFLOW: Gift tag assignment must use the Gift Approval Workflow"
      );
    }

    const tag = await tagRepository.findById(payload.assignedTag);

    if (!tag) {
      throw new AppError(404, "Tag not found");
    }

    // Check if tag is already assigned to another user
    if (tag.owner && tag.owner.toString() !== order.user?.toString()) {
      throw new AppError(
        400,
        "This tag is already assigned to another user/order",
      );
    }

    // Check if tag is already assigned to another active order
    const existingOrderWithTag = await Order.findOne({
      $or: [
        { assignedTag: payload.assignedTag },
        { "assignedTags.tag": payload.assignedTag },
      ],
      fulfillmentStatus: { $nin: ["cancelled", "returned"] },
      _id: { $ne: id },
    });

    if (existingOrderWithTag) {
      throw new AppError(
        400,
        "This tag is already assigned to another active order",
      );
    }

    const existingAssignedTagsForManual = order.assignedTags || [];

    // Update tag ownership & gift message synchronization
    // For gift orders, owner MUST remain null until the recipient claims the tag.
    const updateOptions = session ? { session } : {};
    const resolvedOwner = resolveTagOwnerForOrder(order);
    const tagUpdateFields = {
      owner: resolvedOwner,
      isActivated: Boolean(resolvedOwner),
      activatedAt: resolvedOwner ? new Date() : null,
      assignedOrderId: id,
    };
    if (order.purchaseType === "gift") {
      if (order.giftOption === "different" && Array.isArray(order.giftMessages) && order.giftMessages.length > 0) {
        const targetIndex = (existingAssignedTagsForManual.length || 0) + 1;
        const msgEntry =
          order.giftMessages.find((m) => m.tagIndex === targetIndex) ||
          order.giftMessages[existingAssignedTagsForManual.length || 0];
        if (msgEntry?.message && typeof msgEntry.message === "string" && msgEntry.message.trim() !== "") {
          tagUpdateFields.personalMessage = msgEntry.message.trim();
        }
      } else if (order.giftMessage && typeof order.giftMessage === "string" && order.giftMessage.trim() !== "") {
        tagUpdateFields.personalMessage = order.giftMessage.trim();
      }
    }
    await tagRepository.updateTag(
      tag._id,
      tagUpdateFields,
      updateOptions,
    );

    // Add to order's assigned tags (deduplicate)
    const alreadyExists = existingAssignedTagsForManual.some(
      (item) =>
        item.tag?._id?.toString() === tag._id.toString() ||
        item.tag?.toString() === tag._id.toString(),
    );

    if (!alreadyExists) {
      payload.assignedTags = [
        ...existingAssignedTagsForManual.map((item) => ({
          tag: item.tag?._id || item.tag,
          assignedAt: item.assignedAt || new Date(),
          assignedBy: item.assignedBy || "admin",
        })),
        {
          tag: tag._id,
          assignedAt: new Date(),
          assignedBy: "admin",
        },
      ];
    }

    // Set primary assigned tag if not set
    if (!order.assignedTag) {
      payload.assignedTag = tag._id;
    }
  }

  // ✅ 5. CALCULATE TAG ASSIGNMENT STATUS
  const requiredQty =
    order.items?.length > 0
      ? order.items.reduce((sum, item) => sum + (item.quantity || 1), 0)
      : order.quantity || 1;

  const existingAssignedTags = order.assignedTags || [];
  const newAssignedTags = payload.assignedTags || existingAssignedTags;

  let finalAssignedCount = 0;

  // Count unique tags
  const uniqueTagIds = new Set();
  for (const item of newAssignedTags) {
    const tagId = item.tag?._id?.toString() || item.tag?.toString();
    if (tagId) {
      uniqueTagIds.add(tagId);
    }
  }

  // Also check assignedTag field
  if (payload.assignedTag || order.assignedTag) {
    const tagId =
      payload.assignedTag?.toString() || order.assignedTag?.toString();
    if (tagId) {
      uniqueTagIds.add(tagId);
    }
  }

  finalAssignedCount = uniqueTagIds.size;

  // Determine tag assignment status
  if (finalAssignedCount === 0) {
    payload.tagAssignmentStatus = "none";
  } else if (finalAssignedCount < requiredQty) {
    payload.tagAssignmentStatus = "partial";
  } else {
    payload.tagAssignmentStatus = "complete";
  }

  // ✅ 6. VALIDATE FULFILLMENT STATUS WITH TAG ASSIGNMENT
  if (
    ["assigned", "shipped", "delivered"].includes(payload.fulfillmentStatus) &&
    finalAssignedCount < requiredQty
  ) {
    throw new AppError(
      400,
      `Cannot set status to "${payload.fulfillmentStatus}" without complete tag assignment. Required: ${requiredQty}, Assigned: ${finalAssignedCount}`,
    );
  }

  if (
    payload.fulfillmentStatus === "assigned" &&
    finalAssignedCount < requiredQty
  ) {
    throw new AppError(
      400,
      `All tags must be assigned before marking as "assigned". Required: ${requiredQty}, Assigned: ${finalAssignedCount}`,
    );
  }

  // ✅ 7. SET TIMESTAMPS FOR STATUS CHANGES
  if (
    payload.fulfillmentStatus === "delivered" &&
    order.fulfillmentStatus !== "delivered"
  ) {
    payload.deliveredAt = new Date();
  }

  if (
    payload.fulfillmentStatus === "cancelled" &&
    order.fulfillmentStatus !== "cancelled"
  ) {
    payload.cancelledAt = new Date();
    payload.cancelledBy = user?.userId || user?._id?.toString() || "admin";

    // Log cancellation reason
    if (!payload.cancellationReason) {
      payload.cancellationReason = "Order cancelled by admin";
    }

    // ✅ 8. HANDLE TAG RELEASE ON CANCELLATION
    if (finalAssignedCount > 0) {
      const tagIds = Array.from(uniqueTagIds);
      try {
        for (const tagId of tagIds) {
          const releaseOptions = session ? { session } : {};
          await tagRepository.resetTag(tagId, releaseOptions);
        }
        logger.info(
          `✅ Released ${tagIds.length} tags from cancelled order ${id}`,
        );
      } catch (error) {
        logger.error(`❌ Failed to release tags for order ${id}:`, error);
        // Don't block cancellation if tag release fails
        // The tags will be cleaned up by the media cleanup job
        payload._tagReleaseErrors = error.message;
      }
    }

    // ✅ 9. HANDLE REFUND FOR PAID ORDERS
    if (order.paymentStatus === "paid" || order.paymentStatus === "succeeded") {
      if (order.stripePaymentIntentId) {
        try {
          const refundAmount = order.grandTotal || 0;
          const refund = await stripe.refunds.create({
            payment_intent: order.stripePaymentIntentId,
            amount: Math.round(refundAmount * 100),
            reason: "requested_by_customer",
            metadata: {
              orderId: order._id.toString(),
              cancellationReason:
                payload.cancellationReason || "Order cancelled",
            },
          });

          payload.paymentStatus = "refunded";
          payload.refundStatus = "completed";
          payload.refundProcessedAt = new Date();
          payload.refundTransactionId = refund.id;
          payload.refundAmount = refundAmount;

          logger.info(`✅ Refund processed for order ${id}: ${refund.id}`);
        } catch (error) {
          logger.error(`❌ Refund failed for order ${id}:`, error);
          // Don't block cancellation if refund fails
          payload._refundError = error.message;

          // Create admin notification for failed refund
          await createAdminNotification({
            type: "REFUND_FAILED",
            orderId: order._id,
            userId: order.user,
            error: error.message,
            message: `Refund failed for cancelled order ${order._id}`,
          });
        }
      }
    }

    // ✅ RESTOCK INVENTORY ON CANCELLATION
    if (order.isStockDeducted) {
      await restoreOrderInventory(order, session);
      payload.isStockDeducted = false;
    }
  }

  // ✅ HANDLE RESTOCK ON RETURN
  if (
    payload.fulfillmentStatus === "returned" &&
    order.fulfillmentStatus !== "returned" &&
    order.isStockDeducted
  ) {
    await restoreOrderInventory(order, session);
    payload.isStockDeducted = false;
  }

  // ✅ HANDLE STOCK DEDUCTION IF ORDER TRANSITIONS TO PAID
  if (
    (payload.paymentStatus === "paid" || payload.paymentStatus === "succeeded") &&
    !order.isStockDeducted &&
    payload.fulfillmentStatus !== "cancelled" &&
    order.fulfillmentStatus !== "cancelled"
  ) {
    await deductOrderInventory(order, session);
    payload.isStockDeducted = true;
    payload.stockDeductedAt = new Date();
  }

  // ✅ 10. UPDATE ORDER WITH SESSION SUPPORT
  let updatedOrder;
  if (session) {
    updatedOrder = await orderRepository.updateOrder(id, payload, session);
  } else {
    updatedOrder = await orderRepository.updateOrder(id, payload);
  }

  // ✅ 11. LOG STATUS CHANGE (AUDIT TRAIL)
  if (
    payload.fulfillmentStatus &&
    payload.fulfillmentStatus !== order.fulfillmentStatus
  ) {
    // ✅ Dispatch idempotent Shipping Confirmation email when order transitions to "shipped"
    if (payload.fulfillmentStatus === "shipped") {
      try {
        let recipientEmail =
          updatedOrder?.shippingAddress?.email ||
          updatedOrder?.guestCustomer?.email ||
          order.shippingAddress?.email ||
          order.guestCustomer?.email ||
          null;
        if (!recipientEmail && (updatedOrder?.user || order.user)) {
          const buyerDoc = await User.findById(updatedOrder?.user || order.user).select("email").lean();
          recipientEmail = buyerDoc?.email || null;
        }
        if (recipientEmail) {
          const claimedShipEmail = await Order.findOneAndUpdate(
            { _id: order._id, "emailsSent.shippingConfirmation": { $ne: true } },
            { $set: { "emailsSent.shippingConfirmation": true } },
            { returnDocument: "after" }
          );
          if (claimedShipEmail) {
            await sendEmail({
              to: recipientEmail,
              subject: `Your MyInspireTag Order Has Shipped! (#${String(order._id).slice(-8).toUpperCase()})`,
              html: shippingConfirmationTemplate({ order: updatedOrder || order }),
            });
            logger.info(`📧 Shipping confirmation email dispatched for order ${order._id}`);
          }
        }
      } catch (shipEmailErr) {
        logger.warn(`⚠️ Shipping confirmation email failed for order ${order._id}: ${shipEmailErr.message}`);
      }
    }

    const changeLog = {
      orderId: order._id,
      from: order.fulfillmentStatus,
      to: payload.fulfillmentStatus,
      changedAt: new Date(),
      changedBy: user?.userId || user?._id?.toString() || "system",
      reason: payload.changeReason || null,
      metadata: {
        tagAssignmentStatus: payload.tagAssignmentStatus,
        paymentStatus: payload.paymentStatus || order.paymentStatus,
      },
    };

    try {
      // Save to order status history (if you have a collection for this)
      // await OrderStatusHistory.create(changeLog);

      // Or log it
      logger.info(
        `📝 Order ${id} status changed: ${changeLog.from} → ${changeLog.to}`,
      );
    } catch (error) {
      logger.error(`Failed to log status change for order ${id}:`, error);
    }
  }

  // ✅ 12. NOTIFICATIONS FOR ADMIN
  if (payload.fulfillmentStatus === "pending_assignment") {
    // Tag assignment is pending
    await createAdminNotification({
      type: "TAG_ASSIGNMENT_PENDING",
      orderId: order._id,
      userId: order.user,
      requiredQty,
      assignedCount: finalAssignedCount,
      message: `Order ${order._id} requires tag assignment. Required: ${requiredQty}, Assigned: ${finalAssignedCount}`,
    });
  }

  if (payload.fulfillmentStatus === "cancelled") {
    await createAdminNotification({
      type: "ORDER_CANCELLED",
      orderId: order._id,
      userId: order.user,
      reason: payload.cancellationReason,
      refundProcessed: !!payload.refundTransactionId,
      message: `Order ${order._id} was cancelled${payload.cancellationReason ? `: ${payload.cancellationReason}` : ""}`,
    });
  }

  // ✅ 13. TRACK DELIVERY METRICS
  if (payload.fulfillmentStatus === "delivered" && !order.deliveredAt) {
    const timeToDeliver =
      (new Date() - new Date(order.createdAt)) / (1000 * 60 * 60 * 24);
    logger.info(`📦 Order ${id} delivered in ${timeToDeliver.toFixed(1)} days`);
  }

  return updatedOrder;
};

/**
 * Cancel Order (User or Admin)
 */
const cancelOrder = async (orderId, userId, reason, cancelledBy = "user") => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  const cancellableStatuses = ["pending", "assigned"];
  if (!cancellableStatuses.includes(order.fulfillmentStatus)) {
    throw new AppError(
      400,
      `Order cannot be cancelled in ${order.fulfillmentStatus} status`,
    );
  }

  if (cancelledBy === "user" && (!order.user || order.user.toString() !== userId.toString())) {
    throw new AppError(httpStatus.FORBIDDEN, "You are not authorized to cancel this order");
  }

  let refundProcessed = false;
  let refundTransactionId = null;
  const refundAmount = order.grandTotal || ((order.product?.price || 0) * (order.quantity || 1));

  if ((order.paymentStatus === "paid" || order.paymentStatus === "succeeded") && order.stripePaymentIntentId) {
    try {
      const refund = await stripe.refunds.create({
        payment_intent: order.stripePaymentIntentId,
        reason: "requested_by_customer",
      });
      refundProcessed = true;
      refundTransactionId = refund.id;
    } catch (error) {
      console.error("Refund failed:", error);
      throw new AppError(500, "Refund failed. Please contact support.");
    }
  }

  // Restore stock atomically if it was previously deducted
  if (order.isStockDeducted) {
    await restoreOrderInventory(order);
  }

  const updatedOrder = await orderRepository.updateOrder(orderId, {
    fulfillmentStatus: "cancelled",
    cancellationReason: reason,
    cancelledAt: new Date(),
    cancelledBy,
    isStockDeducted: false,
    ...(refundProcessed && {
      paymentStatus: "refunded",
      refundStatus: "completed",
      refundProcessedAt: new Date(),
      refundTransactionId,
      refundAmount,
    }),
  });

  if (order.assignedTag) {
    await tagRepository.resetTag(order.assignedTag._id);
  }

  return updatedOrder;
};

/**
 * Request Refund (User)
 */
const requestRefund = async (orderId, userId, reason) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  if (!order.user || order.user.toString() !== userId.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not authorized to request refund for this order",
    );
  }

  if (order.paymentStatus !== "paid" && order.paymentStatus !== "succeeded") {
    throw new AppError(400, "Only paid orders can be refunded");
  }

  if (order.refundStatus !== "none") {
    throw new AppError(400, "Refund already requested or processed");
  }

  if (["shipped", "delivered"].includes(order.fulfillmentStatus)) {
    throw new AppError(
      400,
      "For shipped or delivered orders, please request a return first",
    );
  }

  if (order.fulfillmentStatus === "returned") {
    throw new AppError(400, "This order is already returned");
  }

  return orderRepository.updateOrder(orderId, {
    refundStatus: "requested",
    refundReason: reason,
    refundRequestedAt: new Date(),
  });
};

/**
 * Process Refund (Admin)
 */
const processRefund = async (orderId, approve = true, rejectReason = null) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  if (order.refundStatus !== "requested") {
    throw new AppError(400, "No pending refund request");
  }

  if (!approve) {
    return orderRepository.updateOrder(orderId, {
      refundStatus: "rejected",
      refundReason: rejectReason || "Refund request rejected",
    });
  }

  if (!order.stripePaymentIntentId) {
    throw new AppError(400, "No payment intent found for this order");
  }

  try {
    const refundAmount = order.grandTotal || ((order.product?.price || 0) * (order.quantity || 1));

    const refund = await stripe.refunds.create({
      payment_intent: order.stripePaymentIntentId,
      amount: Math.round(refundAmount * 100),
      reason: "requested_by_customer",
    });

    const updatePayload = {
      refundStatus: "completed",
      paymentStatus: "refunded",
      refundProcessedAt: new Date(),
      refundTransactionId: refund.id,
      refundAmount,
    };

    if (
      ["pending", "assigned", "cancelled"].includes(order.fulfillmentStatus)
    ) {
      updatePayload.fulfillmentStatus = "cancelled";
      updatePayload.cancelledAt = new Date();
      updatePayload.cancelledBy = "admin";
      updatePayload.cancellationReason = "Refund processed";
    }

    if (order.isStockDeducted) {
      await restoreOrderInventory(order);
      updatePayload.isStockDeducted = false;
    }

    const updatedOrder = await orderRepository.updateOrder(
      orderId,
      updatePayload,
    );

    if (order.assignedTag && ["assigned"].includes(order.fulfillmentStatus)) {
      await tagRepository.resetTag(order.assignedTag._id);
    }

    return updatedOrder;
  } catch (error) {
    console.error("Stripe refund failed:", error);
    throw new AppError(
      500,
      "Refund processing failed. Please try again or contact support.",
    );
  }
};

/**
 * Request Return (User)
 */
const requestReturn = async (orderId, userId, reason) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  if (!order.user || order.user.toString() !== userId.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You are not authorized to request return for this order",
    );
  }

  if (order.paymentStatus !== "paid" && order.paymentStatus !== "succeeded") {
    throw new AppError(400, "Only paid orders can be returned");
  }

  const returnableStatuses = ["delivered"];
  if (!returnableStatuses.includes(order.fulfillmentStatus)) {
    throw new AppError(
      400,
      `Order cannot be returned in ${order.fulfillmentStatus} status`,
    );
  }

  if (!order.deliveredAt) {
    throw new AppError(400, "Delivery date not found");
  }

  const returnWindowDays = 3;
  const now = new Date();
  const deliveredAt = new Date(order.deliveredAt);
  const diffTime = now - deliveredAt;
  const diffDays = diffTime / (1000 * 60 * 60 * 24);

  if (diffDays > returnWindowDays) {
    throw new AppError(
      400,
      `Return request is allowed only within ${returnWindowDays} days of delivery`,
    );
  }

  if (order.returnStatus !== "none") {
    throw new AppError(400, "Return already requested or processed");
  }

  return orderRepository.updateOrder(orderId, {
    returnStatus: "requested",
    returnReason: reason,
    returnRequestedAt: new Date(),
  });
};

/**
 * Process Return (Admin)
 */
const processReturn = async (
  orderId,
  approve = true,
  trackingNumber = null,
  rejectReason = null,
) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  if (order.returnStatus !== "requested") {
    throw new AppError(400, "No pending return request");
  }

  if (!approve) {
    return orderRepository.updateOrder(orderId, {
      returnStatus: "rejected",
      returnReason: rejectReason || "Return request rejected",
    });
  }

  const updateData = {
    returnStatus: "approved",
    returnApprovedAt: new Date(),
  };

  if (trackingNumber) {
    updateData.returnTrackingNumber = trackingNumber;
    updateData.returnStatus = "shipped";
    updateData.returnShippedAt = new Date();
  }

  return orderRepository.updateOrder(orderId, updateData);
};

/**
 * Complete Return (Admin)
 */
const completeReturn = async (orderId) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  if (!["approved", "shipped", "received"].includes(order.returnStatus)) {
    throw new AppError(400, "Return is not ready to complete");
  }

  const refundAmount = order.grandTotal || ((order.product?.price || 0) * (order.quantity || 1));
  let refundTransactionId = null;

  // Paid order must be refunded before marking return completed
  if (order.paymentStatus === "paid" || order.paymentStatus === "succeeded") {
    if (!order.stripePaymentIntentId) {
      throw new AppError(
        400,
        "No payment intent found for this order. Cannot complete return without refund.",
      );
    }

    try {
      const refund = await stripe.refunds.create({
        payment_intent: order.stripePaymentIntentId,
        amount: Math.round(refundAmount * 100),
        reason: "requested_by_customer",
      });

      refundTransactionId = refund.id;
    } catch (error) {
      console.error("Refund failed:", error);
      throw new AppError(500, "Refund failed while completing return");
    }
  }

  if (order.isStockDeducted) {
    await restoreOrderInventory(order);
  }

  const updatedOrder = await orderRepository.updateOrder(orderId, {
    returnStatus: "completed",
    returnReceivedAt: new Date(),
    fulfillmentStatus: "returned",
    isStockDeducted: false,
    ...((order.paymentStatus === "paid" || order.paymentStatus === "succeeded") && {
      paymentStatus: "refunded",
      refundStatus: "completed",
      refundProcessedAt: new Date(),
      refundTransactionId,
      refundAmount,
    }),
  });

  if (order.assignedTag) {
    await tagRepository.resetTag(order.assignedTag._id);
  }

  return updatedOrder;
};

/**
 * Update Shipping Address (User)
 */
const updateShippingAddress = async (orderId, userId, shippingAddress) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(httpStatus.NOT_FOUND, "Order not found");
  }

  // Guest orders cannot be edited via this endpoint
  if (!order.user) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "Guest order addresses cannot be updated via this endpoint",
    );
  }

  // Check if user owns the order (robust toString on both sides)
  if (order.user.toString() !== userId.toString()) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You don't have permission to update this order",
    );
  }

  // Check if address can be updated (only before shipping)
  const uneditableStatuses = ["shipped", "delivered", "cancelled", "returned"];
  if (uneditableStatuses.includes(order.fulfillmentStatus)) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Cannot update address when order status is ${order.fulfillmentStatus}`,
    );
  }

  // Update shipping address (allow all provided fields; fall back to existing)
  const updatedOrder = await orderRepository.updateOrder(orderId, {
    shippingAddress: {
      fullName: shippingAddress.fullName ?? order.shippingAddress?.fullName,
      email: shippingAddress.email ?? order.shippingAddress?.email,
      phone: shippingAddress.phone ?? order.shippingAddress?.phone,
      address: shippingAddress.address ?? order.shippingAddress?.address,
      city: shippingAddress.city ?? order.shippingAddress?.city,
      state: shippingAddress.state ?? order.shippingAddress?.state,
      postalCode: shippingAddress.postalCode ?? order.shippingAddress?.postalCode,
      country: shippingAddress.country ?? order.shippingAddress?.country,
    },
  });

  return updatedOrder;
};

/**
 * Approve Gift Message (Admin)
 */
const approveGiftMessage = async (orderId, adminNote = null) => {
  const order = await orderRepository.findById(orderId);
  if (!order) {
    throw new AppError(404, "Order not found");
  }
  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(
      400,
      "Cannot approve gift message for an unpaid, pending, or failed-payment order",
      "UNPAID_GIFT_ORDER"
    );
  }

  const pendingGifts = await PendingQuote.find({
    order: orderId,
    type: "gift",
    status: "pending",
  }).select("_id");

  if (pendingGifts.length > 0) {
    await giftWorkflowService.bulkApproveGifts({
      giftIds: pendingGifts.map((g) => g._id.toString()),
      adminNote,
    });
    return orderRepository.findById(orderId);
  }

  const anyGift = await PendingQuote.findOne({ order: orderId, type: "gift" });
  if (anyGift) {
    throw new AppError(400, `No pending gift messages to approve (current order status: ${order.giftMessageStatus})`);
  }

  // Fallback for legacy orders without PendingQuote records
  return _legacyApproveGiftMessage(orderId, adminNote);
};

const _legacyApproveGiftMessage = async (orderId, adminNote = null) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot approve gift message for an unpaid order");
  }

  const giftMsg =
    order.giftMessage ||
    order.items?.find((i) => i.giftMessage)?.giftMessage;

  if (!giftMsg) {
    throw new AppError(400, "No gift message found");
  }

  if (order.giftMessageStatus === "approved") {
    throw new AppError(400, "Gift message already approved");
  }

  if (order.giftMessageStatus === "rejected") {
    throw new AppError(400, "Gift message already rejected");
  }

  // Resolve sender name
  let senderName = order.giftSenderName || null;
  if (!senderName && order.user) {
    try {
      const userDoc = await User.findById(order.user).select("name");
      senderName = userDoc?.name || null;
    } catch {}
  }
  if (!senderName) {
    senderName =
      order.shippingAddress?.fullName ||
      order.guestCustomer?.fullName ||
      "A loved one";
  }

  // Build structured dedication metadata
  const giftDedication = {
    text: giftMsg,
    senderName,
    recipientName: order.shippingAddress?.fullName || null,
    orderId: order._id,
  };

  // 1. Create or Update dedicated Quote record with isGift: true & isPersonalGift: true
  let quote = await Quote.findOne({ order: order._id, isGift: true });
  if (!quote) {
    quote = await Quote.create({
      text: giftMsg,
      category: "gift",
      author: senderName,
      giftSenderName: senderName,
      user: order.user || null,
      order: order._id,
      giftDedication,
      isGift: true,
      isPersonalGift: true,
      recipientUser: order.giftClaimedBy || null,
      isActive: true,
      allowReuse: false,
    });
  } else {
    quote.text = giftMsg;
    quote.author = senderName;
    quote.giftSenderName = senderName;
    if (order.user && !quote.user) {
      quote.user = order.user;
    }
    quote.giftDedication = giftDedication;
    quote.isGift = true;
    quote.isPersonalGift = true;
    quote.isActive = true;
    if (order.giftClaimedBy) {
      quote.recipientUser = order.giftClaimedBy;
    }
    await quote.save();
  }

  // 2. Mark any matching PendingQuote as approved
  await PendingQuote.updateMany(
    { order: order._id },
    {
      status: "approved",
      reviewedAt: new Date(),
      adminNote: adminNote || null,
    }
  );

  // 3. Mark Order.giftMessageStatus = "approved" and save quote back-reference
  const updatedOrder = await orderRepository.updateOrder(orderId, {
    giftMessage: order.giftMessage || giftMsg,
    giftMessageStatus: "approved",
    giftMessageReviewedAt: new Date(),
    giftMessageAdminNote: adminNote,
    quote: quote._id,
  });

  // 4. If physical tags are assigned to this order, sync tag.personalMessage and create QuoteAssignment (priority: 100) linked to the tag
  const allTags = await getOrderTagIds(orderId, order);
  if (allTags && allTags.length > 0) {
    if (order.giftOption === "different" && Array.isArray(order.giftMessages) && order.giftMessages.length > 0) {
      for (let i = 0; i < allTags.length; i++) {
        const tagId = allTags[i];
        const msgEntry = order.giftMessages.find((m) => m.tagIndex === i + 1) || order.giftMessages[i];
        const specificMsg = msgEntry?.message?.trim() || giftMsg;
        await Tag.findByIdAndUpdate(tagId, { personalMessage: specificMsg, assignedOrderId: order._id });

        let specificQuote = await Quote.findOne({ order: order._id, text: specificMsg });
        if (!specificQuote) {
          specificQuote = quote;
        }

        await QuoteAssignment.findOneAndUpdate(
          { quote: specificQuote._id, tag: tagId, assignmentType: "tag" },
          {
            quote: specificQuote._id,
            tag: tagId,
            assignmentType: "tag",
            priority: 100,
            isActive: true,
          },
          { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
        );
      }
    } else {
      if (!quote.tag) {
        quote.tag = allTags[0];
        await quote.save();
      }

      for (const tagId of allTags) {
        await Tag.findByIdAndUpdate(tagId, { personalMessage: giftMsg, assignedOrderId: order._id });
        await QuoteAssignment.findOneAndUpdate(
          { quote: quote._id, tag: tagId, assignmentType: "tag" },
          {
            quote: quote._id,
            tag: tagId,
            assignmentType: "tag",
            priority: 100,
            isActive: true,
          },
          { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
        );
      }
    }
  }

  // 5. If gift was already claimed by a recipient, ensure ReceivedQuote is recorded
  if (order.giftClaimedBy) {
    try {
      const existingReceived = await ReceivedQuote.findOne({
        user: order.giftClaimedBy,
        quote: quote._id,
      });
      if (!existingReceived) {
        await ReceivedQuote.create({
          user: order.giftClaimedBy,
          quote: quote._id,
          order: order._id,
          categorySlug: "gift",
          receivedAt: new Date(),
          source: "personal",
          dayKey: getDayKey(),
          isRead: true,
          metadata: {
            orderId: order._id.toString(),
            sourceType: "personal_gift",
            giftSenderName: senderName,
          },
        });
      }
    } catch (e) {
      logger.warn(`Could not sync ReceivedQuote in reviewGiftMessage: ${e.message}`);
    }
  }

  return updatedOrder;
};

/**
 * Reject Gift Message (Admin)
 */
const rejectGiftMessage = async (orderId, adminNote = null) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(
      400,
      "Cannot reject gift message for an unpaid, pending, or failed-payment order",
      "UNPAID_GIFT_ORDER"
    );
  }

  const pendingGifts = await PendingQuote.find({
    order: orderId,
    type: "gift",
    status: "pending",
  }).select("_id");

  if (pendingGifts.length > 0) {
    for (const g of pendingGifts) {
      await giftWorkflowService.rejectGift(g._id, {
        adminNote,
        rejectionReason: adminNote,
      });
    }
    return orderRepository.findById(orderId);
  }

  const giftMsg =
    order.giftMessage ||
    order.items?.find((i) => i.giftMessage)?.giftMessage;

  if (!giftMsg) {
    throw new AppError(400, "No gift message found");
  }

  if (order.giftMessageStatus === "rejected") {
    throw new AppError(400, "Gift message already rejected");
  }

  if (order.giftMessageStatus === "approved") {
    throw new AppError(400, "Gift message already approved");
  }

  return orderRepository.updateOrder(orderId, {
    giftMessage: order.giftMessage || giftMsg,
    giftMessageStatus: "rejected",
    giftMessageReviewedAt: new Date(),
    giftMessageAdminNote: adminNote,
  });
};

/**
 * Add Tag to Order (Admin)
 */
const addTagToOrder = async (orderId, tagId, giftId = null) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot assign tags to an unpaid order");
  }

  ensureOrderTagsEditable(order);

  // If caller explicitly targets a giftId, delegate to authoritative giftWorkflowService
  if (giftId) {
    const result = await giftWorkflowService.assignTagsBulk({
      assignments: [{ giftId, tagId }],
    });
    if (result.failed && result.failed.length > 0) {
      throw new AppError(result.failed[0].code || 400, result.failed[0].message);
    }
    return orderRepository.findById(orderId);
  }

  // Enforce Gift Approval Workflow for gift items: legacy addTagToOrder may ONLY assign unassigned "self" units
  const orderItems = Array.isArray(order.items) ? order.items : [];
  const selfItems = orderItems.filter(
    (item) => (item.purchaseType || order.purchaseType || "self") === "self"
  );
  const selfRequired =
    orderItems.length > 0
      ? selfItems.reduce((sum, item) => sum + (item.quantity || 1), 0)
      : order.purchaseType === "gift"
        ? 0
        : (order.quantity || 1);
  const selfAssigned =
    orderItems.length > 0
      ? selfItems.reduce((sum, item) => sum + (item.assignedTags?.length || 0), 0)
      : (order.assignedTags?.length || 0);

  if (selfRequired === 0 || selfAssigned >= selfRequired) {
    const hasGift =
      order.purchaseType === "gift" ||
      orderItems.some((item) => item.purchaseType === "gift");
    if (hasGift) {
      throw new AppError(
        400,
        "GIFT_ASSIGNMENT_REQUIRES_GIFT_WORKFLOW: Gift tags must be assigned through the Gift Approval Workflow with an approved giftId"
      );
    }
  }

  const requiredQty = getOrderRequiredQty(order);
  const existingAssignedTags = order.assignedTags || [];

  if (existingAssignedTags.length >= requiredQty) {
    throw new AppError(400, "All required tags are already assigned");
  }

  const alreadyExists = existingAssignedTags.some(
    (item) => getTagId(item) === tagId.toString(),
  );

  if (alreadyExists) {
    throw new AppError(400, "This tag is already assigned to this order");
  }

  // For Self units (pure self or self item inside a mixed self+gift order):
  // - Preserve Self ownership: owner = order.user || null
  // - Never sync gift message to a Self tag
  const resolvedTagOwner = order.user?._id || order.user || null;
  await ensureTagAvailableForOrder(tagId, orderId, resolvedTagOwner);

  const tag = await tagRepository.assignTagAtomically(tagId, orderId, resolvedTagOwner, null);

  if (!tag) {
    throw new AppError(400, "Tag is not available or has already been assigned to another order");
  }

  // Preserve subscriber elevation for owned Self tags
  if (resolvedTagOwner) {
    try {
      const buyerUser = await User.findById(resolvedTagOwner).lean();
      if (buyerUser?.isPremium || buyerUser?.subscriptionTier === "subscriber") {
        await Tag.updateOne({ _id: tag._id }, { $set: { subscriptionType: "subscriber" } });
      }
    } catch (subErr) {
      logger.warn(`Failed to elevate subscriber tag ${tag._id}: ${subErr.message}`);
    }
  }

  const updatedAssignedTags = [
    ...existingAssignedTags.map((item) => ({
      tag: item.tag?._id || item.tag,
      assignedAt: item.assignedAt || new Date(),
      assignedBy: item.assignedBy || "admin",
    })),
    {
      tag: tag._id,
      assignedAt: new Date(),
      assignedBy: "admin",
    },
  ];

  // Push tag onto the first Self item that still needs a tag (without exceeding its quantity)
  const targetSelfItem = selfItems.find(
    (item) => (item.assignedTags?.length || 0) < (item.quantity || 1)
  );
  if (targetSelfItem && targetSelfItem._id) {
    await Order.updateOne(
      { _id: orderId, "items._id": targetSelfItem._id },
      { $addToSet: { "items.$.assignedTags": tag._id } }
    );
  }

  await orderRepository.updateOrder(orderId, {
    assignedTags: updatedAssignedTags,
    assignedTag: order.assignedTag || tag._id,
  });

  // Recalculate fulfillment & assignment status deterministically across Self + Gift units
  const recalc = await giftWorkflowService.recalculateOrderGiftAndFulfillmentState(orderId);
  const result = recalc?.order || (await orderRepository.findById(orderId));

  // Enqueue persistent outbox event for physical QR tag assignment (non-transactional operation)
  try {
    const buyerId = order.user?._id || order.user || null;
    if (buyerId && !order.isGift) {
      const shortOrderRef = `#${String(order._id).slice(-8).toUpperCase()}`;
      await enqueueOutboxEvent({
        eventKey: `tag_assigned:${order._id}:${tag._id}`,
        eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
        payload: {
          recipientId: String(buyerId),
          type: "tag_assigned",
          title: "QR Tag Assigned",
          message: `A physical MyInspireTag has been assigned to your order ${shortOrderRef}.`,
          entityType: "tag",
          entityId: String(tag._id),
          actionUrl: "/dashboard/user",
          eventKey: `tag_assigned:${order._id}:${tag._id}`,
          metadata: { orderRef: shortOrderRef, tagCode: tag.tagCode || null },
        },
      });
      triggerOutboxWakeup();
    }
  } catch (notifErr) {
    logger.warn("Failed to enqueue tag_assigned outbox event:", notifErr.message);
  }

  return result;
};

/**
 * Remove Tag from Order (Admin)
 * Supports optional session for transactional bulk operations
 */
const removeTagFromOrder = async (orderId, tagId, session = null) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot remove tags from an unpaid order");
  }

  ensureOrderTagsEditable(order);

  const targetTagId = tagId.toString();
  const existingAssignedTags = order.assignedTags || [];

  const existsInAssignedTags = existingAssignedTags.some(
    (item) => getTagId(item) === targetTagId,
  );

  const existsInAssignedTag = getTagId(order.assignedTag) === targetTagId;

  if (!existsInAssignedTags && !existsInAssignedTag) {
    throw new AppError(404, "Tag is not assigned to this order");
  }

  await tagRepository.resetTag(targetTagId, session);

  const updatedAssignedTags = existingAssignedTags
    .filter((item) => getTagId(item) !== targetTagId)
    .map((item) => ({
      tag: getTagId(item),
      assignedAt: item.assignedAt || new Date(),
      assignedBy: item.assignedBy || "admin",
    }));

  const requiredQty = getOrderRequiredQty(order);

  const tagAssignmentStatus = buildTagAssignmentStatus(
    updatedAssignedTags.length,
    requiredQty,
  );

  const result = await orderRepository.updateOrder(orderId, {
    assignedTags: updatedAssignedTags,
    assignedTag: updatedAssignedTags[0]?.tag || null,
    tagAssignmentStatus,
    fulfillmentStatus: resolveFulfillmentStatusForAssignment(tagAssignmentStatus),
  }, session);

  return result;
};

/**
 * Bulk Unassign Tags — orchestrates from the Order module
 *
 * For each tag ID, finds the related order and calls removeTagFromOrder()
 * so that Tag reset + Order update always stay synchronized.
 * Wrapped in a single MongoDB transaction.
 */
const bulkUnassignTags = async (tagIds) => {
  if (!tagIds || tagIds.length === 0) {
    throw new AppError(400, "No tag IDs provided");
  }

  const session = await mongoose.startSession();

  try {
    const result = await session.withTransaction(async () => {
      let totalModified = 0;

      for (const tagId of tagIds) {
        // Find the order that currently references this tag
        const order = await Order.findOne({
          fulfillmentStatus: { $nin: ["cancelled", "returned"] },
          $or: [
            { assignedTag: tagId },
            { "assignedTags.tag": tagId },
          ],
        }).session(session);

        if (!order) {
          // Tag may already be free — skip silently
          continue;
        }

        await removeTagFromOrder(order._id, tagId, session);
        totalModified++;
      }

      return { modifiedCount: totalModified };
    });

    return result;
  } finally {
    session.endSession();
  }
};

/**
 * Replace Order Tag (Admin)
 */
const replaceOrderTag = async (orderId, oldTagId, newTagId) => {
  const order = await orderRepository.findById(orderId);

  if (!order) {
    throw new AppError(404, "Order not found");
  }

  if (order.paymentStatus !== PAYMENT_STATUS.SUCCEEDED) {
    throw new AppError(400, "Cannot replace tags for an unpaid order");
  }

  ensureOrderTagsEditable(order);

  const targetOldTagId = oldTagId.toString();
  const targetNewTagId = newTagId.toString();

  if (targetOldTagId === targetNewTagId) {
    throw new AppError(400, "Old tag and new tag cannot be the same");
  }

  const existingAssignedTags = order.assignedTags || [];

  const oldExistsInAssignedTags = existingAssignedTags.some(
    (item) => getTagId(item) === targetOldTagId,
  );

  const oldExistsInAssignedTag = getTagId(order.assignedTag) === targetOldTagId;

  if (!oldExistsInAssignedTags && !oldExistsInAssignedTag) {
    throw new AppError(404, "Old tag is not assigned to this order");
  }

  const resolvedTagOwner = resolveTagOwnerForOrder(order);
  await ensureTagAvailableForOrder(
    targetNewTagId,
    orderId,
    resolvedTagOwner,
  );

  await tagRepository.resetTag(targetOldTagId);

  const giftMessageToSync =
    order.purchaseType === "gift" && order.giftMessage && typeof order.giftMessage === "string" && order.giftMessage.trim() !== ""
      ? order.giftMessage.trim()
      : null;

  const newTag = await tagRepository.assignTagAtomically(targetNewTagId, orderId, resolvedTagOwner, giftMessageToSync);

  if (!newTag) {
    throw new AppError(400, "New tag is not available or has already been assigned to another order");
  }

  let updatedAssignedTags = existingAssignedTags.map((item) => {
    if (getTagId(item) === targetOldTagId) {
      return {
        tag: newTag._id,
        assignedAt: new Date(),
        assignedBy: "admin",
      };
    }

    return {
      tag: getTagId(item),
      assignedAt: item.assignedAt || new Date(),
      assignedBy: item.assignedBy || "admin",
    };
  });

  if (!oldExistsInAssignedTags && oldExistsInAssignedTag) {
    updatedAssignedTags = [
      {
        tag: newTag._id,
        assignedAt: new Date(),
        assignedBy: "admin",
      },
      ...updatedAssignedTags,
    ];
  }

  const requiredQty = getOrderRequiredQty(order);

  const tagAssignmentStatus = buildTagAssignmentStatus(
    updatedAssignedTags.length,
    requiredQty,
  );

  const result = await orderRepository.updateOrder(orderId, {
    assignedTags: updatedAssignedTags,
    assignedTag: oldExistsInAssignedTag
      ? newTag._id
      : order.assignedTag || updatedAssignedTags[0]?.tag,
    tagAssignmentStatus,
    fulfillmentStatus: resolveFulfillmentStatusForAssignment(tagAssignmentStatus),
  });

  return result;
};

// ============================================================
// HELPER: Admin Notification
// ============================================================

const createAdminNotification = async (data) => {
  try {
    // You can implement this with email, Slack, or database
    // For now, log it
    logger.warn(`🔔 ADMIN NOTIFICATION: ${data.type}`, data);

    // Example: Save to admin_notifications collection
    // await AdminNotification.create(data);
  } catch (error) {
    logger.error("Failed to create admin notification:", error);
  }
};

// ============================================================
// EXPORTS
// ============================================================

export default {
  createOrder,
  createCheckout,
  createCheckoutSession,
  createManualOrder,
  confirmPaymentAndAssignTag,
  recordPaymentStatusTransition,
  canTransitionPaymentStatus,
  claimGiftOrder,
  getOrderById,
  getUserOrders,
  getUserTotalSpent,
  getAllOrders,
  getOrderStats,
  getGuestOrdersByEmail,
  updateOrder,
  cancelOrder,
  requestRefund,
  processRefund,
  requestReturn,
  processReturn,
  completeReturn,
  updateShippingAddress,
  approveGiftMessage,
  rejectGiftMessage,
  addTagToOrder,
  replaceOrderTag,
  removeTagFromOrder,
  bulkUnassignTags,
};
