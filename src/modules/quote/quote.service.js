import mongoose from "mongoose";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import quoteRepository from "./quote.repository.js";
import Quote from "./quote.model.js";
import MusicAsset from "../music/music.model.js";
import cloudinary from "../../config/cloudinary.js";
import logger from "../../utils/logger.js";

/**
 * Extract unique, validated MusicAsset ObjectId strings from Desktop, Mobile,
 * and root audio structures inside Quote.editorData.
 * Legacy audio elements without musicAssetId remain untouched and valid.
 */
const extractMusicAssetIdsFromEditorData = (editorData) => {
  if (!editorData || typeof editorData !== "object") {
    return [];
  }

  const rawIds = [];

  const collectFromElements = (elements) => {
    if (!Array.isArray(elements)) return;
    for (const el of elements) {
      if (
        el?.type === "audio" &&
        el?.audioData?.musicAssetId !== undefined &&
        el?.audioData?.musicAssetId !== null &&
        el?.audioData?.musicAssetId !== ""
      ) {
        rawIds.push(el.audioData.musicAssetId);
      }
    }
  };

  collectFromElements(editorData.desktop?.elements);
  collectFromElements(editorData.mobile?.elements);
  collectFromElements(editorData.elements);

  for (const audioObj of [editorData.desktop?.audio, editorData.mobile?.audio, editorData.audio]) {
    if (
      audioObj &&
      typeof audioObj === "object" &&
      audioObj.musicAssetId !== undefined &&
      audioObj.musicAssetId !== null &&
      audioObj.musicAssetId !== ""
    ) {
      rawIds.push(audioObj.musicAssetId);
    }
  }

  const uniqueIds = new Set();
  for (const rawId of rawIds) {
    const strId = String(rawId).trim();
    if (!mongoose.Types.ObjectId.isValid(strId)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Invalid musicAssetId reference: "${strId}"`
      );
    }
    uniqueIds.add(strId);
  }

  return Array.from(uniqueIds);
};

/**
 * Validate all extracted MusicAsset IDs exist in MongoDB, prevent newly assigning
 * archived assets (while preserving archived assets already referenced by an existing Quote),
 * and backfill missing audioData.source from MusicAsset.url while preserving all existing fields.
 */
const validateAndResolveMusicAssets = async (editorData, existingMusicAssetIds = []) => {
  const uniqueIdStrings = extractMusicAssetIdsFromEditorData(editorData);
  if (uniqueIdStrings.length === 0) {
    return [];
  }

  const foundAssets = await MusicAsset.find({ _id: { $in: uniqueIdStrings } })
    .select("_id url title status")
    .lean();

  if (foundAssets.length !== uniqueIdStrings.length) {
    const foundSet = new Set(foundAssets.map((a) => a._id.toString()));
    const missing = uniqueIdStrings.filter((id) => !foundSet.has(id));
    throw new AppError(
      httpStatus.BAD_REQUEST,
      `Referenced music asset(s) not found: ${missing.join(", ")}`
    );
  }

  const existingSet = new Set(
    (existingMusicAssetIds || []).filter(Boolean).map((id) => id.toString())
  );

  for (const asset of foundAssets) {
    if (asset.status === "archived" && !existingSet.has(asset._id.toString())) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        `Archived music asset "${asset.title}" cannot be assigned to new quotes`
      );
    }
  }

  const assetMap = new Map(foundAssets.map((a) => [a._id.toString(), a]));

  // Preserve all existing audioData fields; only populate source/title if missing
  const enrichElements = (elements) => {
    if (!Array.isArray(elements)) return;
    for (const el of elements) {
      if (el?.type === "audio" && el?.audioData?.musicAssetId) {
        const asset = assetMap.get(String(el.audioData.musicAssetId).trim());
        if (asset) {
          if (!el.audioData.source) el.audioData.source = asset.url;
          if (!el.audioData.title && asset.title) el.audioData.title = asset.title;
        }
      }
    }
  };

  enrichElements(editorData.desktop?.elements);
  enrichElements(editorData.mobile?.elements);
  enrichElements(editorData.elements);

  return uniqueIdStrings.map((id) => new mongoose.Types.ObjectId(id));
};

/**
 * Authoritatively recalculate MusicAsset.usageCount from distinct Quote documents
 * referencing each asset via Quote.musicAssetIds.
 *
 * Immune to repeated saves, duplicate Desktop/Mobile references, and concurrent
 * $inc(+1)/$inc(-1) drift.
 */
const reconcileMusicAssetUsageCounts = async (assetIds = []) => {
  const uniqueIds = Array.from(
    new Set(
      (assetIds || [])
        .filter(Boolean)
        .map((id) => id.toString())
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    )
  );

  if (uniqueIds.length === 0) return;

  await Promise.all(
    uniqueIds.map(async (idStr) => {
      try {
        const objectId = new mongoose.Types.ObjectId(idStr);
        const actualCount = await Quote.countDocuments({ musicAssetIds: objectId });
        await MusicAsset.updateOne(
          { _id: objectId },
          { $set: { usageCount: actualCount } }
        );
      } catch (err) {
        logger.warn(`[MusicUsageSync] Failed to reconcile usageCount for ${idStr}: ${err.message}`);
      }
    })
  );
};

/**
 * Upload image to cloudinary
 */
const uploadImageToCloudinary = async (file) => {
  if (!file) return null;

  const result = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: "quotes" },
      (error, result) => {
        if (error) reject(error);
        else resolve(result);
      }
    );

    stream.end(file.buffer);
  });

  return {
    public_id: result.public_id,
    url: result.secure_url,
  };
};

/**
 * Create Quote
 */
const createQuote = async (payload, imageFile) => {
  let image = null;

  // Validate referenced MusicAssets BEFORE uploading image or writing Quote
  const musicAssetIds = await validateAndResolveMusicAssets(payload.editorData);

  if (imageFile) {
    image = await uploadImageToCloudinary(imageFile);
  }

  const data = {
    ...payload,
    musicAssetIds,
    image,
  };

  const created = await quoteRepository.createQuote(data);

  if (musicAssetIds.length > 0) {
    await reconcileMusicAssetUsageCounts(musicAssetIds);
  }

  return created;
};

/**
 * Get all quotes (with filters)
 */
const getAllQuotes = async ({
  page,
  limit,
  search,
  category,
  isActive,
  allowReuse,
  isPersonalGift = false,
}) => {
  return quoteRepository.getAllQuotes({
    page,
    limit,
    search,
    category,
    isActive,
    allowReuse,
    isPersonalGift,
  });
};

/**
 * Get single quote
 */
const getQuoteById = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  return quote;
};

/**
 * Get sanitized public quote by ID (no auth required)
 */
const getPublicQuoteById = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote || quote.isActive === false || quote.isPersonalGift === true || quote.isGift === true) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found or inactive");
  }

  return {
    _id: quote._id,
    text: quote.text || "",
    author: quote.author || "MyInspireTag",
    category: quote.category || "faith",
    description: quote.description || null,
    renderedImages: quote.renderedImages || null,
    image: quote.image?.url || (typeof quote.image === "string" ? quote.image : null),
    theme: quote.theme || null,
    editorData: quote.editorData || null,
  };
};

/**
 * Get sanitized quotes for public/consumer inspiration exploration
 */
const getExploreQuotes = async ({ page = 1, limit = 12, search = "", category = null, sort = "newest" }) => {
  const result = await quoteRepository.getAllQuotes({
    page,
    limit,
    search,
    category,
    isActive: true,
    isPersonalGift: false,
  });

  let quotes = result.data.map((quote) => ({
    _id: quote._id,
    text: quote.text || "",
    author: quote.author || "MyInspireTag",
    category: quote.category || "motivation",
    description: quote.description || null,
    renderedImages: quote.renderedImages || null,
    image: quote.image?.url || (typeof quote.image === "string" ? quote.image : null),
    theme: quote.theme || null,
    editorData: quote.editorData || null,
    allowReuse: quote.allowReuse,
    createdAt: quote.createdAt,
  }));

  if (sort === "oldest") {
    quotes.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  } else if (sort === "alphabetical") {
    quotes.sort((a, b) => (a.text || "").localeCompare(b.text || ""));
  }

  return {
    meta: result.meta,
    data: quotes,
  };
};

/**
 * Update Quote
 */
const updateQuote = async (id, payload, imageFile) => {
  const existingQuote = await quoteRepository.findById(id);

  if (!existingQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  let image = existingQuote.image || null;

  const removeImage = payload.removeImage === "true" || payload.removeImage === true;

  delete payload.removeImage;

  if (imageFile) {
    // Case 1: New image uploaded - replace existing
    if (existingQuote.image?.public_id) {
      try {
        await cloudinary.uploader.destroy(existingQuote.image.public_id);
        console.log("✅ Old image deleted from Cloudinary");
      } catch (err) {
        console.error("Failed to delete old image:", err.message);
      }
    }
    image = await uploadImageToCloudinary(imageFile);
    console.log("✅ New image uploaded to Cloudinary");
  }
  else if (removeImage) {
    // Case 2: User wants to remove image (no new image)
    if (existingQuote.image?.public_id) {
      try {
        await cloudinary.uploader.destroy(existingQuote.image.public_id);
        console.log("✅ Image removed from Cloudinary");
      } catch (err) {
        console.error("Failed to delete image:", err.message);
      }
    }
    image = null;
    console.log("✅ Image removed from quote");
  }

  const previousMusicAssetIds = Array.isArray(existingQuote.musicAssetIds)
    ? existingQuote.musicAssetIds.map((mId) => mId.toString())
    : [];

  // Validate referenced MusicAssets if editorData is included in update payload
  const hasEditorDataUpdate = Object.prototype.hasOwnProperty.call(payload, "editorData");
  let nextMusicAssetIds = null;
  if (hasEditorDataUpdate) {
    nextMusicAssetIds = await validateAndResolveMusicAssets(
      payload.editorData,
      previousMusicAssetIds
    );
  }

  // Clean up payload - allow empty strings for text and author, remove undefined
  const cleanedPayload = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined && value !== null) {
      if (value === "" && key !== "text" && key !== "author") {
        continue;
      }
      cleanedPayload[key] = value;
    }
  }

  if (hasEditorDataUpdate) {
    cleanedPayload.editorData = payload.editorData;
    cleanedPayload.musicAssetIds = nextMusicAssetIds;
  }

  const updatedData = {
    ...cleanedPayload,
    image,
  };

  const result = await quoteRepository.updateQuote(id, updatedData);
  console.log("✅ Quote updated successfully:", result._id);

  // Authoritatively reconcile usageCount for all previously & newly referenced MusicAssets
  if (hasEditorDataUpdate) {
    const affectedIds = [
      ...previousMusicAssetIds,
      ...(nextMusicAssetIds || []).map((mId) => mId.toString()),
    ];
    if (affectedIds.length > 0) {
      await reconcileMusicAssetUsageCounts(affectedIds);
    }
  }

  // Clean up superseded rendered Cloudinary images after successful DB update
  if (payload.renderedImages) {
    const oldDesktopId = existingQuote.renderedImages?.desktop?.publicId;
    const newDesktopId = payload.renderedImages?.desktop?.publicId;
    if (oldDesktopId && oldDesktopId !== newDesktopId) {
      try {
        await cloudinary.uploader.destroy(oldDesktopId);
        console.log("✅ Old rendered desktop image deleted from Cloudinary");
      } catch (err) {
        console.warn("Failed to delete old rendered desktop image:", err.message);
      }
    }

    const oldMobileId = existingQuote.renderedImages?.mobile?.publicId;
    const newMobileId = payload.renderedImages?.mobile?.publicId;
    if (oldMobileId && oldMobileId !== newMobileId) {
      try {
        await cloudinary.uploader.destroy(oldMobileId);
        console.log("✅ Old rendered mobile image deleted from Cloudinary");
      } catch (err) {
        console.warn("Failed to delete old rendered mobile image:", err.message);
      }
    }
  }

  return result;
};

/**  Delete Quote  */
const deleteQuote = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  // delete image if exists
  if (quote.image?.public_id) {
    try {
      await cloudinary.uploader.destroy(quote.image.public_id);
    } catch (err) {
      console.error("Failed to delete image:", err.message);
    }
  }

  // delete rendered images if exist
  if (quote.renderedImages?.desktop?.publicId) {
    try {
      await cloudinary.uploader.destroy(quote.renderedImages.desktop.publicId);
    } catch (err) {
      console.warn("Failed to delete rendered desktop image:", err.message);
    }
  }
  if (quote.renderedImages?.mobile?.publicId) {
    try {
      await cloudinary.uploader.destroy(quote.renderedImages.mobile.publicId);
    } catch (err) {
      console.warn("Failed to delete rendered mobile image:", err.message);
    }
  }

  const affectedMusicIds = Array.isArray(quote.musicAssetIds)
    ? quote.musicAssetIds.map((mId) => mId.toString())
    : [];

  const deleted = await quoteRepository.deleteQuote(id);

  if (affectedMusicIds.length > 0) {
    await reconcileMusicAssetUsageCounts(affectedMusicIds);
  }

  return deleted;
};

/**
 Toggle active
 */
const toggleQuoteActive = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  return quoteRepository.toggleActive(id);
};

/**
 Toggle hero quote (First Reveal)
 */
const toggleQuoteHero = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  return quoteRepository.toggleHero(id);
};

/**
 Get random quote
 */
const getRandomQuote = async (category = null) => {
  return quoteRepository.getRandomQuoteByCategory(category);
};

export default {
  createQuote,
  getAllQuotes,
  getQuoteById,
  getPublicQuoteById,
  getExploreQuotes,
  updateQuote,
  deleteQuote,
  toggleQuoteActive,
  toggleQuoteHero,
  getRandomQuote,
  extractMusicAssetIdsFromEditorData,
  reconcileMusicAssetUsageCounts,
};