import Order from "../order/order.model.js";
import PendingQuote from "../../models/pendingQuote.model.js";
import Subscription from "../subscription/subscription.model.js";
import { enqueueOutboxEvent, triggerOutboxWakeup } from "./outbox.service.js";
import { OUTBOX_EVENT_TYPES } from "../../jobs/outboxWorker.job.js";
import logger from "../../utils/logger.js";

/**
 * Reconciliation sweep for non-transactional business operations
 * (approveQuote, rejectQuote, activateFromCheckoutSession, cancelMySubscription).
 *
 * If the Node.js process crashes after the business state commits in MongoDB
 * but before `enqueueOutboxEvent` executes, this idempotent sweep detects
 * recently updated business records and enqueues any missing OutboxEvent using
 * the exact deterministic `eventKey`. Duplicate keys are safely ignored.
 */
export const reconcileMissingOutboxEvents = async ({
  lookbackMs = 15 * 60 * 1000,
  limit = 50,
} = {}) => {
  const since = new Date(Date.now() - lookbackMs);
  let backfilled = 0;

  try {
    // 1. Reconcile recently approved/rejected community quotes
    const moderatedQuotes = await PendingQuote.find({
      status: { $in: ["approved", "rejected"] },
      user: { $ne: null },
      updatedAt: { $gte: since },
    })
      .select("_id user status adminNote")
      .limit(limit)
      .lean();

    for (const q of moderatedQuotes) {
      const isApproved = q.status === "approved";
      const eventKey = isApproved
        ? `quote_approved:${q._id}`
        : `quote_rejected:${q._id}`;

      const res = await enqueueOutboxEvent({
        eventKey,
        eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
        payload: {
          recipientId: String(q.user),
          type: isApproved ? "quote_approved" : "quote_rejected",
          title: isApproved ? "Quote Approved" : "Quote Submission Update",
          message: isApproved
            ? "Your submitted quote has been approved and added to the MyInspireTag library!"
            : q.adminNote
              ? `Your submitted quote was not approved: ${q.adminNote}`
              : "Your submitted quote was not approved at this time.",
          entityType: "quote",
          entityId: String(q._id),
          actionUrl: "/dashboard/user/submit-quote",
          eventKey,
        },
      });
      if (res.enqueued) backfilled += 1;
    }

    // 2. Reconcile recently activated or canceled subscriptions
    const recentSubs = await Subscription.find({
      status: { $in: ["active", "canceled"] },
      user: { $ne: null },
      updatedAt: { $gte: since },
    })
      .select("_id user status cancelAtPeriodEnd")
      .limit(limit)
      .lean();

    for (const sub of recentSubs) {
      const isCanceled = sub.status === "canceled" || Boolean(sub.cancelAtPeriodEnd);
      const eventKey = isCanceled
        ? `subscription_canceled:${sub._id}`
        : `subscription_activated:${sub._id}`;

      const res = await enqueueOutboxEvent({
        eventKey,
        eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
        payload: {
          recipientId: String(sub.user),
          type: isCanceled ? "subscription_canceled" : "subscription_activated",
          title: isCanceled ? "Subscription Cancelled" : "Premium Subscription Active",
          message: isCanceled
            ? "Your MyInspireTag Premium subscription has been set to cancel at the end of your billing period."
            : "Welcome to MyInspireTag Premium! Unlimited quotes and categories are now unlocked.",
          entityType: "subscription",
          entityId: String(sub._id),
          actionUrl: "/dashboard/user/subscription",
          eventKey,
        },
      });
      if (res.enqueued) backfilled += 1;
    }

    // 3. Reconcile recently assigned physical QR tags on personal orders (addTagToOrder)
    const recentlyAssignedOrders = await Order.find({
      user: { $ne: null },
      isGift: { $ne: true },
      purchaseType: { $ne: "gift" },
      "assignedTags.assignedAt": { $gte: since },
    })
      .select("_id user assignedTags")
      .populate("assignedTags.tag", "tagCode")
      .limit(limit)
      .lean();

    for (const ord of recentlyAssignedOrders) {
      const buyerId = ord.user?._id || ord.user;
      if (!buyerId) continue;
      const shortOrderRef = `#${String(ord._id).slice(-8).toUpperCase()}`;

      for (const entry of ord.assignedTags || []) {
        const assignedAt = entry?.assignedAt ? new Date(entry.assignedAt) : null;
        if (!assignedAt || assignedAt < since) continue;

        const tagObj = entry.tag;
        const tagId = tagObj?._id ? String(tagObj._id) : tagObj ? String(tagObj) : null;
        if (!tagId) continue;

        const eventKey = `tag_assigned:${ord._id}:${tagId}`;
        const res = await enqueueOutboxEvent({
          eventKey,
          eventType: OUTBOX_EVENT_TYPES.NOTIFY_USER,
          payload: {
            recipientId: String(buyerId),
            type: "tag_assigned",
            title: "QR Tag Assigned",
            message: `A physical MyInspireTag has been assigned to your order ${shortOrderRef}.`,
            entityType: "tag",
            entityId: tagId,
            actionUrl: "/dashboard/user",
            eventKey,
            metadata: {
              orderRef: shortOrderRef,
              tagCode: tagObj?.tagCode || null,
            },
          },
        });
        if (res.enqueued) backfilled += 1;
      }
    }

    if (backfilled > 0) {
      logger.info(`Outbox reconciliation backfilled ${backfilled} missing event(s)`);
      triggerOutboxWakeup();
    }

    return { backfilled };
  } catch (error) {
    logger.warn("Outbox reconciliation sweep failed (non-fatal)", {
      error: error.message,
    });
    return { backfilled, error: error.message };
  }
};
