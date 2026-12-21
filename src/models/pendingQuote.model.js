import mongoose from "mongoose";

const pendingQuoteSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: function () {
        return this.type !== "gift";
      },
      default: null,
    },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: false,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    category: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
      default: "other",
    },
    // Discriminator: "community" for user submissions, "gift" for gift messages (order-linked or manual)
    type: {
      type: String,
      enum: ["community", "gift"],
      default: "community",
      index: true,
    },
    // Origin of gift record: "order" for checkout/external orders, "manual" for admin-created gifts without an order
    source: {
      type: String,
      enum: ["order", "manual"],
      default: "order",
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // Optional author attribution ("Who said it?")
    author: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    // For gift quotes in multi-quantity orders: 1-based index of the tag
    tagIndex: {
      type: Number,
      default: null,
    },
    // 0-based index into Order.items[] for deterministic per-unit mapping
    orderItemIndex: {
      type: Number,
      default: null,
    },
    recipientName: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    recipientEmail: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
    giftSenderName: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    senderEmail: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
    // Deterministic hash of (orderId, text) for UI grouping of identical "same" messages
    messageGroupHash: {
      type: String,
      default: null,
    },
    // Direct 1:1 link to the approved Quote created for this gift unit
    quote: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Quote",
      default: null,
    },
    // Authoritative 1:1 link to the assigned physical QR Tag
    assignedTag: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tag",
      default: null,
    },
    assignmentStatus: {
      type: String,
      enum: ["unassigned", "assigned"],
      default: "unassigned",
    },
    assignedAt: {
      type: Date,
      default: null,
    },
    assignedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // Explicit submission timestamp — the cooldown anchor for submission
    // limits. Set on creation (same instant as createdAt) so the most
    // recent successful submission lookup is unambiguous.
    submittedAt: {
      type: Date,
      default: Date.now,
    },
    // Atomicity guard for the submission cooldown. Unique per
    // { user, type, cooldown window } so two concurrent submission requests
    // cannot both create a record (the second insert hits a duplicate-key
    // error). Window size is plan-dependent: 1 day for subscribers,
    // 7 days for free users. Only set by the submission endpoint.
    cooldownWindowKey: {
      type: String,
      default: null,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected", "cancelled"],
      default: "pending",
    },
    adminNote: {
      type: String,
      default: null,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    // Cancellation & refund tracking (kept strictly separate: cancelling a rejected gift does NOT imply Stripe refund succeeded)
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    refundStatus: {
      type: String,
      enum: ["none", "pending_manual", "refunded"],
      default: "none",
    },
    refundReference: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },
    // Immutable append-only audit trail preserving prior rejections, revisions, approvals, and assignments
    auditHistory: {
      type: [
        {
          action: {
            type: String,
            enum: ["created", "approved", "rejected", "revised", "tag_assigned", "cancelled"],
            required: true,
          },
          actorId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
          },
          timestamp: {
            type: Date,
            default: Date.now,
          },
          previousText: {
            type: String,
            default: null,
          },
          newText: {
            type: String,
            default: null,
          },
          note: {
            type: String,
            default: null,
          },
        },
      ],
      default: [],
    },
  },
  { timestamps: true }
);

// Indexes for faster queries
pendingQuoteSchema.index({ status: 1, createdAt: -1 });
pendingQuoteSchema.index({ user: 1, status: 1 });
pendingQuoteSchema.index({ user: 1, submittedAt: -1 });
pendingQuoteSchema.index({ type: 1, status: 1 });
pendingQuoteSchema.index({ order: 1 });
pendingQuoteSchema.index({ order: 1, type: 1, status: 1, assignmentStatus: 1 });
// Note: Unique partial index on assignedTag is created by post-audit migration script
// (scripts/migrations/migrateGiftWorkflow.js) only after audit confirms 0 conflicts.
pendingQuoteSchema.index({ assignedTag: 1 });
// Unique per user+type+cooldown-window → atomic duplicate-submission guard.
pendingQuoteSchema.index(
  { cooldownWindowKey: 1 },
  { unique: true, sparse: true, partialFilterExpression: { cooldownWindowKey: { $type: "string" } } }
);

const PendingQuote = mongoose.model("PendingQuote", pendingQuoteSchema);
export default PendingQuote;