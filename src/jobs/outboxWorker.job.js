import OutboxEvent, { OUTBOX_STATUS } from "../modules/outbox/outboxEvent.model.js";
import { registerOutboxWakeup } from "../modules/outbox/outbox.service.js";
import { notifyAdmins, notifyUser } from "../modules/notification/notification.service.js";
import logger from "../utils/logger.js";

export class PermanentOutboxError extends Error {
  constructor(message) {
    super(message);
    this.name = "PermanentOutboxError";
    this.isPermanent = true;
  }
}

export const OUTBOX_EVENT_TYPES = {
  NOTIFY_USER: "notification.user",
  NOTIFY_ADMINS: "notification.admins",
};

const POLL_INTERVAL_MS = 5000;
const STALE_LOCK_MS = 60 * 1000; // 60s stale processing lock recovery
const BATCH_SIZE = 20;
const BASE_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes cap

let workerTimer = null;
let isProcessingBatch = false;
let activeBatchPromise = null;
let isShuttingDown = false;

export const computeBackoffMs = (attempts) => {
  const exp = Math.max(0, Number(attempts || 1) - 1);
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, exp));
};

/**
 * Recover events stuck in `processing` due to a previous worker crash.
 */
export const recoverStaleOutboxLocks = async (staleMs = STALE_LOCK_MS) => {
  const cutoff = new Date(Date.now() - staleMs);
  const result = await OutboxEvent.updateMany(
    {
      status: OUTBOX_STATUS.PROCESSING,
      lockedAt: { $lte: cutoff },
    },
    {
      $set: {
        status: OUTBOX_STATUS.PENDING,
        lockedAt: null,
        availableAt: new Date(),
      },
    }
  );
  if (result.modifiedCount > 0) {
    logger.warn(`Recovered ${result.modifiedCount} stale outbox lock(s)`);
  }
  return result.modifiedCount || 0;
};

/**
 * Atomically claim the next ready pending outbox event.
 * Safe against concurrent workers: only one worker can transition pending -> processing.
 */
export const claimNextOutboxEvent = async () => {
  const now = new Date();
  return OutboxEvent.findOneAndUpdate(
    {
      status: OUTBOX_STATUS.PENDING,
      availableAt: { $lte: now },
    },
    {
      $set: {
        status: OUTBOX_STATUS.PROCESSING,
        lockedAt: now,
      },
      $inc: {
        attempts: 1,
      },
    },
    {
      sort: { availableAt: 1, createdAt: 1 },
      new: true,
    }
  );
};

/**
 * Deliver a single claimed outbox event through the existing notification service.
 */
export const dispatchOutboxEvent = async (eventDoc) => {
  const { eventType, payload } = eventDoc;

  if (!payload || typeof payload !== "object") {
    throw new PermanentOutboxError("Invalid outbox payload: expected object");
  }

  if (eventType === OUTBOX_EVENT_TYPES.NOTIFY_USER) {
    if (!payload.recipientId || !payload.type || !payload.title) {
      throw new PermanentOutboxError(
        "Invalid notification.user payload: missing recipientId, type, or title"
      );
    }
    const res = await notifyUser(payload);
    if (res?.error) {
      throw new Error(res.error);
    }
    return res;
  }

  if (eventType === OUTBOX_EVENT_TYPES.NOTIFY_ADMINS) {
    if (!payload.type || !payload.title) {
      throw new PermanentOutboxError(
        "Invalid notification.admins payload: missing type or title"
      );
    }
    const res = await notifyAdmins(payload);
    if (res?.error) {
      throw new Error(res.error);
    }
    return res;
  }

  throw new PermanentOutboxError(`Unsupported outbox eventType: ${eventType}`);
};

/**
 * Process a single claimed event and update its outbox status with bounded retries.
 */
export const processClaimedOutboxEvent = async (eventDoc) => {
  try {
    await dispatchOutboxEvent(eventDoc);
    await OutboxEvent.findByIdAndUpdate(eventDoc._id, {
      $set: {
        status: OUTBOX_STATUS.PROCESSED,
        processedAt: new Date(),
        lockedAt: null,
        lastError: null,
      },
    });
    return { status: OUTBOX_STATUS.PROCESSED };
  } catch (error) {
    const attempts = eventDoc.attempts || 1;
    const maxAttempts = eventDoc.maxAttempts || 5;
    const isPermanent = Boolean(error?.isPermanent);
    const isTerminal = isPermanent || attempts >= maxAttempts;
    const backoffMs = computeBackoffMs(attempts);

    await OutboxEvent.findByIdAndUpdate(eventDoc._id, {
      $set: {
        status: isTerminal ? OUTBOX_STATUS.FAILED : OUTBOX_STATUS.PENDING,
        lockedAt: null,
        availableAt: isTerminal ? new Date() : new Date(Date.now() + backoffMs),
        lastError: String(error?.message || "Unknown outbox error").slice(0, 1000),
      },
    });

    logger.warn("Outbox event processing failed", {
      eventKey: eventDoc.eventKey,
      eventType: eventDoc.eventType,
      attempts,
      maxAttempts,
      permanent: isPermanent,
      terminal: isTerminal,
      error: error?.message,
    });

    return {
      status: isTerminal ? OUTBOX_STATUS.FAILED : OUTBOX_STATUS.PENDING,
      permanent: isPermanent,
      error: error?.message,
    };
  }
};

/**
 * Process up to BATCH_SIZE pending outbox events with overlap protection.
 */
export const runOutboxBatch = async ({ batchSize = BATCH_SIZE } = {}) => {
  if (isProcessingBatch || isShuttingDown) return { processed: 0, skipped: true };
  isProcessingBatch = true;
  let processed = 0;

  const runner = (async () => {
    try {
      await recoverStaleOutboxLocks();

      for (let i = 0; i < batchSize; i += 1) {
        if (isShuttingDown) break;
        const claimed = await claimNextOutboxEvent();
        if (!claimed) break;
        await processClaimedOutboxEvent(claimed);
        processed += 1;
      }

      return { processed, skipped: false };
    } finally {
      isProcessingBatch = false;
      activeBatchPromise = null;
    }
  })();

  activeBatchPromise = runner;
  return runner;
};

export const startOutboxWorker = () => {
  if (workerTimer) return workerTimer;
  isShuttingDown = false;

  registerOutboxWakeup(() => runOutboxBatch());

  // Process any pending events left over from before server restart immediately
  runOutboxBatch().catch((err) => {
    logger.warn("Initial outbox startup sweep failed", { error: err.message });
  });

  workerTimer = setInterval(() => {
    runOutboxBatch().catch((err) => {
      logger.warn("Scheduled outbox worker sweep failed", { error: err.message });
    });
  }, POLL_INTERVAL_MS);

  if (typeof workerTimer.unref === "function") {
    workerTimer.unref();
  }

  logger.info("Transactional Outbox Worker started");
  return workerTimer;
};

export const stopOutboxWorker = () => {
  isShuttingDown = true;
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
};

/**
 * Gracefully stop the worker on PM2 SIGTERM/SIGINT, waiting briefly for
 * any in-flight batch to finish before returning.
 */
export const stopOutboxWorkerGracefully = async (timeoutMs = 3500) => {
  stopOutboxWorker();
  if (!activeBatchPromise) return;
  await Promise.race([
    activeBatchPromise.catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
};
