import mongoose from "mongoose";

/**
 * Short-lived, single-use OAuth exchange code (SEC-01).
 * Prevents access/refresh tokens from being exposed in OAuth redirect URLs.
 */
const oauthCodeSchema = new mongoose.Schema(
  {
    codeHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    accessToken: {
      type: String,
      required: true,
    },
    refreshToken: {
      type: String,
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

// Automatically purge expired codes
oauthCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const OAuthCode = mongoose.model("OAuthCode", oauthCodeSchema);

export default OAuthCode;
