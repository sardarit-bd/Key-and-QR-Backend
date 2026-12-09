import OutboxEvent, { OUTBOX_STATUS } from "./outboxEvent.model.js";
import logger from "../../utils/logger.js";

let wakeupHandler = null;

/**
 * Register a worker wakeup callback so committed outbox events are processed
 * immediately in-process without waiting for the next worker tick.
 */
export const registerOutboxWakeup = (fn) => {
  wakeupHandler = typeof fn === "function" ? fn : null;
};

/**
 * Non-blocking wakeup signal to the background outbox worker.
 * Call ONLY after a transaction commits (or after a non-transactional write succeeds).
 */
export const triggerOutboxWakeup = () => {
  if (!wakeupHandler) return;
  try {
    setImmediate(() => {
      Promise.resolve(wakeupHandler()).catch((err) => {
        logger.warn("Outbox immediate wakeup failed (will retry on schedule)", {
          error: err.message,
        });
      });
    });
  } catch {
    // Non-fatal; scheduled worker will pick up the pending event
  }
};

/**
 * Persist an OutboxEvent atomically (using the provided Mongoose `session` when
 * called inside a transaction). Duplicate `eventKey` values are safely ignored.
 */
export const enqueueOutboxEvent = async (
  { eventKey, eventType, payload, maxAttempts = 5 },
  { session = null } = {}
) => {
  if (!eventKey || !eventType || !payload) {
    throw new Error("enqueueOutboxEvent requires eventKey, eventType, and payload");
  }

  const doc = {
    eventKey: String(eventKey).trim(),
    eventType: String(eventType).trim(),
    payload,
    status: OUTBOX_STATUS.PENDING,
    attempts: 0,
    maxAttempts,
    availableAt: new Date(),
    lockedAt: null,
    processedAt: null,
    lastError: null,
  };

  try {
    const createOptions = session ? { session } : undefined;
    const [created] = await OutboxEvent.create([doc], createOptions);
    return { enqueued: true, duplicate: false, event: created };
  } catch (error) {
    if (error?.code === 11000) {
      return { enqueued: false, duplicate: true, event: null };
    }
    throw error;
  }
};

/**
 * List failed (or filtered) outbox events for Admin observability.
 * Preserves attempts and lastError; never exposes raw credentials.
 */
export const listOutboxEvents = async ({
  status = OUTBOX_STATUS.FAILED,
  page = 1,
  limit = 20,
} = {}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;
  const filter = status && status !== "all" ? { status } : {};

  const [items, total] = await Promise.all([
    OutboxEvent.find(filter)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .select("eventKey eventType status attempts maxAttempts availableAt lockedAt processedAt lastError createdAt updatedAt")
      .lean(),
    OutboxEvent.countDocuments(filter),
  ]);

  return {
    items,
    total,
    page: safePage,
    limit: safeLimit,
    hasMore: skip + items.length < total,
  };
};

/**
 * Safely replay a failed outbox event using its original eventKey.
 * Preserves attempts count, increases maxAttempts by 1 so the worker can retry
 * once more, and relies on Notification's unique (recipient, eventKey) index to
 * prevent duplicate Notification records.
 */
export const replayFailedOutboxEvent = async (outboxEventId) => {
  const existing = await OutboxEvent.findById(outboxEventId);
  if (!existing) {
    return { found: false, replayed: false, reason: "Outbox event not found" };
  }

  if (existing.status !== OUTBOX_STATUS.FAILED) {
    return {
      found: true,
      replayed: false,
      reason: `Only failed events can be replayed (current status: ${existing.status})`,
      event: existing.toObject(),
    };
  }

  const nextMaxAttempts = Math.max(existing.maxAttempts || 5, (existing.attempts || 0) + 1);
  const updated = await OutboxEvent.findOneAndUpdate(
    { _id: existing._id, status: OUTBOX_STATUS.FAILED },
    {
      $set: {
        status: OUTBOX_STATUS.PENDING,
        availableAt: new Date(),
        lockedAt: null,
        maxAttempts: nextMaxAttempts,
      },
    },
    { new: true }
  ).lean();

  if (!updated) {
    return { found: true, replayed: false, reason: "Event state changed concurrently" };
  }

  triggerOutboxWakeup();
  return { found: true, replayed: true, event: updated };
};
