import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import pendingQuoteRepository from "./pendingQuote.repository.js";
import giftWorkflowService from "../gift/giftWorkflow.service.js";
import quoteRepository from "../quote/quote.repository.js";
import orderRepository from "../order/order.repository.js";
import subscriptionRepository from "../subscription/subscription.repository.js";
import Quote from "../quote/quote.model.js";
import QuoteAssignment from "../quoteAssignment/quoteAssignment.model.js";
import Tag from "../tag/tag.model.js";
import User from "../../models/user.model.js";
import ReceivedQuote from "../received-quote/receivedQuote.model.js";
import { getDayKey } from "../../utils/dateUtils.js";
import { getOrderTagIds } from "../order/order.service.js";
import { enqueueOutboxEvent, triggerOutboxWakeup } from "../outbox/outbox.service.js";
import { OUTBOX_EVENT_TYPES } from "../../jobs/outboxWorker.job.js";

// ---------------------------------------------------------------------------
// Quote submission limits
// The limit is based on SUCCESSFUL community quote submissions.
//   FREE       → 1 submission every 7 days
//   SUBSCRIBER → 1 submission every 24 hours
// Only successfully created submissions start the cooldown. Validation
// failures, cancelled forms, and failed API requests never consume it.
// ---------------------------------------------------------------------------
const SUBMISSION_COOLDOWN = {
  free: 7 * 24 * 60 * 60 * 1000, // 7 days
  subscriber: 24 * 60 * 60 * 1000, // 1 day
};

// Resolve the user's plan: subscriber when they hold an active/trialing
// subscriber subscription (same source of truth as the quote receive engine).
const resolvePlan = async (userId) => {
  const activeSubscriptions =
    await subscriptionRepository.findActiveSubscriptionsByUser(userId);
  return activeSubscriptions.length > 0 ? "subscriber" : "free";
};

/**
 * Compute the user's current submission eligibility.
 * Returns:
 *   { canSubmit, plan, cooldownEndsAt, lastSubmittedAt, remainingMs }
 * The backend is the sole source of truth — the frontend only displays
 * what this returns.
 */
const getSubmissionStatus = async (userId) => {
  const plan = await resolvePlan(userId);
  const cooldownMs = SUBMISSION_COOLDOWN[plan] || SUBMISSION_COOLDOWN.free;
  const latest = await pendingQuoteRepository.getLatestCommunitySubmission(userId);

  if (!latest?.submittedAt) {
    return {
      canSubmit: true,
      plan,
      cooldownDays: plan === "subscriber" ? 1 : 7,
      cooldownEndsAt: null,
      lastSubmittedAt: null,
      remainingMs: 0,
    };
  }

  const submittedAt = new Date(latest.submittedAt).getTime();
  const cooldownEndsAt = submittedAt + cooldownMs;
  const now = Date.now();
  const remainingMs = Math.max(cooldownEndsAt - now, 0);
  const canSubmit = remainingMs <= 0;

  return {
    canSubmit,
    plan,
    cooldownDays: plan === "subscriber" ? 1 : 7,
    cooldownEndsAt: canSubmit ? null : new Date(cooldownEndsAt).toISOString(),
    lastSubmittedAt: new Date(submittedAt).toISOString(),
    remainingMs,
  };
};

// Throw the machine-readable cooldown error used by the submit endpoint.
const assertCanSubmit = async (userId) => {
  const status = await getSubmissionStatus(userId);
  if (!status.canSubmit) {
    const err = new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      `You can submit another quote in ${Math.ceil(status.remainingMs / 3600000)} hour(s).`,
      "SUBMISSION_COOLDOWN_ACTIVE"
    );
    // Surfaced by the global error handler as `nextAllowedAt` — the exact
    // timestamp the frontend countdown counts down to.
    err.nextAllowedAt = status.cooldownEndsAt;
    err.remainingDays = status.cooldownDays;
    throw err;
  }
  return status;
};

// The main Quote collection only accepts the 5 core categories.
// Submissions may use the full premium list — map any extended category
// to the closest core category at approval time so publishing never fails.
// Core categories pass through unchanged (existing behavior preserved).
const CORE_QUOTE_CATEGORIES = ["love", "strength", "healing", "faith", "gratitude"];
const CATEGORY_FALLBACK_MAP = {
  inspire: "faith",
  hope: "faith",
  wisdom: "faith",
  mindfulness: "faith",
  peace: "faith",
  purpose: "strength",
  discipline: "strength",
  courage: "strength",
  success: "strength",
  motivation: "strength",
  leadership: "strength",
  "self-growth": "strength",
  positivity: "strength",
  dreams: "strength",
  life: "gratitude",
  happiness: "gratitude",
  kindness: "love",
  family: "love",
  friendship: "love",
  healing: "healing",
  other: "faith",
};

const resolveApprovedCategory = (category) => {
  const normalized = (category || "other").toLowerCase();
  if (CORE_QUOTE_CATEGORIES.includes(normalized)) return normalized;
  return CATEGORY_FALLBACK_MAP[normalized] || "faith";
};

const submitQuote = async (userId, payload) => {
  // Backend enforcement — a user cannot bypass the limit via API calls,
  // multiple tabs, or payload manipulation.
  const status = await assertCanSubmit(userId);

  // Atomicity guard: derive the cooldown window key for the user's plan so
  // the unique index rejects concurrent duplicate submissions at the DB
  // level (read-then-write race protection).
  const cooldownMs = SUBMISSION_COOLDOWN[status.plan] || SUBMISSION_COOLDOWN.free;
  const windowIndex = Math.floor(Date.now() / cooldownMs);
  const cooldownWindowKey = `${userId}:community:${status.plan}:${windowIndex}`;

  let created;
  try {
    created = await pendingQuoteRepository.createPendingQuote({
      user: userId,
      text: payload.text,
      category: payload.category || "other",
      type: payload.type || "community",
      author: payload.author || null,
      order: payload.orderId || null,
      submittedAt: new Date(),
      cooldownWindowKey,
    });
  } catch (err) {
    // Duplicate key on the cooldown window → a concurrent request already
    // created a submission for this window. Treat it exactly like a cooldown
    // rejection; never create a second record.
    if (err?.code === 11000) {
      const e = new AppError(
        httpStatus.TOO_MANY_REQUESTS,
        `You can submit another quote in ${Math.ceil(cooldownMs / 3600000)} hour(s).`,
        "SUBMISSION_COOLDOWN_ACTIVE"
      );
      e.nextAllowedAt = new Date(
        (windowIndex + 1) * cooldownMs
      ).toISOString();
      e.remainingDays = status.cooldownDays;
      throw e;
    }
    throw err;
  }

  // Return the created submission plus the refreshed cooldown state so the
  // frontend can immediately display the countdown.
  return {
    submission: created,
    cooldown: {
      canSubmit: false,
      plan: status.plan,
      cooldownEndsAt: new Date(
        new Date(created.submittedAt).getTime() + cooldownMs
      ).toISOString(),
      lastSubmittedAt: new Date(created.submittedAt).toISOString(),
    },
  };
};

const getPendingQuotes = async (page, limit, search, status, type = "", orderSource = "") => {
  return pendingQuoteRepository.getPendingQuotes(page, limit, search, status, type, orderSource);
};

const getPendingQuoteById = async (id) => {
  const quote = await pendingQuoteRepository.getPendingQuoteById(id);
  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Pending quote not found");
  }
  return quote;
};

const approveQuote = async (id, adminNote = null) => {
  const pendingQuote = await pendingQuoteRepository.getPendingQuoteById(id);

  if (!pendingQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Pending quote not found");
  }

  if (pendingQuote.status !== "pending") {
    throw new AppError(httpStatus.BAD_REQUEST, `Quote already ${pendingQuote.status}`);
  }

  // Handle gift message quote approval via authoritative giftWorkflowService
  if (pendingQuote.type === "gift") {
    const result = await giftWorkflowService.approveGift(id, { adminNote });
    return {
      pendingQuote: result.pendingQuote,
      quote: result.quote,
    };
  }

  // Handle legacy gift order quote approval (non-gift type with order ref)
  if (pendingQuote.order) {
    if (!pendingQuote.order) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Gift message must be linked to a paid gift order before approval",
        "UNPAID_GIFT_ORDER"
      );
    }
    const order = await orderRepository.findById(pendingQuote.order);
    if (!order) {
      throw new AppError(httpStatus.NOT_FOUND, "Associated gift order not found");
    }
    if (order.paymentStatus !== "paid") {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Cannot approve gift message for an unpaid, pending, or failed-payment order",
        "UNPAID_GIFT_ORDER"
      );
    }
    const orderId = order._id;

    // Resolve sender name
    let senderName = pendingQuote.author || order?.giftSenderName || null;
    if (!senderName && order?.user) {
      try {
        const userDoc = await User.findById(order.user).select("name");
        senderName = userDoc?.name || null;
      } catch {}
    }
    if (!senderName) {
      senderName =
        order?.shippingAddress?.fullName ||
        order?.guestCustomer?.fullName ||
        "A loved one";
    }

    // Build structured dedication metadata
    const giftDedication = {
      text: pendingQuote.text,
      senderName,
      recipientName: order?.shippingAddress?.fullName || null,
      orderId: orderId || null,
    };

    // 1. Resolve tags for this order
    const allTags = orderId ? await getOrderTagIds(orderId, order) : [];
    const primaryTagId = allTags.length > 0 ? allTags[0] : null;

    // 2. Create or Update dedicated Quote record with isGift: true & isPersonalGift: true
    // Scope by tagIndex when giftOption === "different" so multi-tag gifts never overwrite each other
    const giftQuoteLookup = { order: orderId, isGift: true };
    if (order?.giftOption === "different" && pendingQuote.tagIndex) {
      giftQuoteLookup.tagIndex = pendingQuote.tagIndex;
    }
    let quote = await Quote.findOne(giftQuoteLookup);
    if (!quote) {
      quote = await Quote.create({
        text: pendingQuote.text,
        category: "gift",
        author: senderName,
        giftSenderName: senderName,
        user: order?.user || pendingQuote.user || null,
        order: orderId,
        tag: primaryTagId,
        giftDedication,
        isGift: true,
        isPersonalGift: true,
        recipientUser: order?.giftClaimedBy || null,
        isActive: true,
        allowReuse: false,
      });
    } else {
      quote.text = pendingQuote.text;
      quote.author = senderName;
      quote.giftSenderName = senderName;
      if ((order?.user || pendingQuote.user) && !quote.user) {
        quote.user = order?.user || pendingQuote.user;
      }
      quote.giftDedication = giftDedication;
      quote.isGift = true;
      quote.isPersonalGift = true;
      quote.isActive = true;
      if (order?.giftOption === "different" && pendingQuote.tagIndex && allTags && allTags.length >= pendingQuote.tagIndex) {
        quote.tag = allTags[pendingQuote.tagIndex - 1];
        quote.tagIndex = pendingQuote.tagIndex;
      } else if (primaryTagId && !quote.tag) {
        quote.tag = primaryTagId;
      }
      if (order?.giftClaimedBy) {
        quote.recipientUser = order.giftClaimedBy;
      }
      await quote.save();
    }

    // 3. Mark PendingQuote as approved
    const updated = await pendingQuoteRepository.approveQuote(id, adminNote);

    // 4. Mark Order.giftMessageStatus = "approved", sync quote back-reference & sync tags
    if (orderId) {
      const orderUpdatePayload = {
        giftMessage: order.giftMessage || pendingQuote.text,
        giftMessageStatus: "approved",
        giftMessageReviewedAt: new Date(),
        giftMessageAdminNote: adminNote,
        quote: quote._id,
      };

      if (order?.giftOption === "different" && Array.isArray(order.giftMessages)) {
        orderUpdatePayload.giftMessages = order.giftMessages.map((gm) => {
          if (gm.tagIndex === pendingQuote.tagIndex || (!gm.tagIndex && gm.message === pendingQuote.text)) {
            const targetTagId = allTags && allTags.length >= (gm.tagIndex || 1) ? allTags[(gm.tagIndex || 1) - 1] : null;
            return {
              ...gm.toObject?.() || gm,
              assignedTag: targetTagId || gm.assignedTag || null,
              quote: quote._id,
            };
          }
          return gm;
        });
      }

      await orderRepository.updateOrder(orderId, orderUpdatePayload);

      if (allTags && allTags.length > 0) {
        if (order?.giftOption === "different" && pendingQuote.tagIndex && allTags[pendingQuote.tagIndex - 1]) {
          const targetTagId = allTags[pendingQuote.tagIndex - 1];
          await Tag.findByIdAndUpdate(targetTagId, {
            personalMessage: pendingQuote.text,
            assignedOrderId: orderId,
          });
          await QuoteAssignment.findOneAndUpdate(
            { quote: quote._id, tag: targetTagId, assignmentType: "tag" },
            {
              quote: quote._id,
              tag: targetTagId,
              assignmentType: "tag",
              priority: 100,
              isActive: true,
            },
            { upsert: true, new: true, setDefaultsOnInsert: true }
          );
        } else {
          for (const tagId of allTags) {
            await Tag.findByIdAndUpdate(tagId, {
              personalMessage: pendingQuote.text,
              assignedOrderId: orderId,
            });
            await QuoteAssignment.findOneAndUpdate(
              { quote: quote._id, tag: tagId, assignmentType: "tag" },
              {
                quote: quote._id,
                tag: tagId,
                assignmentType: "tag",
                priority: 100,
                isActive: true,
              },
              { upsert: true, new: true, setDefaultsOnInsert: true }
            );
          }
        }
      }

      // If gift was already claimed by a recipient, ensure ReceivedQuote is recorded
      if (order?.giftClaimedBy) {
        try {
          const existingReceived = await ReceivedQuote.findOne({
            user: order.giftClaimedBy,
            quote: quote._id,
          });
          if (!existingReceived) {
            await ReceivedQuote.create({
              user: order.giftClaimedBy,
              quote: quote._id,
              order: orderId,
              categorySlug: "gift",
              receivedAt: new Date(),
              source: "personal",
              dayKey: getDayKey(),
              isRead: true,
              metadata: {
                orderId: orderId.toString(),
                sourceType: "personal_gift",
                giftSenderName: senderName,
              },
            });
          }
        } catch (e) {}
      }
    }

    return updated;
  }

  // Regular community quote approval
  await quoteRepository.createQuote({
    text: pendingQuote.text,
    category: resolveApprovedCategory(pendingQuote.category),
    author: pendingQuote.author || null,
    user: pendingQuote.user || null,
    isActive: true,
  });

  const updated = await pendingQuoteRepository.approveQuote(id, adminNote);

  if (pendingQuote.user) {
    await enqueueOutboxEvent({
      eventKey: `quote_approved:${id}`,
      eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
      payload: {
        recipientId: String(pendingQuote.user),
        type: "quote_approved",
        title: "Quote Approved",
        message: "Your submitted quote has been approved and added to the MyInspireTag library!",
        entityType: "quote",
        entityId: String(id),
        actionUrl: "/dashboard/user/submit-quote",
        eventKey: `quote_approved:${id}`,
      },
    });
    triggerOutboxWakeup();
  }

  return updated;
};

const rejectQuote = async (id, adminNote = null) => {
  const pendingQuote = await pendingQuoteRepository.getPendingQuoteById(id);

  if (!pendingQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Pending quote not found");
  }

  if (pendingQuote.status !== "pending") {
    throw new AppError(httpStatus.BAD_REQUEST, `Quote already ${pendingQuote.status}`);
  }

  if (pendingQuote.type === "gift") {
    const result = await giftWorkflowService.rejectGift(id, {
      adminNote,
      rejectionReason: adminNote,
    });
    return result.pendingQuote;
  }

  if (pendingQuote.order) {
    if (!pendingQuote.order) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Gift message must be linked to a paid gift order",
        "UNPAID_GIFT_ORDER"
      );
    }
    const order = await orderRepository.findById(pendingQuote.order);
    if (!order || order.paymentStatus !== "paid") {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Cannot moderate gift message for an unpaid, pending, or failed-payment order",
        "UNPAID_GIFT_ORDER"
      );
    }
  }

  const updated = await pendingQuoteRepository.rejectQuote(id, adminNote);

  if (pendingQuote.order) {
    await orderRepository.updateOrder(pendingQuote.order, {
      giftMessageStatus: "rejected",
      giftMessageReviewedAt: new Date(),
      giftMessageAdminNote: adminNote,
    });
  }

  if (pendingQuote.user) {
    await enqueueOutboxEvent({
      eventKey: `quote_rejected:${id}`,
      eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
      payload: {
        recipientId: String(pendingQuote.user),
        type: "quote_rejected",
        title: "Quote Submission Update",
        message: adminNote
          ? `Your submitted quote was not approved: ${adminNote}`
          : "Your submitted quote was not approved at this time.",
        entityType: "quote",
        entityId: String(id),
        actionUrl: "/dashboard/user/submit-quote",
        eventKey: `quote_rejected:${id}`,
      },
    });
    triggerOutboxWakeup();
  }

  return updated;
};

/**
 * Assign an approved paid Gift Message to a specific Physical QR Tag.
 * Never overwrites a different gift message already assigned to that tag.
 */
const assignGiftToTag = async (pendingQuoteId, { tagId = null, tagCode = null } = {}) => {
  const result = await giftWorkflowService.assignTagsBulk({
    assignments: [{ giftId: pendingQuoteId, tagId, tagCode }],
  });
  if (result.failed && result.failed.length > 0) {
    const err = result.failed[0];
    throw new AppError(err.code || httpStatus.BAD_REQUEST, err.message);
  }
  return result.succeeded[0];
};

// Legacy implementation retained below as reference only — unreachable
const _legacyAssignGiftToTag = async (pendingQuoteId, { tagId = null, tagCode = null } = {}) => {
  const pendingQuote = await pendingQuoteRepository.getPendingQuoteById(pendingQuoteId);
  if (!pendingQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Gift message not found");
  }
  if (pendingQuote.type !== "gift") {
    throw new AppError(httpStatus.BAD_REQUEST, "Only gift messages can be assigned via this endpoint");
  }
  if (pendingQuote.status !== "approved") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Gift message must be approved before assigning to a physical QR tag"
    );
  }
  if (!pendingQuote.order) {
    throw new AppError(httpStatus.BAD_REQUEST, "Gift message has no associated paid order", "UNPAID_GIFT_ORDER");
  }

  const order = await orderRepository.findById(pendingQuote.order);
  if (!order || order.paymentStatus !== "paid") {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Cannot assign gift message for an unpaid order",
      "UNPAID_GIFT_ORDER"
    );
  }

  let targetTag = null;
  if (tagId) {
    targetTag = await Tag.findById(tagId);
  } else if (tagCode && typeof tagCode === "string") {
    targetTag = await Tag.findOne({ tagCode: tagCode.trim() });
  }
  if (!targetTag) {
    throw new AppError(httpStatus.NOT_FOUND, "Physical QR tag not found");
  }
  if (!targetTag.isActive) {
    throw new AppError(httpStatus.BAD_REQUEST, "Cannot assign a gift to an inactive QR tag");
  }

  // Resolve the approved Gift Quote for this order (and tagIndex if applicable)
  const quoteLookup = { order: order._id, isGift: true };
  if (order.giftOption === "different" && pendingQuote.tagIndex) {
    quoteLookup.tagIndex = pendingQuote.tagIndex;
  }
  const giftQuote = await Quote.findOne(quoteLookup);
  if (!giftQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Approved gift quote record not found");
  }

  // Non-overwriting check: refuse if this tag already has a DIFFERENT active gift message assigned
  const existingTagGiftAssignments = await QuoteAssignment.find({
    tag: targetTag._id,
    assignmentType: "tag",
    isActive: true,
  }).populate("quote", "isGift isPersonalGift order text");

  const conflictingGift = existingTagGiftAssignments.find(
    (a) =>
      a.quote &&
      (a.quote.isGift || a.quote.isPersonalGift) &&
      a.quote._id.toString() !== giftQuote._id.toString()
  );

  if (
    conflictingGift ||
    (targetTag.assignedOrderId &&
      targetTag.assignedOrderId.toString() !== order._id.toString() &&
      targetTag.personalMessage &&
      targetTag.personalMessage.trim() !== pendingQuote.text.trim())
  ) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This physical QR tag already has a different gift message assigned. Choose another tag to avoid overwriting.",
      "TAG_ALREADY_HAS_GIFT"
    );
  }

  // Create/activate assignment scoped by (quote, tag) so other assignments are never overwritten
  await QuoteAssignment.findOneAndUpdate(
    { quote: giftQuote._id, tag: targetTag._id, assignmentType: "tag" },
    {
      quote: giftQuote._id,
      tag: targetTag._id,
      assignmentType: "tag",
      priority: 100,
      isActive: true,
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  // Update physical tag with gift message & order link (preserving first-scan ceremony)
  await Tag.findByIdAndUpdate(targetTag._id, {
    personalMessage: pendingQuote.text,
    assignedOrderId: order._id,
    status: "assigned",
    giftOpenedAt: null,
  });

  // Add tag to order.assignedTags without overwriting previously assigned tags
  const alreadyLinked = (order.assignedTags || []).some(
    (entry) => (entry?.tag?._id || entry?.tag || entry)?.toString() === targetTag._id.toString()
  );
  if (!alreadyLinked) {
    await orderRepository.updateOrder(order._id, {
      $push: {
        assignedTags: {
          tag: targetTag._id,
          assignedAt: new Date(),
          assignedBy: "admin",
        },
      },
      tagAssignmentStatus: "complete",
    });
  }

  return {
    pendingQuoteId: pendingQuote._id,
    quoteId: giftQuote._id,
    orderId: order._id,
    tagId: targetTag._id,
    tagCode: targetTag.tagCode,
  };
};

const deletePendingQuote = async (id) => {
  const pendingQuote = await pendingQuoteRepository.getPendingQuoteById(id);
  if (!pendingQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Pending quote not found");
  }

  return pendingQuoteRepository.deletePendingQuote(id);
};

const getMyQuotes = async (userId, page, limit, search = "", category = "all", status = "all", sortBy = "newest") => {
  return pendingQuoteRepository.getMyQuotes(userId, page, limit, search, category, status, sortBy);
};

export default {
  submitQuote,
  getPendingQuotes,
  getPendingQuoteById,
  approveQuote,
  rejectQuote,
  assignGiftToTag,
  deletePendingQuote,
  getMyQuotes,
  getSubmissionStatus,
};