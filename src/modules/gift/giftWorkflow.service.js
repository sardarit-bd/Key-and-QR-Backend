import crypto from "crypto";
import mongoose from "mongoose";
import PendingQuote from "../../models/pendingQuote.model.js";
import Quote from "../quote/quote.model.js";
import Order from "../order/order.model.js";
import Tag from "../tag/tag.model.js";
import QuoteAssignment from "../quoteAssignment/quoteAssignment.model.js";
import { enqueueOutboxEvent } from "../outbox/outbox.service.js";
import ApiError from "../../utils/AppError.js";

const TERMINAL_FULFILLMENT_STATUSES = new Set([
  "shipped",
  "delivered",
  "cancelled",
  "returned",
]);

/**
 * Deterministic hash of (orderId, normalized text) used solely for UI grouping
 * of identical "same" messages. Never couples approval or assignment state.
 */
export function computeMessageGroupHash(orderId, text) {
  const normalized = `${String(orderId || "")}:${String(text || "").trim()}`;
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

/**
 * Pure deterministic derivation of Order-level giftSummary, giftMessageStatus,
 * tagAssignmentStatus, and fulfillmentStatus from per-unit Self + Gift states.
 *
 * Rules:
 * - Never relies on order.assignedTags.length === requiredQty.
 * - Tracks Self units and Gift units independently.
 * - Unresolved pending or rejected gifts ALWAYS block fulfillment readiness.
 * - Preserves terminal fulfillment statuses (shipped, delivered, cancelled, returned).
 */
export function computeOrderGiftAndFulfillmentState(order, gifts = []) {
  const items = Array.isArray(order?.items) ? order.items : [];

  let selfRequired = 0;
  let selfAssigned = 0;

  for (const item of items) {
    const itemType = item.purchaseType || order?.purchaseType || "self";
    if (itemType === "self") {
      selfRequired += Number(item.quantity || 1);
      selfAssigned += Array.isArray(item.assignedTags) ? item.assignedTags.length : 0;
    }
  }

  // Fallback for legacy single-product self orders without items[]
  if (items.length === 0 && order?.purchaseType === "self") {
    selfRequired = Number(order?.quantity || 1);
    const legacyAssigned = Array.isArray(order?.assignedTags)
      ? order.assignedTags.length
      : order?.assignedTag
        ? 1
        : 0;
    selfAssigned = legacyAssigned;
  }

  const giftSummary = {
    total: gifts.length,
    pending: 0,
    approved: 0,
    rejected: 0,
    cancelled: 0,
    assigned: 0,
  };

  for (const g of gifts) {
    if (g.status === "pending") giftSummary.pending += 1;
    else if (g.status === "approved") giftSummary.approved += 1;
    else if (g.status === "rejected") giftSummary.rejected += 1;
    else if (g.status === "cancelled") giftSummary.cancelled += 1;

    if (
      g.status === "approved" &&
      g.assignmentStatus === "assigned" &&
      g.assignedTag != null
    ) {
      giftSummary.assigned += 1;
    }
  }

  const giftActive = giftSummary.total - giftSummary.cancelled;

  // Derive Order.giftMessageStatus
  let giftMessageStatus = "none";
  if (giftSummary.total > 0) {
    if (giftActive === 0) {
      giftMessageStatus = "rejected";
    } else if (
      giftSummary.rejected > 0 &&
      (giftSummary.approved > 0 || giftSummary.pending > 0)
    ) {
      giftMessageStatus = "partially_rejected";
    } else if (giftSummary.rejected === giftActive) {
      giftMessageStatus = "rejected";
    } else if (giftSummary.approved === giftActive) {
      giftMessageStatus = "approved";
    } else if (giftSummary.approved > 0 && giftSummary.pending > 0) {
      giftMessageStatus = "partially_approved";
    } else {
      giftMessageStatus = "pending";
    }
  }

  const totalRequiredUnits = selfRequired + giftActive;
  const totalAssignedUnits = Math.min(selfAssigned, selfRequired) + giftSummary.assigned;

  const allSelfAssigned = selfAssigned >= selfRequired;
  const allGiftsResolvedAndAssigned =
    giftSummary.pending === 0 &&
    giftSummary.rejected === 0 &&
    giftSummary.assigned === giftActive;

  let tagAssignmentStatus = "pending_assignment";
  if (totalRequiredUnits === 0) {
    tagAssignmentStatus = "none";
  } else if (allSelfAssigned && allGiftsResolvedAndAssigned) {
    tagAssignmentStatus = "complete";
  } else if (totalAssignedUnits > 0) {
    tagAssignmentStatus = "partial";
  }

  let fulfillmentStatus = order?.fulfillmentStatus || "pending";
  if (!TERMINAL_FULFILLMENT_STATUSES.has(fulfillmentStatus)) {
    if (tagAssignmentStatus === "complete") {
      fulfillmentStatus = "assigned";
    } else if (tagAssignmentStatus === "partial") {
      fulfillmentStatus = "partially_assigned";
    } else {
      fulfillmentStatus = "pending";
    }
  }

  return {
    giftSummary,
    giftMessageStatus,
    tagAssignmentStatus,
    fulfillmentStatus,
    selfRequired,
    selfAssigned,
    giftActive,
    readyForFulfillment:
      allSelfAssigned && allGiftsResolvedAndAssigned && totalRequiredUnits > 0,
  };
}

class GiftWorkflowService {
  /**
   * Creates a standalone manual gift message without creating a fake Order.
   * Enters the authoritative PendingQuote ("pending") approval workflow.
   */
  async createManualGift({
    text,
    giftSenderName,
    senderEmail = null,
    recipientName,
    recipientEmail = null,
    userId = null,
    category = "gift",
    adminNote = null,
    actorId = null,
  } = {}) {
    const trimmedText = typeof text === "string" ? text.trim() : "";
    const trimmedSender = typeof giftSenderName === "string" ? giftSenderName.trim() : "";
    const trimmedRecipient = typeof recipientName === "string" ? recipientName.trim() : "";

    if (!trimmedText || trimmedText.length > 500) {
      throw new ApiError(400, "Gift message must be between 1 and 500 characters");
    }
    if (!trimmedSender || trimmedSender.length > 100) {
      throw new ApiError(400, "Sender name is required (max 100 characters)");
    }
    if (!trimmedRecipient || trimmedRecipient.length > 100) {
      throw new ApiError(400, "Recipient name is required (max 100 characters)");
    }

    const now = new Date();
    const pendingQuote = await PendingQuote.create({
      type: "gift",
      source: "manual",
      order: null,
      user: userId || null,
      createdBy: actorId || null,
      text: trimmedText,
      category: (category && String(category).trim()) || "gift",
      author: trimmedSender,
      giftSenderName: trimmedSender,
      senderEmail: senderEmail ? String(senderEmail).trim().toLowerCase() : null,
      recipientName: trimmedRecipient,
      recipientEmail: recipientEmail ? String(recipientEmail).trim().toLowerCase() : null,
      messageGroupHash: computeMessageGroupHash("manual", trimmedText),
      status: "pending",
      assignmentStatus: "unassigned",
      adminNote: adminNote ? String(adminNote).trim() : null,
      submittedAt: now,
      auditHistory: [
        {
          action: "created",
          actorId: actorId || null,
          timestamp: now,
          newText: trimmedText,
          note: adminNote ? String(adminNote).trim() : "Manual gift created by admin",
        },
      ],
    });

    return { pendingQuote };
  }

  /**
   * Recomputes and persists Order.giftSummary, giftMessageStatus,
   * tagAssignmentStatus, and fulfillmentStatus from live DB records.
   */
  async recalculateOrderGiftAndFulfillmentState(orderId, session = null) {
    const orderQuery = Order.findById(orderId);
    if (session) orderQuery.session(session);
    const order = await orderQuery;
    if (!order) return null;

    const giftsQuery = PendingQuote.find({ order: order._id, type: "gift" }).lean();
    if (session) giftsQuery.session(session);
    const gifts = await giftsQuery;

    const derived = computeOrderGiftAndFulfillmentState(order, gifts);

    order.giftSummary = derived.giftSummary;
    order.giftMessageStatus = derived.giftMessageStatus;
    order.tagAssignmentStatus = derived.tagAssignmentStatus;
    order.fulfillmentStatus = derived.fulfillmentStatus;
    await order.save(session ? { session } : {});

    return { order, derived };
  }

  /**
   * Authoritative single-gift approval.
   * - Enforces type === "gift" and order.paymentStatus === "paid".
   * - Idempotent if already approved.
   * - Creates/updates a dedicated 1:1 Quote for this PendingQuote unit.
   * - Never auto-approves sibling gifts.
   */
  async approveGift(giftId, { adminNote = null, actorId = null, session = null } = {}) {
    const pqQuery = PendingQuote.findById(giftId);
    if (session) pqQuery.session(session);
    const pendingQuote = await pqQuery;

    if (!pendingQuote) {
      throw new ApiError(404, "Gift record not found");
    }
    if (pendingQuote.type !== "gift") {
      throw new ApiError(400, "Record is not a gift quote");
    }
    if (pendingQuote.status === "approved") {
      const existingQuote = pendingQuote.quote
        ? await Quote.findById(pendingQuote.quote).session(session || null)
        : null;
      return { alreadyApproved: true, pendingQuote, quote: existingQuote };
    }
    if (pendingQuote.status !== "pending") {
      throw new ApiError(
        409,
        `Cannot approve gift in '${pendingQuote.status}' status. Revise rejected gifts before approving.`
      );
    }
    const isManualGift = pendingQuote.source === "manual" && !pendingQuote.order;
    let order = null;

    if (!isManualGift) {
      if (!pendingQuote.order) {
        throw new ApiError(400, "Gift quote is missing an associated order");
      }

      const orderQuery = Order.findById(pendingQuote.order);
      if (session) orderQuery.session(session);
      order = await orderQuery;
      if (!order) {
        throw new ApiError(404, "Associated order not found");
      }
      if (order.paymentStatus !== "paid") {
        throw new ApiError(
          400,
          "UNPAID_GIFT_ORDER: Gift orders cannot be approved before payment is confirmed"
        );
      }
    }

    const senderName =
      pendingQuote.giftSenderName ||
      order?.giftSenderName ||
      pendingQuote.author ||
      null;
    const now = new Date();

    // Create or update dedicated 1:1 Quote for this gift unit
    let quote = null;
    if (pendingQuote.quote) {
      quote = await Quote.findById(pendingQuote.quote).session(session || null);
    }
    if (!quote) {
      quote = await Quote.findOne({ pendingQuote: pendingQuote._id }).session(session || null);
    }

    if (!quote) {
      const [created] = await Quote.create(
        [
          {
            text: pendingQuote.text,
            category: "gift",
            author: senderName,
            order: order?._id || null,
            pendingQuote: pendingQuote._id,
            tagIndex: pendingQuote.tagIndex ?? null,
            isGift: true,
            isPersonalGift: true,
            giftSenderName: senderName,
            user: pendingQuote.user || order?.user || null,
            giftDedication: {
              text: pendingQuote.text,
              senderName,
              recipientName: pendingQuote.recipientName || null,
              orderId: order?._id || null,
            },
            allowReuse: false,
            isActive: true,
          },
        ],
        session ? { session } : {}
      );
      quote = created;
    } else {
      quote.text = pendingQuote.text;
      quote.author = senderName;
      quote.giftSenderName = senderName;
      quote.tagIndex = pendingQuote.tagIndex ?? quote.tagIndex;
      quote.pendingQuote = pendingQuote._id;
      quote.giftDedication = {
        text: pendingQuote.text,
        senderName,
        recipientName: pendingQuote.recipientName || null,
        orderId: order?._id || null,
      };
      await quote.save(session ? { session } : {});
    }

    pendingQuote.status = "approved";
    pendingQuote.approvedAt = now;
    pendingQuote.adminNote = adminNote || pendingQuote.adminNote;
    pendingQuote.reviewedBy = actorId || pendingQuote.reviewedBy;
    pendingQuote.quote = quote._id;
    pendingQuote.auditHistory.push({
      action: "approved",
      actorId: actorId || null,
      timestamp: now,
      newText: pendingQuote.text,
      note: adminNote || null,
    });
    await pendingQuote.save(session ? { session } : {});

    // Keep legacy Order.quote and Order.giftMessages[] entry in sync for order-linked gifts
    if (order) {
      if (!order.quote) {
        order.quote = quote._id;
      }
      order.giftMessageReviewedAt = now;
      if (adminNote) order.giftMessageAdminNote = adminNote;
      if (Array.isArray(order.giftMessages) && pendingQuote.tagIndex != null) {
        const entry = order.giftMessages.find((m) => m.tagIndex === pendingQuote.tagIndex);
        if (entry) entry.quote = quote._id;
      }
      await order.save(session ? { session } : {});
    }

    // If a tag was already linked (legacy pre-assigned record), keep QuoteAssignment synced
    if (pendingQuote.assignedTag) {
      await QuoteAssignment.findOneAndUpdate(
        { tag: pendingQuote.assignedTag, quote: quote._id, assignmentType: "tag" },
        { $set: { priority: 100, isActive: true } },
        { upsert: true, returnDocument: "after", ...(session ? { session } : {}) }
      );
    }

    const recalc = order
      ? await this.recalculateOrderGiftAndFulfillmentState(order._id, session)
      : null;
    return {
      alreadyApproved: false,
      pendingQuote,
      quote,
      orderDerived: recalc?.derived || null,
    };
  }

  /**
   * Authoritative single-gift rejection.
   * - Preserves rejection reason in auditHistory.
   * - Blocks fulfillment readiness until revised+approved or explicitly cancelled.
   */
  async rejectGift(
    giftId,
    { adminNote = null, rejectionReason = null, actorId = null, session = null } = {}
  ) {
    const pqQuery = PendingQuote.findById(giftId);
    if (session) pqQuery.session(session);
    const pendingQuote = await pqQuery;

    if (!pendingQuote) {
      throw new ApiError(404, "Gift record not found");
    }
    if (pendingQuote.type !== "gift") {
      throw new ApiError(400, "Record is not a gift quote");
    }
    if (pendingQuote.status === "rejected") {
      return { alreadyRejected: true, pendingQuote };
    }
    if (pendingQuote.status !== "pending") {
      throw new ApiError(409, `Cannot reject gift in '${pendingQuote.status}' status`);
    }
    const isManualGift = pendingQuote.source === "manual" && !pendingQuote.order;
    let order = null;

    if (!isManualGift) {
      if (!pendingQuote.order) {
        throw new ApiError(400, "Gift quote is missing an associated order");
      }

      const orderQuery = Order.findById(pendingQuote.order);
      if (session) orderQuery.session(session);
      order = await orderQuery;
      if (!order) {
        throw new ApiError(404, "Associated order not found");
      }
      if (order.paymentStatus !== "paid") {
        throw new ApiError(400, "UNPAID_GIFT_ORDER: Cannot reject unpaid gift order");
      }
    }

    const now = new Date();
    const reason = rejectionReason || adminNote || null;

    pendingQuote.status = "rejected";
    pendingQuote.rejectedAt = now;
    pendingQuote.rejectionReason = reason;
    pendingQuote.adminNote = adminNote || pendingQuote.adminNote;
    pendingQuote.reviewedBy = actorId || pendingQuote.reviewedBy;
    pendingQuote.auditHistory.push({
      action: "rejected",
      actorId: actorId || null,
      timestamp: now,
      previousText: pendingQuote.text,
      note: reason,
    });
    await pendingQuote.save(session ? { session } : {});

    if (order) {
      order.giftMessageReviewedAt = now;
      if (reason) order.giftMessageAdminNote = reason;
      await order.save(session ? { session } : {});
    }

    const recalc = order
      ? await this.recalculateOrderGiftAndFulfillmentState(order._id, session)
      : null;

    // Preserve existing outbox notification for rejected quotes when buyer is registered
    if (pendingQuote.user) {
      await enqueueOutboxEvent(
        {
          eventKey: `quote_rejected:${pendingQuote._id}`,
          eventType: "quote_rejected",
          payload: {
            userId: pendingQuote.user.toString(),
            pendingQuoteId: pendingQuote._id.toString(),
            orderId: order ? order._id.toString() : null,
            adminNote: reason,
          },
        },
        { session }
      );
    }

    return {
      alreadyRejected: false,
      pendingQuote,
      orderDerived: recalc?.derived || null,
    };
  }

  /**
   * Admin edits a rejected Gift message, preserving prior rejection history
   * and returning the Gift to "pending" for a fresh approval.
   */
  async reviseRejectedGift(
    giftId,
    { text, recipientName, giftSenderName, note = null, actorId = null } = {}
  ) {
    const trimmedText = typeof text === "string" ? text.trim() : "";
    if (!trimmedText || trimmedText.length > 500) {
      throw new ApiError(400, "Revised gift message must be between 1 and 500 characters");
    }

    const pendingQuote = await PendingQuote.findById(giftId);
    if (!pendingQuote || pendingQuote.type !== "gift") {
      throw new ApiError(404, "Gift record not found");
    }
    if (pendingQuote.status !== "rejected") {
      throw new ApiError(
        409,
        `Only rejected gifts can be revised (current status: '${pendingQuote.status}')`
      );
    }
    if (pendingQuote.assignedTag) {
      throw new ApiError(409, "Cannot revise a gift that is already assigned to a tag");
    }

    const now = new Date();
    const previousText = pendingQuote.text;

    pendingQuote.text = trimmedText;
    if (recipientName !== undefined) {
      pendingQuote.recipientName = recipientName ? String(recipientName).trim() : null;
    }
    if (giftSenderName !== undefined) {
      pendingQuote.giftSenderName = giftSenderName ? String(giftSenderName).trim() : null;
    }
    pendingQuote.messageGroupHash = computeMessageGroupHash(pendingQuote.order, trimmedText);
    pendingQuote.status = "pending";
    pendingQuote.rejectedAt = null;
    pendingQuote.rejectionReason = null;
    pendingQuote.auditHistory.push({
      action: "revised",
      actorId: actorId || null,
      timestamp: now,
      previousText,
      newText: trimmedText,
      note: note || null,
    });
    await pendingQuote.save();

    const recalc = pendingQuote.order
      ? await this.recalculateOrderGiftAndFulfillmentState(pendingQuote.order)
      : null;
    return { pendingQuote, orderDerived: recalc?.derived || null };
  }

  /**
   * Explicitly records cancellation/resolution for an unresolved rejected Gift.
   * Refund status is tracked separately and NEVER auto-marked "refunded" without
   * an explicit verified refundReference.
   */
  async cancelRejectedGift(
    giftId,
    {
      cancellationReason = null,
      refundStatus = "pending_manual",
      refundReference = null,
      actorId = null,
    } = {}
  ) {
    const pendingQuote = await PendingQuote.findById(giftId);
    if (!pendingQuote || pendingQuote.type !== "gift") {
      throw new ApiError(404, "Gift record not found");
    }
    if (pendingQuote.status !== "rejected") {
      throw new ApiError(
        409,
        `Only rejected gifts can be cancelled via this action (current status: '${pendingQuote.status}')`
      );
    }
    if (pendingQuote.assignedTag) {
      throw new ApiError(409, "Cannot cancel a gift that is already assigned to a tag");
    }

    const resolvedRefundStatus =
      refundStatus === "refunded" && refundReference ? "refunded" : "pending_manual";
    const now = new Date();

    pendingQuote.status = "cancelled";
    pendingQuote.cancelledAt = now;
    pendingQuote.cancelledBy = actorId || null;
    pendingQuote.cancellationReason = cancellationReason || null;
    pendingQuote.refundStatus = resolvedRefundStatus;
    pendingQuote.refundReference = refundReference || null;
    pendingQuote.auditHistory.push({
      action: "cancelled",
      actorId: actorId || null,
      timestamp: now,
      previousText: pendingQuote.text,
      note: cancellationReason || `refundStatus=${resolvedRefundStatus}`,
    });
    await pendingQuote.save();

    const recalc = pendingQuote.order
      ? await this.recalculateOrderGiftAndFulfillmentState(pendingQuote.order)
      : null;
    return { pendingQuote, orderDerived: recalc?.derived || null };
  }

  /**
   * Controlled bulk approval of reviewed pending gifts.
   * Processes each gift independently so one invalid item never corrupts others.
   */
  async bulkApproveGifts({ giftIds = [], adminNote = null, actorId = null } = {}) {
    if (!Array.isArray(giftIds) || giftIds.length === 0) {
      throw new ApiError(400, "giftIds must be a non-empty array");
    }
    if (giftIds.length > 50) {
      throw new ApiError(400, "Maximum 50 gifts can be approved in a single batch");
    }

    const uniqueIds = [...new Set(giftIds.map((id) => String(id)))];
    const succeeded = [];
    const skipped = [];
    const failed = [];
    const affectedOrderIds = new Set();

    for (const giftId of uniqueIds) {
      try {
        const result = await this.approveGift(giftId, { adminNote, actorId });
        if (result.alreadyApproved) {
          skipped.push({ giftId, reason: "ALREADY_APPROVED" });
        } else {
          succeeded.push({
            giftId,
            orderId: result.pendingQuote.order ? String(result.pendingQuote.order) : null,
            quoteId: result.quote ? String(result.quote._id) : null,
          });
          if (result.pendingQuote.order) {
            affectedOrderIds.add(String(result.pendingQuote.order));
          }
        }
      } catch (err) {
        failed.push({
          giftId,
          code: err.statusCode || 400,
          message: err.message || "Approval failed",
        });
      }
    }

    const affectedOrders = [];
    for (const orderId of affectedOrderIds) {
      const order = await Order.findById(orderId)
        .select("orderNumber giftMessageStatus tagAssignmentStatus fulfillmentStatus giftSummary")
        .lean();
      if (order) affectedOrders.push(order);
    }

    return { succeeded, skipped, failed, affectedOrders };
  }

  /**
   * Controlled bulk QR Tag assignment (supports 1 or N assignments + dryRun preview).
   * - Validates no duplicate giftIds or duplicate tags in payload.
   * - Enforces paid order, approved gift, unassigned gift, active/unassigned tag.
   * - Atomic per-item assignment to prevent race conditions and overwrites.
   */
  async assignTagsBulk({ assignments = [], dryRun = false, actorId = null } = {}) {
    if (!Array.isArray(assignments) || assignments.length === 0) {
      throw new ApiError(400, "assignments must be a non-empty array");
    }
    if (assignments.length > 50) {
      throw new ApiError(400, "Maximum 50 tag assignments per batch");
    }

    // Pre-flight duplicate detection
    const seenGiftIds = new Set();
    const seenTagKeys = new Set();
    for (const entry of assignments) {
      const gKey = String(entry.giftId || "").trim();
      const tKey = String(entry.tagId || entry.tagCode || "").trim().toUpperCase();
      if (!gKey || !tKey) {
        throw new ApiError(400, "Each assignment must include giftId and tagId or tagCode");
      }
      if (seenGiftIds.has(gKey)) {
        throw new ApiError(400, `DUPLICATE_SELECTION: Duplicate giftId '${gKey}' in batch`);
      }
      if (seenTagKeys.has(tKey)) {
        throw new ApiError(400, `DUPLICATE_SELECTION: Duplicate tag '${tKey}' in batch`);
      }
      seenGiftIds.add(gKey);
      seenTagKeys.add(tKey);
    }

    if (dryRun) {
      const preview = [];
      for (const entry of assignments) {
        const gift = await PendingQuote.findById(entry.giftId)
          .populate("order", "orderNumber paymentStatus")
          .lean();
        const tag = entry.tagId
          ? await Tag.findById(entry.tagId).lean()
          : await Tag.findOne({ tagCode: String(entry.tagCode).trim() }).lean();

        let conflictReason = null;
        const isManualGift = gift?.source === "manual" && !gift?.order;
        if (!gift || gift.type !== "gift") conflictReason = "GIFT_NOT_FOUND";
        else if (!isManualGift && gift.order?.paymentStatus !== "paid") conflictReason = "ORDER_NOT_PAID";
        else if (gift.status !== "approved") conflictReason = `GIFT_STATUS_${String(gift.status).toUpperCase()}`;
        else if (gift.assignedTag) conflictReason = "GIFT_ALREADY_ASSIGNED";
        else if (!tag) conflictReason = "TAG_NOT_FOUND";
        else if (!tag.isActive) conflictReason = "TAG_INACTIVE";
        else if (tag.owner || tag.assignedOrderId || tag.assignedGiftId) {
          conflictReason = "TAG_UNAVAILABLE";
        }

        preview.push({
          giftId: entry.giftId,
          orderNumber: gift?.order?.orderNumber || null,
          recipientName: gift?.recipientName || null,
          messagePreview: gift?.text ? gift.text.slice(0, 80) : null,
          tagId: tag ? String(tag._id) : entry.tagId || null,
          tagCode: tag?.tagCode || entry.tagCode || null,
          eligible: conflictReason === null,
          conflictReason,
        });
      }
      return { dryRun: true, preview };
    }

    const succeeded = [];
    const failed = [];
    const affectedOrderIds = new Set();

    for (const entry of assignments) {
      const session = await mongoose.startSession();
      try {
        let resultItem = null;
        await session.withTransaction(async () => {
          const gift = await PendingQuote.findById(entry.giftId).session(session);
          if (!gift || gift.type !== "gift") {
            throw new ApiError(404, "GIFT_NOT_FOUND: Gift record not found");
          }
          if (gift.status !== "approved") {
            throw new ApiError(
              409,
              `GIFT_NOT_APPROVED: Gift must be approved before tag assignment (current: ${gift.status})`
            );
          }
          if (gift.assignedTag) {
            throw new ApiError(409, "GIFT_ALREADY_ASSIGNED: Gift already has an assigned tag");
          }

          const isManualGift = gift.source === "manual" && !gift.order;
          let order = null;
          if (!isManualGift) {
            order = await Order.findById(gift.order).session(session);
            if (!order) {
              throw new ApiError(404, "Associated order not found");
            }
            if (order.paymentStatus !== "paid") {
              throw new ApiError(400, "UNPAID_GIFT_ORDER: Order payment is not confirmed");
            }
          }

          // Resolve target tag and atomically claim it for this gift
          const tagFilter = entry.tagId
            ? { _id: entry.tagId }
            : { tagCode: String(entry.tagCode).trim() };

          const now = new Date();
          const claimedTag = await Tag.findOneAndUpdate(
            {
              ...tagFilter,
              isActive: true,
              owner: null,
              assignedOrderId: null,
              assignedGiftId: null,
            },
            {
              $set: {
                assignedOrderId: order ? order._id : null,
                assignedGiftId: gift._id,
                personalMessage: gift.text,
                giftOpenedAt: null,
              },
            },
            { returnDocument: "after", session }
          );

          if (!claimedTag) {
            throw new ApiError(
              409,
              "TAG_UNAVAILABLE: Tag does not exist, is inactive, or is already assigned"
            );
          }

          // Atomically bind gift -> tag
          const updatedGift = await PendingQuote.findOneAndUpdate(
            {
              _id: gift._id,
              type: "gift",
              status: "approved",
              assignedTag: null,
            },
            {
              $set: {
                assignedTag: claimedTag._id,
                assignmentStatus: "assigned",
                assignedAt: now,
                assignedBy: actorId || null,
              },
              $push: {
                auditHistory: {
                  action: "tag_assigned",
                  actorId: actorId || null,
                  timestamp: now,
                  note: `Assigned to tag ${claimedTag.tagCode}`,
                },
              },
            },
            { returnDocument: "after", session }
          );

          if (!updatedGift) {
            throw new ApiError(409, "GIFT_ALREADY_ASSIGNED: Concurrent assignment conflict");
          }

          // Sync 1:1 Quote + QuoteAssignment projection
          let quote = gift.quote
            ? await Quote.findById(gift.quote).session(session)
            : await Quote.findOne({ pendingQuote: gift._id }).session(session);

          if (quote) {
            quote.tag = claimedTag._id;
            await quote.save({ session });

            await QuoteAssignment.findOneAndUpdate(
              { tag: claimedTag._id, quote: quote._id, assignmentType: "tag" },
              { $set: { priority: 100, isActive: true } },
              { upsert: true, returnDocument: "after", session }
            );
          }

          // Sync Order.assignedTags and Order.items[orderItemIndex].assignedTags (order-linked gifts only)
          if (order) {
            if (!order.assignedTag) {
              order.assignedTag = claimedTag._id;
            }
            const alreadyOnOrder = (order.assignedTags || []).some(
              (t) => String(t.tag || t) === String(claimedTag._id)
            );
            if (!alreadyOnOrder) {
              order.assignedTags.push({
                tag: claimedTag._id,
                assignedAt: now,
                assignedBy: "admin",
              });
            }
            if (
              gift.orderItemIndex != null &&
              Array.isArray(order.items) &&
              order.items[gift.orderItemIndex]
            ) {
              const itemTags = order.items[gift.orderItemIndex].assignedTags || [];
              if (!itemTags.some((t) => String(t) === String(claimedTag._id))) {
                itemTags.push(claimedTag._id);
                order.items[gift.orderItemIndex].assignedTags = itemTags;
              }
            }
            if (Array.isArray(order.giftMessages) && gift.tagIndex != null) {
              const msgEntry = order.giftMessages.find((m) => m.tagIndex === gift.tagIndex);
              if (msgEntry) msgEntry.assignedTag = claimedTag._id;
            }
            await order.save({ session });

            await this.recalculateOrderGiftAndFulfillmentState(order._id, session);
          }

          resultItem = {
            giftId: String(gift._id),
            tagId: String(claimedTag._id),
            tagCode: claimedTag.tagCode,
            orderId: order ? String(order._id) : null,
          };
        });

        if (resultItem) {
          succeeded.push(resultItem);
          if (resultItem.orderId) {
            affectedOrderIds.add(resultItem.orderId);
          }
        }
      } catch (err) {
        failed.push({
          giftId: String(entry.giftId),
          tagCode: entry.tagCode || null,
          tagId: entry.tagId || null,
          code: err.statusCode || 400,
          message: err.message || "Tag assignment failed",
        });
      } finally {
        await session.endSession();
      }
    }

    const affectedOrders = [];
    for (const orderId of affectedOrderIds) {
      const order = await Order.findById(orderId)
        .select("orderNumber giftMessageStatus tagAssignmentStatus fulfillmentStatus giftSummary")
        .lean();
      if (order) affectedOrders.push(order);
    }

    return { dryRun: false, succeeded, failed, affectedOrders };
  }

  /**
   * Returns gift PendingQuotes grouped by Order for the Admin Gift Management UI.
   */
  async getGroupedGifts({
    search = "",
    status = "",
    assignmentStatus = "",
    orderSource = "",
    page = 1,
    limit = 20,
  } = {}) {
    const filter = { type: "gift" };
    if (status && status !== "all") filter.status = status;
    if (assignmentStatus && assignmentStatus !== "all") {
      filter.assignmentStatus = assignmentStatus;
    }

    const gifts = await PendingQuote.find(filter)
      .populate({
        path: "order",
        select:
          "orderNumber orderSource paymentStatus fulfillmentStatus tagAssignmentStatus giftMessageStatus giftSummary giftSenderName shippingAddress createdAt",
      })
      .populate("assignedTag", "tagCode isActive owner giftClaimedAt")
      .populate("user", "name email")
      .populate("createdBy", "name email")
      .sort({ createdAt: -1 })
      .lean();

    const searchLower = String(search || "").trim().toLowerCase();
    const filtered = gifts.filter((g) => {
      const isManual = g.source === "manual" && !g.order;
      if (!isManual && !g.order) return false;
      if (!isManual && g.order?.paymentStatus !== "paid") return false;

      if (orderSource && orderSource !== "all") {
        if (orderSource === "manual") {
          if (!isManual && g.order?.orderSource !== "manual") return false;
        } else if (isManual || g.order?.orderSource !== orderSource) {
          return false;
        }
      }
      if (!searchLower) return true;
      return (
        String(g.text || "").toLowerCase().includes(searchLower) ||
        String(g.giftSenderName || g.author || "").toLowerCase().includes(searchLower) ||
        String(g.senderEmail || "").toLowerCase().includes(searchLower) ||
        String(g.recipientName || "").toLowerCase().includes(searchLower) ||
        String(g.recipientEmail || "").toLowerCase().includes(searchLower) ||
        String(g.order?.orderNumber || "").toLowerCase().includes(searchLower) ||
        String(g.order?.shippingAddress?.fullName || "").toLowerCase().includes(searchLower) ||
        String(g.assignedTag?.tagCode || "").toLowerCase().includes(searchLower)
      );
    });

    const groupsMap = new Map();
    for (const g of filtered) {
      const isManual = g.source === "manual" && !g.order;
      const groupKey = isManual ? `manual:${String(g._id)}` : String(g.order._id);
      if (!groupsMap.has(groupKey)) {
        groupsMap.set(groupKey, {
          isManual,
          order: isManual ? null : g.order,
          gifts: [],
        });
      }
      groupsMap.get(groupKey).gifts.push(g);
    }

    const allGroups = Array.from(groupsMap.values());
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const start = (safePage - 1) * safeLimit;
    const paginated = allGroups.slice(start, start + safeLimit);

    return {
      groups: paginated,
      pagination: {
        page: safePage,
        limit: safeLimit,
        totalOrders: allGroups.length,
        totalGifts: filtered.length,
        totalPages: Math.ceil(allGroups.length / safeLimit) || 1,
      },
    };
  }
}

export default new GiftWorkflowService();
