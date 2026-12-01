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

    batchId: {
      type: String,
      default: null,
      index: true,
      trim: true,
    },
  },
  { timestamps: true }
);

tagSchema.index({ createdAt: -1 });
tagSchema.index({ isActive: 1, isActivated: 1, owner: 1, assignedOrderId: 1 });

const Tag = mongoose.model("Tag", tagSchema);
export default Tag;