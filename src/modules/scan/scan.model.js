import mongoose from "mongoose";

const scanHistorySchema = new mongoose.Schema(
  {
    tag: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Tag",
      required: true,
      index: true,
    },

    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: false,
      default: null,
      index: true,
    },

    quote: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Quote",
      default: null,
    },

    category: {
      type: String,
      default: null,
    },

    scanDateKey: {
      type: String,
      required: true,
      index: true,
    },

    sourceType: {
      type: String,
      default: "random",
    },

    revealedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  { timestamps: true }
);

// One anonymous (public) scan per tag per day — enforces daily-quote
// consistency at the DB level so concurrent first-scans cannot create
// duplicate assignments (race-condition safety, P0.2).
scanHistorySchema.index(
  { tag: 1, scanDateKey: 1, user: 1 },
  { unique: true, partialFilterExpression: { user: { $eq: null } } }
);
scanHistorySchema.index({ tag: 1, scanDateKey: 1 });
scanHistorySchema.index({ user: 1, createdAt: -1 });
scanHistorySchema.index({ user: 1, scanDateKey: 1 });
// Supports category filtering + createdAt sorting in scan history queries.
scanHistorySchema.index({ user: 1, category: 1, createdAt: -1 });
// Supports 6-month User + Tag + Quote no-repeat lookups.
scanHistorySchema.index({ user: 1, tag: 1, createdAt: -1 });
scanHistorySchema.index({ user: 1, tag: 1, revealedAt: -1 });

const ScanHistory = mongoose.model("ScanHistory", scanHistorySchema);

export default ScanHistory;