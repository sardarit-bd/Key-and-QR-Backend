import mongoose from "mongoose";

const musicAssetSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, "Music title is required"],
      trim: true,
      maxlength: 150,
    },

    category: {
      type: String,
      default: null,
      trim: true,
      maxlength: 100,
    },

    url: {
      type: String,
      required: [true, "Audio URL is required"],
      trim: true,
    },

    publicId: {
      type: String,
      required: [true, "Cloudinary publicId is required"],
      unique: true,
      trim: true,
    },

    storageProvider: {
      type: String,
      enum: ["cloudinary"],
      default: "cloudinary",
    },

    resourceType: {
      type: String,
      default: "video",
      trim: true,
    },

    fileHash: {
      type: String,
      required: [true, "File SHA-256 hash is required"],
      unique: true,
      trim: true,
      index: true,
    },

    originalName: {
      type: String,
      required: [true, "Original file name is required"],
      trim: true,
      maxlength: 255,
    },

    mimeType: {
      type: String,
      required: [true, "MIME type is required"],
      trim: true,
    },

    format: {
      type: String,
      default: null,
      trim: true,
      lowercase: true,
    },

    fileSize: {
      type: Number,
      required: [true, "File size is required"],
      min: 1,
    },

    durationSec: {
      type: Number,
      default: null,
      min: 0,
    },

    status: {
      type: String,
      enum: ["active", "archived"],
      default: "active",
      index: true,
    },

    usageCount: {
      type: Number,
      default: 0,
      min: 0,
    },

    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for duplicate detection, library filtering, search, and pagination
musicAssetSchema.index({ status: 1, category: 1, createdAt: -1 });
musicAssetSchema.index({ status: 1, createdAt: -1 });
musicAssetSchema.index({ title: "text", originalName: "text", category: "text" });

const MusicAsset = mongoose.model("MusicAsset", musicAssetSchema);

export default MusicAsset;
