import mongoose from "mongoose";

export const OUTBOX_STATUS = {
  PENDING: "pending",
  PROCESSING: "processing",
  PROCESSED: "processed",
  FAILED: "failed",
};

const outboxEventSchema = new mongoose.Schema(
  {
    eventKey: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(OUTBOX_STATUS),
      default: OUTBOX_STATUS.PENDING,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
      min: 1,
    },
    availableAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
      maxlength: 1000,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Fast claiming of ready pending events in FIFO order
outboxEventSchema.index({ status: 1, availableAt: 1, createdAt: 1 });
// Fast recovery of stale processing locks after worker crash
outboxEventSchema.index({ status: 1, lockedAt: 1 });

const OutboxEvent =
  mongoose.models.OutboxEvent ||
  mongoose.model("OutboxEvent", outboxEventSchema);

export default OutboxEvent;
