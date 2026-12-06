import Order from "../modules/order/order.model.js";
import PAYMENT_STATUS from "../config/paymentStatus.js";
import paymentService from "../modules/payment/payment.service.js";
import logger from "../utils/logger.js";

const RECONCILE_INTERVAL_MS = 5 * 60 * 1000; // Every 5 minutes
const MIN_ORDER_AGE_MS = 2 * 60 * 1000; // Wait at least 2 min after creation
const MAX_ORDER_AGE_MS = 7 * 24 * 60 * 60 * 1000; // Up to 7 days old
const MAX_ATTEMPTS = 10;
const BATCH_LIMIT = 10;

let isRunning = false;

/**
 * Compute backoff interval based on attempt count (2m, 4m, 8m, 16m, capped at 60m)
 */
const getBackoffMs = (attempts) => {
  const minutes = Math.min(2 * Math.pow(2, Math.max(0, attempts - 1)), 60);
  return minutes * 60 * 1000;
};

/**
 * Reconcile unresolved pending/processing Stripe orders against Stripe's authoritative API.
 * Safe, idempotent, rate-limited, and never charges or refunds customers.
 */
export const runPaymentReconciliationPass = async () => {
  if (isRunning) return { skipped: true };
  isRunning = true;

  const summary = { checked: 0, reconciled: 0, errors: 0 };

  try {
    const now = Date.now();
    const minAgeCutoff = new Date(now - MIN_ORDER_AGE_MS);
    const maxAgeCutoff = new Date(now - MAX_ORDER_AGE_MS);

    const candidates = await Order.find({
      paymentStatus: { $in: [PAYMENT_STATUS.PENDING, PAYMENT_STATUS.PROCESSING] },
      createdAt: { $lte: minAgeCutoff, $gte: maxAgeCutoff },
      reconciliationAttempts: { $lt: MAX_ATTEMPTS },
      $or: [
        { stripeSessionId: { $ne: null } },
        { stripePaymentIntentId: { $ne: null } },
      ],
    })
      .select("_id paymentStatus lastReconciledAt reconciliationAttempts")
      .sort({ lastReconciledAt: 1, createdAt: 1 })
      .limit(BATCH_LIMIT)
      .lean();

    for (const order of candidates) {
      const attempts = Number(order.reconciliationAttempts || 0);
      if (order.lastReconciledAt) {
        const elapsed = now - new Date(order.lastReconciledAt).getTime();
        if (elapsed < getBackoffMs(attempts)) {
          continue;
        }
      }

      summary.checked += 1;
      try {
        const result = await paymentService.verifyPaymentStatus(order._id, {
          source: "scheduled_reconciliation",
        });
        if (result?.verified && result.status !== order.paymentStatus) {
          summary.reconciled += 1;
        }
      } catch (err) {
        summary.errors += 1;
        logger.warn(`[PaymentReconciliation] Order ${order._id} failed: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error(`[PaymentReconciliation] Pass error: ${err.message}`);
  } finally {
    isRunning = false;
  }

  return summary;
};

export const startPaymentReconciliationJob = () => {
  if (process.env.DISABLE_PAYMENT_RECONCILIATION_JOB === "true") {
    return null;
  }
  const timer = setInterval(() => {
    runPaymentReconciliationPass().catch(() => {});
  }, RECONCILE_INTERVAL_MS);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
  logger.info("🔄 Payment reconciliation job scheduled (every 5 minutes)");
  return timer;
};

export default {
  runPaymentReconciliationPass,
  startPaymentReconciliationJob,
};
