import mongoose from "mongoose";

export const NOTIFICATION_AUDIENCES = ["user", "admin"];

export const NOTIFICATION_ENTITY_TYPES = [
  "order",
  "payment",
  "tag",
  "gift",
  "quote",
  "subscription",
  "system",
];

const notificationSchema = new mongoose.Schema(
  {
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    audience: {
      type: String,
      enum: NOTIFICATION_AUDIENCES,
      default: "user",
      required: true,
    },
    type: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 600,
    },
    entityType: {
      type: String,
      enum: NOTIFICATION_ENTITY_TYPES,
      default: "system",
    },
    entityId: {
      type: String,
      trim: true,
      default: null,
    },
    actionUrl: {
      type: String,
      trim: true,
      default: null,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
      default: null,
    },
    eventKey: {
      type: String,
      trim: true,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Primary feed pagination index
notificationSchema.index({ recipient: 1, createdAt: -1 });
// Fast unread count and unread-only filtering
notificationSchema.index({ recipient: 1, isRead: 1, createdAt: -1 });
// Audience-level reporting / filtering
notificationSchema.index({ audience: 1, createdAt: -1 });
// Strict database-level idempotency per recipient + eventKey
notificationSchema.index(
  { recipient: 1, eventKey: 1 },
  {
    unique: true,
    partialFilterExpression: { eventKey: { $type: "string" } },
  }
);

const Notification =
  mongoose.models.Notification ||
  mongoose.model("Notification", notificationSchema);

export default Notification;
