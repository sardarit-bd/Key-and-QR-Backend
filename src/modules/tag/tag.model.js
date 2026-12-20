import mongoose from "mongoose";

const tagSchema = new mongoose.Schema(
  {
    tagCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    isActivated: {
      type: Boolean,
      default: false,
    },

    isActive: {
      type: Boolean,
      default: true,
    },

    subscriptionType: {
      type: String,
      enum: ["free", "subscriber"],
      default: "free",
    },

    activatedAt: {
      type: Date,
      default: null,
    },
    
    personalMessage: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },

    assignedOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      default: null,
    },

    // Authoritative 1:1 link to the assigned Gift (PendingQuote with type: "gift")
    assignedGiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PendingQuote",
      default: null,
    },

    batchId: {
      type: String,
      default: null,
      index: true,
      trim: true,
    },

    // Workstream 03: First-scan category, Hero first-reveal tracking, and Gift ceremony state
    defaultCategory: {
      type: String,
      default: null,
      trim: true,
      lowercase: true,
    },

    firstRevealCompleted: {
      type: Boolean,
      default: false,
    },

    giftOpenedAt: {
      type: Date,
      default: null,
    },

    lastRevealedAt: {
      type: Date,
      default: null,
    },

    // Gift recipient claim audit trail (per physical tag)
    giftClaimedAt: {
      type: Date,
      default: null,
    },

    giftBuyer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // Timestamp of the most recent admin reset-to-unused operation.
    // Used as a boundary so previous customers' Scan/ReceivedQuote records
    // do not leak into a resold tag's cooldown or latestQuote state.
    resetAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

tagSchema.index({ createdAt: -1 });
tagSchema.index({ owner: 1, isActive: 1 });
tagSchema.index({ isActive: 1, isActivated: 1, owner: 1, assignedOrderId: 1 });
// Note: Unique partial index on assignedGiftId is created by post-audit migration script
// only after audit confirms 0 conflicts.
tagSchema.index({ assignedGiftId: 1 });

const Tag = mongoose.model("Tag", tagSchema);
export default Tag;