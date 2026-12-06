import mongoose from "mongoose";
import roles from "../constants/roles.js";

const imageSchema = new mongoose.Schema(
  {
    public_id: String,
    url: String,
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
      minlength: 2,
      maxlength: 50,
    },

    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },

    password: {
      type: String,
      minlength: 6,
      select: false,
      // Password is optional for social login users
    },

    role: {
      type: String,
      enum: [roles.USER, roles.MODERATOR, roles.ADMIN],
      default: roles.USER,
    },

    profileImage: {
      type: imageSchema,
      default: null,
    },

    // Social login fields
    provider: {
      type: String,
      enum: ["local", "google", "apple"],
      default: "local",
    },

    googleId: {
      type: String,
      sparse: true,
      index: true,
    },

    appleId: {
      type: String,
      sparse: true,
      index: true,
    },

    isEmailVerified: {
      type: Boolean,
      default: false,
    },

    emailVerificationOtpHash: {
      type: String,
      default: null,
      select: false,
    },

    emailVerificationOtpExpires: {
      type: Date,
      default: null,
      select: false,
    },

    emailVerificationOtpAttempts: {
      type: Number,
      default: 0,
      select: false,
    },

    emailVerificationLastSentAt: {
      type: Date,
      default: null,
      select: false,
    },

    isSuspended: {
      type: Boolean,
      default: false,
    },

    isDeleted: {
      type: Boolean,
      default: false,
    },

    // Stripe Customer ID for subscription management
    stripeCustomerId: {
      type: String,
      default: null,
      index: true,
      sparse: true,
    },

    // Subscription status
    isPremium: {
      type: Boolean,
      default: false,
    },

    subscriptionTier: {
      type: String,
      enum: ["free", "subscriber"],
      default: "free",
    },

    digitalTrialRevealsUsed: {
      type: Number,
      default: 0,
      min: 0,
    },

    passwordResetToken: {
      type: String,
      default: null,
      select: false,
    },

    passwordResetExpires: {
      type: Date,
      default: null,
      select: false,
    },

    // Account lockout fields
    failedLoginAttempts: {
      type: Number,
      default: 0,
      select: false,
    },

    lockedUntil: {
      type: Date,
      default: null,
      select: false,
    },

    // 30-day name change restriction timestamp
    nameChangedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for better query performance
userSchema.index({ email: 1 });
userSchema.index({ googleId: 1 }, { sparse: true });
userSchema.index({ appleId: 1 }, { sparse: true });
userSchema.index({ provider: 1 });
userSchema.index({ stripeCustomerId: 1 }, { sparse: true }); // Index for stripeCustomerId

const User = mongoose.model("User", userSchema);

export default User;