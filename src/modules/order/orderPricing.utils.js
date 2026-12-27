export const GIFT_PERSONALIZATION_FEE = 5;

const hasNonEmptyString = (value) =>
  typeof value === "string" && value.trim().length > 0;

const hasNonEmptyGiftMessageEntry = (entries) =>
  Array.isArray(entries) && entries.some((entry) => hasNonEmptyString(entry?.message));

/**
 * Determine whether an order qualifies for the $5 Gift Personalization fee:
 * the Gift Option is selected AND a non-empty personalized message is provided.
 */
export const hasQualifyingGiftPersonalization = ({
  isGiftOrder = false,
  giftMessage = null,
  giftMessages = [],
  items = [],
} = {}) => {
  if (!isGiftOrder) {
    return false;
  }

  if (hasNonEmptyString(giftMessage) || hasNonEmptyGiftMessageEntry(giftMessages)) {
    return true;
  }

  if (Array.isArray(items)) {
    return items.some(
      (item) =>
        item?.purchaseType === "gift" &&
        (hasNonEmptyString(item?.giftMessage) ||
          hasNonEmptyGiftMessageEntry(item?.giftMessages))
    );
  }

  return false;
};

/**
 * Server-authoritative Gift Personalization fee calculation.
 * Never trusts client-supplied fee or total values.
 */
export const calculateGiftFee = (params = {}) =>
  hasQualifyingGiftPersonalization(params) ? GIFT_PERSONALIZATION_FEE : 0;

/**
 * Calculate order totals including optional server-calculated giftFee.
 */
export const calculateOrderTotals = (
  subtotal = 0,
  shippingCost = 0,
  discount = 0,
  giftFee = 0
) => {
  const safeSubtotal = Math.max(Number(subtotal) || 0, 0);
  const safeShipping = Math.max(Number(shippingCost) || 0, 0);
  const safeDiscount = Math.max(Number(discount) || 0, 0);
  const safeGiftFee = Math.max(Number(giftFee) || 0, 0);
  const grandTotal =
    Math.round(
      Math.max(safeSubtotal + safeGiftFee + safeShipping - safeDiscount, 0) * 100
    ) / 100;

  return {
    subtotal: safeSubtotal,
    giftFee: safeGiftFee,
    shippingCost: safeShipping,
    discount: safeDiscount,
    grandTotal,
  };
};

/**
 * Build Stripe Checkout line items from a persisted order.
 * Adds the Gift Personalization fee at most once when order.giftFee > 0.
 */
export const buildOrderStripeLineItems = (order, currency = "usd") => {
  const lineItems = [];

  if (order?.items && order.items.length > 0) {
    for (const item of order.items) {
      const product = item.product || {};
      lineItems.push({
        price_data: {
          currency,
          product_data: {
            name: product.name || "Product",
            images: product.image?.url ? [product.image.url] : [],
          },
          unit_amount: Math.round(item.unitPrice * 100),
        },
        quantity: item.quantity,
      });
    }
  } else if (order?.product) {
    const product = order.product || {};
    lineItems.push({
      price_data: {
        currency,
        product_data: {
          name: product.name || "Product",
          images: product.image?.url ? [product.image.url] : [],
        },
        unit_amount: Math.round((order.product.price || 0) * 100),
      },
      quantity: order.quantity || 1,
    });
  }

  if (order?.giftFee && Number(order.giftFee) > 0) {
    lineItems.push({
      price_data: {
        currency,
        product_data: {
          name: "Gift Personalization",
        },
        unit_amount: Math.round(Number(order.giftFee) * 100),
      },
      quantity: 1,
    });
  }

  if (order?.shippingCost && Number(order.shippingCost) > 0) {
    lineItems.push({
      price_data: {
        currency,
        product_data: {
          name: "Shipping",
        },
        unit_amount: Math.round(Number(order.shippingCost) * 100),
      },
      quantity: 1,
    });
  }

  return lineItems;
};
