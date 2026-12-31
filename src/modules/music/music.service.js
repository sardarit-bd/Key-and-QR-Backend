import crypto from "crypto";
import path from "path";
import mongoose from "mongoose";
import cloudinary from "../../config/cloudinary.js";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import logger from "../../utils/logger.js";
import Quote from "../quote/quote.model.js";
import musicRepository from "./music.repository.js";

const MAX_AUDIO_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_AUDIO_EXTENSIONS = new Set([".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"]);
const MUSIC_CLOUDINARY_FOLDER = "music-library";

// In-flight SHA-256 deduplication map: prevents concurrent identical uploads from hitting Cloudinary twice
const inFlightUploadsByHash = new Map();

const validateObjectId = (id) => {
  if (!id || !mongoose.Types.ObjectId.isValid(id)) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid music asset ID");
  }
};

const validateAudioFile = (file) => {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "Audio file is required");
  }

  const fileSize = file.size || file.buffer.length;
  if (fileSize > MAX_AUDIO_SIZE_BYTES) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Audio file exceeds the 10 MB maximum size limit"
    );
  }

  const ext = path.extname(file.originalname || "").toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();
  const isAudioMime = mime.startsWith("audio/");
  const isAllowedExt = ALLOWED_AUDIO_EXTENSIONS.has(ext);

  if (!isAudioMime || !isAllowedExt) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Only valid audio files (MP3, WAV, AAC, M4A, OGG, FLAC) are allowed"
    );
  }

  return {
    ext: ext.replace(/^\./, ""),
    fileSize,
    mimeType: mime,
  };
};

const computeSha256 = (buffer) =>
  crypto.createHash("sha256").update(buffer).digest("hex");

const uploadBufferToCloudinary = (buffer, originalName) => {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: MUSIC_CLOUDINARY_FOLDER,
        resource_type: "video",
        use_filename: false,
      },
      (error, result) => {
        if (error) return reject(error);
        if (!result || !result.secure_url || !result.public_id) {
          return reject(new Error("Invalid response from Cloudinary audio upload"));
        }
        resolve(result);
      }
    );
    uploadStream.end(buffer);
  });
};

const destroyCloudinaryAudio = async (publicId, resourceType = "video") => {
  return cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType || "video",
  });
};

const buildQuoteReferenceFilter = (asset) => {
  const conditions = [
    { musicAssetIds: asset._id },
    { "editorData.desktop.elements.audioData.musicAssetId": asset._id.toString() },
    { "editorData.mobile.elements.audioData.musicAssetId": asset._id.toString() },
    { "editorData.elements.audioData.musicAssetId": asset._id.toString() },
  ];

  if (asset.url) {
    conditions.push(
      { "editorData.desktop.elements.audioData.source": asset.url },
      { "editorData.mobile.elements.audioData.source": asset.url },
      { "editorData.elements.audioData.source": asset.url }
    );
  }

  return { $or: conditions };
};

/**
 * Count how many Quote documents currently reference this MusicAsset
 * (supports both Quote.musicAssetIds ObjectId array and embedded editorData references).
 */
const countReferencingQuotes = async (asset) => {
  return Quote.countDocuments(buildQuoteReferenceFilter(asset));
};

/**
 * Return paginated lightweight Quote summaries referencing a MusicAsset.
 * Never returns full editorData documents.
 */
const getMusicUsage = async (id, { page = 1, limit = 10 } = {}) => {
  validateObjectId(id);
  const asset = await musicRepository.findById(id);
  if (!asset) {
    throw new AppError(httpStatus.NOT_FOUND, "Music asset not found");
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 10));
  const skip = (safePage - 1) * safeLimit;

  const filter = buildQuoteReferenceFilter(asset);
  const [quotes, total] = await Promise.all([
    Quote.find(filter)
      .select("_id text author category isActive updatedAt createdAt")
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    Quote.countDocuments(filter),
  ]);

  const formattedQuotes = quotes.map((q) => {
    const rawText = (q.text || "").trim();
    const label = rawText
      ? rawText.length > 90
        ? `${rawText.slice(0, 90)}...`
        : rawText
      : "Visual Quote";
    return {
      _id: q._id,
      label,
      author: q.author || "MyInspireTag",
      category: q.category || null,
      isActive: q.isActive !== false,
      updatedAt: q.updatedAt || q.createdAt || null,
    };
  });

  return {
    meta: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit) || 1,
    },
    data: {
      asset: {
        _id: asset._id,
        title: asset.title,
        status: asset.status,
        usageCount: asset.usageCount || 0,
      },
      quotes: formattedQuotes,
    },
  };
};

/**
 * Upload a new audio file to the centralized Music Library.
 * - Validates audio MIME, extension, and 10 MB limit.
 * - Computes SHA-256 before uploading; returns existing asset on duplicate.
 * - Cleans up Cloudinary upload if MongoDB persistence fails.
 */
const uploadMusic = async ({ file, body = {}, userId }) => {
  const { ext, fileSize, mimeType } = validateAudioFile(file);

  const fileHash = computeSha256(file.buffer);

  // 1. Duplicate detection BEFORE uploading to Cloudinary
  const existing = await musicRepository.findByHash(fileHash);
  if (existing) {
    logger.info(`[MusicLibrary] Duplicate upload skipped (existing asset ${existing._id})`);
    return {
      asset: existing,
      duplicate: true,
    };
  }

  // 1.5 Concurrent identical-file guard: await in-flight upload with the same SHA-256
  if (inFlightUploadsByHash.has(fileHash)) {
    const firstResult = await inFlightUploadsByHash.get(fileHash);
    logger.info(`[MusicLibrary] Concurrent duplicate upload coalesced (asset ${firstResult.asset?._id})`);
    return {
      asset: firstResult.asset,
      duplicate: true,
    };
  }

  const uploadPromise = (async () => {
    // 2. Upload to Cloudinary under dedicated music-library folder
    let uploaded;
    try {
      uploaded = await uploadBufferToCloudinary(file.buffer, file.originalname);
    } catch (cloudErr) {
      logger.error(`[MusicLibrary] Cloudinary upload failed: ${cloudErr.message}`);
      throw new AppError(
        502,
        "Failed to upload audio file to cloud storage. Please try again."
      );
    }

    const defaultTitle =
      path.basename(file.originalname || "Untitled Track", path.extname(file.originalname || "")).trim() ||
      "Untitled Track";
    const title = body.title && String(body.title).trim() ? String(body.title).trim() : defaultTitle;
    const category = body.category && String(body.category).trim() ? String(body.category).trim() : null;

    const durationSec =
      typeof uploaded.duration === "number" && Number.isFinite(uploaded.duration) && uploaded.duration >= 0
        ? Math.round(uploaded.duration * 100) / 100
        : null;

    // 3. Persist metadata in MongoDB; clean up Cloudinary on any DB failure
    try {
      const created = await musicRepository.create({
        title,
        category,
        url: uploaded.secure_url,
        publicId: uploaded.public_id,
        storageProvider: "cloudinary",
        resourceType: uploaded.resource_type || "video",
        fileHash,
        originalName: file.originalname || `${title}.${ext}`,
        mimeType,
        format: uploaded.format || ext || null,
        fileSize,
        durationSec,
        status: "active",
        usageCount: 0,
        uploadedBy: userId,
      });

      const populated = (await musicRepository.findById(created._id)) || created;
      logger.info(`[MusicLibrary] Uploaded new MusicAsset ${created._id}`);
      return {
        asset: populated,
        duplicate: false,
      };
    } catch (dbErr) {
      // Clean up orphaned Cloudinary file immediately
      try {
        await destroyCloudinaryAudio(uploaded.public_id, uploaded.resource_type || "video");
        logger.warn(`[MusicLibrary] Cleaned up Cloudinary asset ${uploaded.public_id} after DB error`);
      } catch (cleanupErr) {
        logger.error(`[MusicLibrary] Failed to clean up Cloudinary asset ${uploaded.public_id}: ${cleanupErr.message}`);
      }

      // Handle concurrent duplicate upload race (E11000 on fileHash)
      if (dbErr?.code === 11000 && dbErr?.keyPattern?.fileHash) {
        const racedExisting = await musicRepository.findByHash(fileHash);
        if (racedExisting) {
          return {
            asset: racedExisting,
            duplicate: true,
          };
        }
      }

      logger.error(`[MusicLibrary] Database persistence failed: ${dbErr.message}`);
      throw new AppError(
        httpStatus.INTERNAL_SERVER_ERROR,
        "Failed to save music metadata. The uploaded file was rolled back."
      );
    }
  })();

  inFlightUploadsByHash.set(fileHash, uploadPromise);
  try {
    return await uploadPromise;
  } finally {
    inFlightUploadsByHash.delete(fileHash);
  }
};

const getAllMusic = async (query = {}) => {
  return musicRepository.findAllPaginated({
    page: query.page,
    limit: query.limit,
    search: query.search,
    category: query.category,
    status: query.status || "active",
  });
};

const getMusicById = async (id) => {
  validateObjectId(id);
  const asset = await musicRepository.findById(id);
  if (!asset) {
    throw new AppError(httpStatus.NOT_FOUND, "Music asset not found");
  }

  const referencedQuoteCount = await countReferencingQuotes(asset);
  return {
    ...asset,
    usage: {
      usageCount: asset.usageCount || 0,
      referencedQuoteCount,
      inUse: (asset.usageCount || 0) > 0 || referencedQuoteCount > 0,
    },
  };
};

const updateMusic = async (id, payload = {}) => {
  validateObjectId(id);
  const existing = await musicRepository.findById(id);
  if (!existing) {
    throw new AppError(httpStatus.NOT_FOUND, "Music asset not found");
  }

  const updateData = {};
  if (payload.title !== undefined) {
    updateData.title = String(payload.title).trim();
  }
  if (payload.category !== undefined) {
    updateData.category =
      payload.category && String(payload.category).trim()
        ? String(payload.category).trim()
        : null;
  }

  return musicRepository.updateById(id, updateData);
};

const toggleArchiveMusic = async (id, archived) => {
  validateObjectId(id);
  const existing = await musicRepository.findById(id);
  if (!existing) {
    throw new AppError(httpStatus.NOT_FOUND, "Music asset not found");
  }

  const nextStatus =
    typeof archived === "boolean"
      ? archived
        ? "archived"
        : "active"
      : existing.status === "archived"
        ? "active"
        : "archived";

  return musicRepository.updateById(id, { status: nextStatus });
};

/**
 * Safe Deletion:
 * 1. Check both usageCount and actual Quote references; return 409 if used.
 * 2. Delete from Cloudinary first; if Cloudinary fails, keep DB record intact.
 * 3. Delete DB record only after Cloudinary confirms deletion.
 */
const deleteMusic = async (id) => {
  validateObjectId(id);
  const asset = await musicRepository.findById(id);
  if (!asset) {
    throw new AppError(httpStatus.NOT_FOUND, "Music asset not found");
  }

  const referencedQuoteCount = await countReferencingQuotes(asset);
  if ((asset.usageCount || 0) > 0 || referencedQuoteCount > 0) {
    throw new AppError(
      httpStatus.CONFLICT,
      `Cannot delete "${asset.title}" because it is currently referenced by ${Math.max(
        asset.usageCount || 0,
        referencedQuoteCount
      )} quote(s). Archive it instead to hide it from new quotes while preserving existing playback.`
    );
  }

  // Delete from Cloudinary FIRST so we never lose DB reference if storage deletion fails
  try {
    const destroyRes = await destroyCloudinaryAudio(
      asset.publicId,
      asset.resourceType || "video"
    );
    const resultStatus = destroyRes?.result;
    if (resultStatus !== "ok" && resultStatus !== "not found") {
      throw new Error(`Unexpected Cloudinary destroy result: ${resultStatus || "unknown"}`);
    }
  } catch (cloudErr) {
    logger.error(`[MusicLibrary] Cloudinary deletion failed for ${asset.publicId}: ${cloudErr.message}`);
    throw new AppError(
      502,
      "Failed to delete audio file from cloud storage. The music asset record was preserved."
    );
  }

  await musicRepository.deleteById(id);
  logger.info(`[MusicLibrary] Safely deleted unused MusicAsset ${id} (${asset.publicId})`);
  return { deletedId: id, publicId: asset.publicId };
};

export default {
  MAX_AUDIO_SIZE_BYTES,
  validateAudioFile,
  computeSha256,
  uploadMusic,
  getAllMusic,
  getMusicById,
  getMusicUsage,
  updateMusic,
  toggleArchiveMusic,
  deleteMusic,
};
