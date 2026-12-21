import crypto from "crypto";
import mongoose from "mongoose";
import { ZipArchive } from "archiver";
import QRCode from "qrcode";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import tagRepository from "./tag.repository.js";
import logger from "../../utils/logger.js";
import Tag from "./tag.model.js";
import TagBatch from "./tagBatch.model.js";
import QuoteAssignment from "../quoteAssignment/quoteAssignment.model.js";
import PendingQuote from "../../models/pendingQuote.model.js";
import env from "../../config/env.js";

import User from "../../models/user.model.js";

// ================================
// EXISTING FUNCTIONS
// ================================

const createTag = async (payload) => {
  // Validate tag code format
  if (!payload.tagCode || payload.tagCode.length < 3) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Tag code must be at least 3 characters"
    );
  }

  const existing = await tagRepository.findByTagCode(payload.tagCode);
  if (existing) {
    throw new AppError(httpStatus.CONFLICT, "Tag code already exists");
  }

  return tagRepository.createTag({
    ...payload,
    owner: null,
    isActivated: false,
    isActive: true,
  });
};

const getAllTags = async (query) => {
  return tagRepository.getAllTags(query);
};

const getTagByCode = async (tagCode) => {
  const tag = await tagRepository.findByTagCode(tagCode);

  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found");
  }

  return tag;
};

const updateTag = async (id, payload) => {
  const tag = await tagRepository.findById(id);

  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found");
  }

  return tagRepository.updateTag(id, payload);
};

const deleteTag = async (id) => {
  const tag = await tagRepository.findById(id);

  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found");
  }

  // Guardrail: Assigned or activated tags cannot be hard-deleted to preserve relational integrity
  if (tag.isActivated || tag.owner || tag.assignedOrderId) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Assigned or activated tags cannot be deleted. You can disable them instead."
    );
  }

  const isAssigned = await tagRepository.isTagAssignedToActiveOrder(tag._id);
  if (isAssigned) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "This tag is linked to an active order and cannot be deleted. You can disable it instead."
    );
  }

  return tagRepository.deleteTagById(id);
};

/**
 * BULK DELETE TAGS
 * Safely deletes multiple tags, protecting claimed, activated, or order-assigned tags
 */
const bulkDeleteTags = async (tagIds) => {
  if (!Array.isArray(tagIds) || tagIds.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "tagIds array is required");
  }

  if (tagIds.length > 5000) {
    throw new AppError(httpStatus.BAD_REQUEST, "Cannot delete more than 5,000 tags in one operation");
  }

  // Fetch all tags requested
  const tags = await Tag.find({ _id: { $in: tagIds } });
  const foundMap = new Map(tags.map((t) => [t._id.toString(), t]));

  // Check active order assignments in bulk
  const assignedTagIdsSet = new Set(
    (await tagRepository.getAssignedTagIdsFromActiveOrders()).map((id) => id.toString())
  );

  const eligibleIds = [];
  const failures = [];

  for (const id of tagIds) {
    const idStr = id.toString();
    const tag = foundMap.get(idStr);

    if (!tag) {
      failures.push({ tagId: idStr, tagCode: null, reason: "Tag not found" });
      continue;
    }

    if (tag.isActivated) {
      failures.push({ tagId: idStr, tagCode: tag.tagCode, reason: "Tag is already activated" });
      continue;
    }

    if (tag.owner) {
      failures.push({ tagId: idStr, tagCode: tag.tagCode, reason: "Tag is assigned to a user" });
      continue;
    }

    if (tag.assignedOrderId || assignedTagIdsSet.has(idStr)) {
      failures.push({ tagId: idStr, tagCode: tag.tagCode, reason: "Tag is linked to an order" });
      continue;
    }

    eligibleIds.push(tag._id);
  }

  let deletedCount = 0;
  if (eligibleIds.length > 0) {
    const deleteResult = await Tag.deleteMany({ _id: { $in: eligibleIds } });
    deletedCount = deleteResult.deletedCount || eligibleIds.length;
  }

  logger.info(`Bulk delete tags: requested=${tagIds.length}, deleted=${deletedCount}, failed=${failures.length}`);

  return {
    requested: tagIds.length,
    deleted: deletedCount,
    failed: failures.length,
    failures,
  };
};

const normalizeTagCodeInput = (rawInput = "") => {
  if (!rawInput || typeof rawInput !== "string") return "";
  const trimmed = rawInput.trim();
  const urlMatch = trimmed.match(/\/(?:t|tag)\/([^/?#]+)/i);
  if (urlMatch) {
    return decodeURIComponent(urlMatch[1]).trim();
  }
  return trimmed;
};

/**
 * Connect an existing physical MyInspireTag to an authenticated user's account.
 * Preserves all existing Collection (Favorite) and Reveal History (ScanHistory) data.
 * Strictly prevents unauthorized ownership takeover of tags owned by another user.
 */
const connectTagToAccount = async (rawTagCode, userId) => {
  const tagCode = normalizeTagCodeInput(rawTagCode);
  if (!tagCode) {
    throw new AppError(httpStatus.BAD_REQUEST, "Please enter a valid physical tag code");
  }

  const tag = await tagRepository.findByTagCode(tagCode);
  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Physical tag not found. Please check your tag code.");
  }

  if (!tag.isActive) {
    throw new AppError(httpStatus.BAD_REQUEST, "This physical tag is currently disabled.");
  }

  // Strict ownership guard: never allow unauthorized takeover
  if (tag.owner && tag.owner.toString() !== userId.toString()) {
    throw new AppError(
      httpStatus.CONFLICT,
      "This physical tag is already linked to another account."
    );
  }

  // Idempotent if already linked to the same user
  if (tag.owner && tag.owner.toString() === userId.toString()) {
    return {
      tag,
      alreadyLinked: true,
    };
  }

  const user = await User.findById(userId).select("isPremium subscriptionTier").lean();
  const isSubscriber = Boolean(user?.isPremium || user?.subscriptionTier === "subscriber");

  const updatedTag = await tagRepository.updateTag(tag._id, {
    owner: userId,
    isActivated: true,
    activatedAt: tag.activatedAt || new Date(),
    ...(isSubscriber ? { subscriptionType: "subscriber" } : {}),
  });

  return {
    tag: updatedTag,
    alreadyLinked: false,
  };
};

const activateTag = async (tagCode, userId) => {
  const tag = await tagRepository.findByTagCode(tagCode);

  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found");
  }

  if (tag.owner && tag.owner.toString() !== userId.toString()) {
    throw new AppError(httpStatus.BAD_REQUEST, "This tag is already claimed by another account");
  }

  if (!tag.isActive) {
    throw new AppError(httpStatus.BAD_REQUEST, "Tag is disabled");
  }

  if (tag.isActivated && tag.owner) {
    throw new AppError(httpStatus.CONFLICT, "Tag already activated");
  }

  const user = await User.findById(userId).lean();
  const isSubscriber = Boolean(user?.isPremium || user?.subscriptionTier === "subscriber");

  return tagRepository.updateTag(tag._id, {
    owner: userId,
    isActivated: true,
    activatedAt: new Date(),
    ...(isSubscriber ? { subscriptionType: "subscriber" } : {}),
  });
};

const getUnusedTag = async () => {
  const tag = await tagRepository.findUnusedTagStrict();

  if (!tag) {
    return null;
  }

  return tag;
};

const setPersonalMessage = async (tagCode, userId, message) => {
  const tag = await tagRepository.findByTagCode(tagCode);

  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found");
  }

  // Check if user owns the tag
  if (!tag.owner || tag.owner.toString() !== userId) {
    throw new AppError(httpStatus.FORBIDDEN, "You don't own this tag");
  }

  // Validate message length
  if (message && message.length > 500) {
    throw new AppError(httpStatus.BAD_REQUEST, "Personal message cannot exceed 500 characters");
  }

  const updated = await tagRepository.updateTag(tag._id, {
    personalMessage: message || null,
  });

  return {
    personalMessage: updated.personalMessage,
    tagCode: updated.tagCode,
  };
};

const getPersonalMessage = async (tagCode) => {
  const tag = await tagRepository.findByTagCode(tagCode);

  if (!tag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found");
  }

  return {
    hasPersonalMessage: !!tag.personalMessage,
    personalMessage: tag.personalMessage,
    tagCode: tag.tagCode,
  };
};

const getMyTags = async (userId) => {
  return tagRepository.findTagsByOwner(userId);
};

// ================================
// NEW FUNCTIONS FROM IMPROVEMENTS
// ================================

/**
 * SEC-04 Cryptographically Secure Crockford Base32 Alphabet
 * 32 characters (2^5 = 32), excluding visually ambiguous characters (0, 1, I, O, L).
 * Exactly 32 characters ensures 256 % 32 = 0 (ZERO modulo bias across byte values 0..255).
 */
const CROCKFORD_BASE32_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/**
 * GENERATE SINGLE SECURE TAG CODE
 * Generates 20 random Crockford Base32 characters formatted into 4 groups of 5:
 * Total entropy: 20 characters * 5 bits/character = 100 bits of pure cryptographic entropy (>= 96 bits).
 * Zero modulo bias: 256 % 32 = 0.
 */
const generateSecureTagCode = (cleanPrefix = "TAG") => {
  const randomBytes = crypto.randomBytes(20);
  let chars = "";
  for (let i = 0; i < 20; i++) {
    chars += CROCKFORD_BASE32_ALPHABET[randomBytes[i] % 32];
  }
  return `${cleanPrefix}-${chars.slice(0, 5)}-${chars.slice(5, 10)}-${chars.slice(10, 15)}-${chars.slice(15, 20)}`;
};

/**
 * GENERATE TAG CODES
 * Helper for bulk tag generation using cryptographically secure random bytes
 */
const generateTagCodes = (prefix = "TAG", count = 1) => {
  const cleanPrefix = (prefix || "TAG").trim().toUpperCase();
  const codeSet = new Set();
  const maxAttempts = count * 10;
  let attempts = 0;

  while (codeSet.size < count && attempts < maxAttempts) {
    attempts++;
    const code = generateSecureTagCode(cleanPrefix);
    codeSet.add(code);
  }

  if (codeSet.size < count) {
    throw new AppError(
      httpStatus.INTERNAL_SERVER_ERROR,
      "Failed to generate sufficient unique tag codes"
    );
  }

  return Array.from(codeSet);
};

/**
 * BULK CREATE TAGS - Admin Feature
 * Implements SEC-04 exact quantity guarantee with multi-round replenishment and batch tracking
 */
const bulkCreateTags = async (count, prefix = "TAG", adminUserId = null, batchType = "production") => {
  if (count < 1 || count > 5000) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Count must be between 1 and 5,000"
    );
  }

  const cleanPrefix = (prefix || "TAG").trim().toUpperCase();
  const validBatchType = batchType === "testing" ? "testing" : "production";
  const dateStr = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
  const randomSuffix = crypto.randomBytes(4).toString("hex").toUpperCase();
  const batchId = `BATCH-${dateStr}-${randomSuffix}`;

  // Create initial batch tracking record in pending/processing state
  let tagBatch;
  try {
    tagBatch = await TagBatch.create({
      batchId,
      prefix: cleanPrefix,
      requestedQuantity: count,
      createdQuantity: 0,
      status: "processing",
      batchType: validBatchType,
      createdBy: adminUserId || null,
    });
  } catch (err) {
    logger.error("Failed to create TagBatch record:", err);
    throw new AppError(httpStatus.INTERNAL_SERVER_ERROR, "Failed to initialize batch tracking");
  }

  let totalCreated = 0;
  const MAX_RETRY_ROUNDS = 5;
  let rounds = 0;

  try {
    while (totalCreated < count && rounds < MAX_RETRY_ROUNDS) {
      rounds++;
      const needed = count - totalCreated;
      const candidates = generateTagCodes(cleanPrefix, needed);

      // Pre-filter against existing codes in MongoDB
      const existing = await Tag.find({ tagCode: { $in: candidates } }).select("tagCode").lean();
      const existingCodeSet = new Set(existing.map((t) => t.tagCode));
      const freshCandidates = candidates.filter((code) => !existingCodeSet.has(code));

      if (freshCandidates.length > 0) {
        const insertResult = await tagRepository.bulkCreateTags(freshCandidates, 250, batchId);
        totalCreated += insertResult.success.length;
      }
    }

    if (totalCreated < count) {
      tagBatch.status = "failed";
      tagBatch.createdQuantity = totalCreated;
      tagBatch.errorMessage = `Could not reach exact requested quantity ${count}. Inserted ${totalCreated} tags before retry exhaustion.`;
      await tagBatch.save();

      throw new AppError(
        httpStatus.CONFLICT,
        `Exact quantity could not be met. Created ${totalCreated} out of ${count} tags after ${rounds} retry rounds.`
      );
    }

    // Verify actual persisted count in MongoDB before marking completed
    const verifiedCount = await Tag.countDocuments({ batchId });
    if (verifiedCount < count) {
      tagBatch.status = "failed";
      tagBatch.createdQuantity = verifiedCount;
      tagBatch.errorMessage = `Database verification failed: expected ${count}, found ${verifiedCount}.`;
      await tagBatch.save();

      throw new AppError(
        httpStatus.CONFLICT,
        `Exact quantity verification failed. Persisted ${verifiedCount} out of ${count} tags.`
      );
    }

    // Success - update TagBatch record
    tagBatch.status = "completed";
    tagBatch.createdQuantity = verifiedCount;
    await tagBatch.save();

    logger.info(`✅ Successfully bulk created and verified ${verifiedCount} tags for ${batchId}`);

    return {
      batchId: tagBatch.batchId,
      total: verifiedCount,
      created: verifiedCount,
      failed: [],
      status: "completed",
    };
  } catch (error) {
    if (tagBatch && tagBatch.status !== "failed" && tagBatch.status !== "completed") {
      tagBatch.status = "failed";
      tagBatch.createdQuantity = totalCreated;
      tagBatch.errorMessage = error.message;
      await tagBatch.save().catch(() => {});
    }
    throw error;
  }
};

/**
 * GET TAG INVENTORY STATUS
 * For admin dashboard
 */
const getTagInventoryStatus = async () => {
  const status = await tagRepository.getTagAvailabilityStatus();
  
  return {
    ...status,
    alerts: {
      lowInventory: status.lowInventory,
      criticalInventory: status.criticalInventory,
      recommendedAction: status.criticalInventory 
        ? "⚠️ CRITICAL: Generate more tags immediately!"
        : status.lowInventory 
          ? "⚠️ Low inventory: Consider generating more tags"
          : "✅ Inventory is healthy",
    },
  };
};

/**
 * GET UNASSIGNED TAG COUNT
 * Quick check for order processing
 */
const getUnassignedTagCount = async () => {
  return tagRepository.countUnassignedTags();
};

/**
 * CHECK TAG AVAILABILITY FOR ORDER
 * Validate if enough tags exist for an order
 */
const checkTagAvailabilityForOrder = async (requiredQuantity) => {
  const available = await tagRepository.countUnassignedTags();
  return {
    available,
    required: requiredQuantity,
    sufficient: available >= requiredQuantity,
    shortage: Math.max(0, requiredQuantity - available),
  };
};

/**
 * GET TAG LIFECYCLE STATS
 * Track tag usage patterns
 */
const getTagLifecycleStats = async () => {
  const stats = await Tag.aggregate([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        activated: { $sum: { $cond: ["$isActivated", 1, 0] } },
        withPersonalMessage: { 
          $sum: { 
            $cond: [
              { $and: [
                { $ne: ["$personalMessage", null] },
                { $ne: ["$personalMessage", ""] }
              ]},
              1,
              0
            ]
          }
        },
        active: { $sum: { $cond: ["$isActive", 1, 0] } },
        withOwner: { $sum: { $cond: [{ $ne: ["$owner", null] }, 1, 0] } },
      }
    }
  ]);

  return stats[0] || {
    total: 0,
    activated: 0,
    withPersonalMessage: 0,
    active: 0,
    withOwner: 0,
  };
};

/**
 * GET CANONICAL PUBLIC TAG URL
 * Returns canonical public scan URL: ${clientUrl}/t/${tagCode}
 */
const getPublicTagUrl = (tagCode) => {
  let base = (env.clientUrl || "https://myinspiretag-frontend.vercel.app").replace(/\/+$/, "");
  if (env.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base)) {
    base = "https://myinspiretag-frontend.vercel.app";
  }
  return `${base}/t/${tagCode}`;
};

/**
 * GET ALL BATCHES
 * Includes real-time tag counts (available, claimed, total remaining)
 */
const getAllBatches = async (query = {}) => {
  const { page = 1, limit = 10 } = query;
  const skip = (Number(page) - 1) * Number(limit);

  const pipeline = [
    {
      $lookup: {
        from: Tag.collection.name,
        let: { bId: "$batchId" },
        pipeline: [
          { $match: { $expr: { $eq: ["$batchId", "$$bId"] } } },
          {
            $project: {
              _id: 0,
              isActive: 1,
              isActivated: 1,
              owner: 1,
              assignedOrderId: 1,
            },
          },
        ],
        as: "batchTags",
      },
    },
    {
      $addFields: {
        remainingCount: { $size: "$batchTags" },
        availableCount: {
          $size: {
            $filter: {
              input: "$batchTags",
              as: "t",
              cond: {
                $and: [
                  { $eq: ["$$t.isActive", true] },
                  { $eq: ["$$t.isActivated", false] },
                  { $eq: ["$$t.owner", null] },
                  { $eq: ["$$t.assignedOrderId", null] },
                ],
              },
            },
          },
        },
        claimedCount: {
          $size: {
            $filter: {
              input: "$batchTags",
              as: "t",
              cond: {
                $or: [
                  { $eq: ["$$t.isActivated", true] },
                  { $ne: ["$$t.owner", null] },
                  { $ne: ["$$t.assignedOrderId", null] },
                ],
              },
            },
          },
        },
      },
    },
    { $project: { batchTags: 0 } },
    { $sort: { createdAt: -1 } },
    {
      $facet: {
        data: [{ $skip: skip }, { $limit: Number(limit) }],
        total: [{ $count: "count" }],
      },
    },
  ];

  const [aggResult] = await TagBatch.aggregate(pipeline);
  const rawBatches = aggResult?.data || [];
  const total = aggResult?.total?.[0]?.count || 0;

  const enrichedBatches = await TagBatch.populate(rawBatches, {
    path: "createdBy",
    select: "name email",
  });

  return {
    data: enrichedBatches,
    meta: {
      page: Number(page),
      limit: Number(limit),
      total,
      totalPage: Math.ceil(total / Number(limit)),
    },
  };
};

/**
 * GET BATCH BY ID
 */
const getBatchById = async (batchId) => {
  const batch = await TagBatch.findOne({ batchId }).populate("createdBy", "name email").lean();
  if (!batch) {
    throw new AppError(httpStatus.NOT_FOUND, "Batch not found");
  }

  const tagStats = await Tag.aggregate([
    { $match: { batchId: batch.batchId } },
    {
      $group: {
        _id: "$batchId",
        remainingCount: { $sum: 1 },
        availableCount: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ["$isActive", true] },
                  { $eq: ["$isActivated", false] },
                  { $eq: ["$owner", null] },
                  { $eq: ["$assignedOrderId", null] },
                ],
              },
              1,
              0,
            ],
          },
        },
        claimedCount: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $eq: ["$isActivated", true] },
                  { $ne: ["$owner", null] },
                  { $ne: ["$assignedOrderId", null] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);

  const stat = tagStats[0] || { remainingCount: 0, availableCount: 0, claimedCount: 0 };

  return {
    ...batch,
    remainingCount: stat.remainingCount,
    availableCount: stat.availableCount,
    claimedCount: stat.claimedCount,
  };
};

/**
 * PERMANENTLY DELETE BATCH AND ITS UNUSED TAGS
 * Verifies no tags in the batch are activated, claimed by a user, or linked to an active order.
 * If any blocking dependencies exist, aborts with 409 Conflict and reports them.
 * Otherwise permanently deletes all associated tags (chunked) and removes the TagBatch record.
 */
const deleteBatch = async (batchId) => {
  const batch = await TagBatch.findOne({ batchId });
  if (!batch) {
    throw new AppError(httpStatus.NOT_FOUND, "Batch not found");
  }

  // Find all tags belonging to this specific batch
  const tags = await Tag.find({ batchId: batch.batchId });

  if (tags.length > 0) {
    // Get all active order tag IDs in bulk
    const assignedTagIdsSet = new Set(
      (await tagRepository.getAssignedTagIdsFromActiveOrders()).map((id) => id.toString())
    );

    const eligibleIds = [];
    const failures = [];
    let activatedCount = 0;
    let ownerCount = 0;
    let orderLinkedCount = 0;

    for (const tag of tags) {
      const idStr = tag._id.toString();

      if (tag.isActivated) {
        activatedCount++;
        failures.push({ tagCode: tag.tagCode, reason: "Tag is already activated" });
        continue;
      }

      if (tag.owner) {
        ownerCount++;
        failures.push({ tagCode: tag.tagCode, reason: "Tag is assigned to a user" });
        continue;
      }

      if (tag.assignedOrderId || assignedTagIdsSet.has(idStr)) {
        orderLinkedCount++;
        failures.push({ tagCode: tag.tagCode, reason: "Tag is linked to an active order" });
        continue;
      }

      eligibleIds.push(tag._id);
    }

    if (failures.length > 0) {
      const reasons = [];
      if (activatedCount > 0) reasons.push(`${activatedCount} activated`);
      if (ownerCount > 0) reasons.push(`${ownerCount} claimed by user`);
      if (orderLinkedCount > 0) reasons.push(`${orderLinkedCount} linked to active order`);

      throw new AppError(
        httpStatus.CONFLICT,
        `Cannot permanently delete batch ${batch.batchId}: ${failures.length} tag(s) have active dependencies (${reasons.join(", ")}). Reset or unassign those tags before deleting this batch.`
      );
    }

    // Chunked permanent deletion (batches of 500)
    const CHUNK_SIZE = 500;
    let deletedCount = 0;
    for (let i = 0; i < eligibleIds.length; i += CHUNK_SIZE) {
      const chunk = eligibleIds.slice(i, i + CHUNK_SIZE);
      const deleteResult = await Tag.deleteMany({ _id: { $in: chunk } });
      deletedCount += deleteResult.deletedCount || chunk.length;
    }

    await TagBatch.deleteOne({ _id: batch._id });

    logger.info(
      `Batch permanently deleted: batchId=${batch.batchId}, deletedTags=${deletedCount}`
    );

    return {
      batchId: batch.batchId,
      batchDeleted: true,
      total: tags.length,
      deleted: deletedCount,
      skipped: 0,
      failures: [],
      remainingCount: 0,
    };
  }

  // Empty batch: permanently delete TagBatch record
  await TagBatch.deleteOne({ _id: batch._id });

  logger.info(`Empty batch permanently deleted: batchId=${batch.batchId}`);

  return {
    batchId: batch.batchId,
    batchDeleted: true,
    total: 0,
    deleted: 0,
    skipped: 0,
    failures: [],
    remainingCount: 0,
  };
};

// Backwards-compatible alias
const deleteBatchTags = deleteBatch;

const escapeCsvCell = (value) => {
  const str = String(value ?? "");
  return `"${str.replace(/"/g, '""')}"`;
};

/**
 * Shared streaming ZIP helper for both batch and selected-tags exports.
 * Deduplicates by tagCode, generates QR PNGs in bounded micro-batches of 10,
 * and aborts cleanly if the client disconnects.
 */
const streamQrZipArchive = async ({ tags, includeBatchIdColumn, batchIdForCsv, filename, res }) => {
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-cache");

  const archive = new ZipArchive({ zlib: { level: 6 } });
  let clientDisconnected = false;

  res.on("close", () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
      archive.abort();
    }
  });

  archive.on("error", (err) => {
    logger.error("ZIP streaming error:", err);
    if (!res.headersSent) {
      res.status(httpStatus.INTERNAL_SERVER_ERROR).send("Error generating ZIP");
    }
  });

  archive.pipe(res);

  let csvContent = includeBatchIdColumn
    ? "Batch ID,Tag Code,Public QR URL,Status,Created At\n"
    : "Tag Code,Public QR URL,Status,Created At\n";

  const seenCodes = new Set();
  const uniqueTags = [];
  for (const tag of tags) {
    if (tag.tagCode && !seenCodes.has(tag.tagCode)) {
      seenCodes.add(tag.tagCode);
      uniqueTags.push(tag);
    }
  }

  const QR_CHUNK_SIZE = 10;
  for (let i = 0; i < uniqueTags.length; i += QR_CHUNK_SIZE) {
    if (clientDisconnected) break;

    const chunk = uniqueTags.slice(i, i + QR_CHUNK_SIZE);
    const buffers = await Promise.all(
      chunk.map(async (tag) => {
        const url = getPublicTagUrl(tag.tagCode);
        const status = !tag.isActive ? "Disabled" : tag.isActivated ? "Claimed" : "Available";
        const dateStr = tag.createdAt ? new Date(tag.createdAt).toISOString() : new Date().toISOString();

        const row = includeBatchIdColumn
          ? [batchIdForCsv, tag.tagCode, url, status, dateStr]
          : [tag.tagCode, url, status, dateStr];
        csvContent += row.map(escapeCsvCell).join(",") + "\n";

        const qrBuffer = await QRCode.toBuffer(url, {
          type: "png",
          width: 400,
          margin: 2,
          errorCorrectionLevel: "H",
        });

        return { tagCode: tag.tagCode, qrBuffer };
      })
    );

    if (clientDisconnected) break;

    for (const { tagCode, qrBuffer } of buffers) {
      archive.append(qrBuffer, { name: `QR-Codes/${tagCode}.png` });
    }
  }

  if (!clientDisconnected) {
    archive.append(csvContent, { name: "manifest.csv" });
    await archive.finalize();
  }
};

/**
 * EXPORT BATCH CSV
 * Generates UTF-8 CSV string with exact matching public URLs
 */
const exportBatchCsv = async (batchId) => {
  const batch = await getBatchById(batchId);
  const tags = await Tag.find({ batchId: batch.batchId })
    .select("tagCode isActive isActivated createdAt")
    .sort({ createdAt: 1 })
    .lean();

  if (!tags || tags.length === 0) {
    throw new AppError(httpStatus.NOT_FOUND, "No tags found for this batch");
  }

  const seenCodes = new Set();
  let csv = "Batch ID,Tag Code,Public QR URL,Status,Created At\n";
  for (const tag of tags) {
    if (!tag.tagCode || seenCodes.has(tag.tagCode)) continue;
    seenCodes.add(tag.tagCode);
    const url = getPublicTagUrl(tag.tagCode);
    const status = !tag.isActive ? "Disabled" : tag.isActivated ? "Claimed" : "Available";
    const dateStr = tag.createdAt ? new Date(tag.createdAt).toISOString() : new Date().toISOString();
    csv += [batch.batchId, tag.tagCode, url, status, dateStr].map(escapeCsvCell).join(",") + "\n";
  }

  return {
    csv,
    filename: `MyInspireTag-Batch-${batch.batchId}.csv`,
    count: seenCodes.size,
  };
};

/**
 * STREAM BATCH ZIP
 * Streams a ZIP archive directly to the response containing QR-Codes/*.png and manifest.csv
 */
const streamBatchZip = async (batchId, res) => {
  const batch = await getBatchById(batchId);
  const tags = await Tag.find({ batchId: batch.batchId })
    .select("tagCode isActive isActivated createdAt")
    .sort({ createdAt: 1 })
    .lean();

  if (!tags || tags.length === 0) {
    throw new AppError(httpStatus.NOT_FOUND, "No tags found for this batch");
  }

  await streamQrZipArchive({
    tags,
    includeBatchIdColumn: true,
    batchIdForCsv: batch.batchId,
    filename: `MyInspireTag-Batch-${batch.batchId}.zip`,
    res,
  });
};

/**
 * EXPORT SELECTED TAGS CSV
 * Generates UTF-8 CSV string for arbitrary list of tag IDs
 */
const exportSelectedCsv = async (tagIds) => {
  if (!Array.isArray(tagIds) || tagIds.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "tagIds array is required");
  }

  const tags = await Tag.find({ _id: { $in: tagIds } })
    .select("tagCode isActive isActivated createdAt")
    .sort({ createdAt: 1 })
    .lean();

  if (!tags || tags.length === 0) {
    throw new AppError(httpStatus.NOT_FOUND, "No tags found for the selected IDs");
  }

  const seenCodes = new Set();
  let csv = "Tag Code,Public QR URL,Status,Created At\n";
  for (const tag of tags) {
    if (!tag.tagCode || seenCodes.has(tag.tagCode)) continue;
    seenCodes.add(tag.tagCode);
    const url = getPublicTagUrl(tag.tagCode);
    const status = !tag.isActive ? "Disabled" : tag.isActivated ? "Claimed" : "Available";
    const dateStr = tag.createdAt ? new Date(tag.createdAt).toISOString() : new Date().toISOString();
    csv += [tag.tagCode, url, status, dateStr].map(escapeCsvCell).join(",") + "\n";
  }

  return {
    csv,
    filename: `myinspiretag-selected-tags.csv`,
    count: seenCodes.size,
  };
};

/**
 * STREAM SELECTED TAGS ZIP
 * Streams a ZIP archive directly to the response containing QR-Codes/*.png and manifest.csv for selected tag IDs
 */
const streamSelectedZip = async (tagIds, res) => {
  if (!Array.isArray(tagIds) || tagIds.length === 0) {
    throw new AppError(httpStatus.BAD_REQUEST, "tagIds array is required");
  }

  const tags = await Tag.find({ _id: { $in: tagIds } })
    .select("tagCode isActive isActivated createdAt")
    .sort({ createdAt: 1 })
    .lean();

  if (!tags || tags.length === 0) {
    throw new AppError(httpStatus.NOT_FOUND, "No tags found for the selected IDs");
  }

  await streamQrZipArchive({
    tags,
    includeBatchIdColumn: false,
    batchIdForCsv: null,
    filename: "MyInspireTag-Selected-QR-Codes.zip",
    res,
  });
};

/**
 * GET TAG DASHBOARD STATS
 * Computes database-wide tag counts using MongoDB aggregation
 */
const getTagDashboardStats = async () => {
  const stats = await Tag.aggregate([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        activated: { $sum: { $cond: [{ $eq: ["$isActivated", true] }, 1, 0] } },
        pending: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ["$isActivated", false] }, { $eq: ["$isActive", true] }] },
              1,
              0,
            ],
          },
        },
        disabled: { $sum: { $cond: [{ $eq: ["$isActive", false] }, 1, 0] } },
        free: { $sum: { $cond: [{ $eq: ["$subscriptionType", "free"] }, 1, 0] } },
        subscriber: { $sum: { $cond: [{ $eq: ["$subscriptionType", "subscriber"] }, 1, 0] } },
        assigned: { $sum: { $cond: [{ $ne: ["$owner", null] }, 1, 0] } },
        unassigned: { $sum: { $cond: [{ $eq: ["$owner", null] }, 1, 0] } },
      },
    },
  ]);

  return (
    stats[0] || {
      total: 0,
      activated: 0,
      pending: 0,
      disabled: 0,
      free: 0,
      subscriber: 0,
      assigned: 0,
      unassigned: 0,
    }
  );
};

/**
 * Canonical unused field reset payload for returning a physical QR Tag
 * to resellable unused inventory while preserving tagCode, batchId, and _id.
 */
const CANONICAL_UNUSED_TAG_FIELDS = Object.freeze({
  owner: null,
  isActivated: false,
  isActive: true,
  subscriptionType: "free",
  activatedAt: null,
  personalMessage: null,
  assignedOrderId: null,
  assignedGiftId: null,
  defaultCategory: null,
  firstRevealCompleted: false,
  giftOpenedAt: null,
  lastRevealedAt: null,
  giftClaimedAt: null,
  giftBuyer: null,
});

/**
 * Authoritative admin reset: returns an existing physical QR Tag to its
 * canonical unused state so it can be resold without exposing previous
 * customer ownership, category, gift, or active quote assignments.
 * Preserves tagCode, batchId, financial/order history, and unrelated quotes.
 */
const resetTagToUnused = async (id) => {
  if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
    throw new AppError(httpStatus.BAD_REQUEST, "Invalid tag ID", "INVALID_TAG_ID");
  }

  const existingTag = await Tag.findById(id);
  if (!existingTag) {
    throw new AppError(httpStatus.NOT_FOUND, "Tag not found", "TAG_NOT_FOUND");
  }

  const resetTimestamp = new Date();
  const pendingQuoteFilter = existingTag.assignedGiftId
    ? {
        $or: [
          { _id: existingTag.assignedGiftId },
          { assignedTag: existingTag._id },
        ],
      }
    : { assignedTag: existingTag._id };

  const executeReset = async (session) => {
    const opts = { session };

    // 1. Remove active tag-scoped QuoteAssignments (preserves Quote documents & other tags)
    await QuoteAssignment.deleteMany({ tag: existingTag._id }, opts);

    // 2. Consistently release any PendingQuote linked via Tag.assignedGiftId or PendingQuote.assignedTag
    //    without altering approval/rejection status, auditHistory, or historical gift text.
    await PendingQuote.updateMany(
      pendingQuoteFilter,
      {
        $set: {
          assignedTag: null,
          assignmentStatus: "unassigned",
          assignedAt: null,
          assignedBy: null,
        },
      },
      opts
    );

    // 3. Reset Tag document to canonical unused state (preserving tagCode & batchId)
    //    and record resetAt boundary so previous Scan/ReceivedQuote records do not leak.
    const updatedTag = await Tag.findByIdAndUpdate(
      existingTag._id,
      {
        $set: {
          ...CANONICAL_UNUSED_TAG_FIELDS,
          resetAt: resetTimestamp,
        },
      },
      { returnDocument: "after", ...opts }
    );

    return updatedTag;
  };

  let session = null;
  try {
    session = await mongoose.startSession();
    let result = null;
    await session.withTransaction(async () => {
      result = await executeReset(session);
    });
    logger.info(`[TagService] Reset tag ${existingTag.tagCode} (${existingTag._id}) to canonical unused state`);
    return result;
  } catch (err) {
    const isTxnUnsupported =
      err?.code === 20 ||
      /Transaction numbers are only allowed on a replica set/i.test(err?.message || "");
    if (isTxnUnsupported) {
      throw new AppError(
        503,
        "Atomic tag reset requires MongoDB transaction support (replica set)",
        "TRANSACTION_UNSUPPORTED"
      );
    }
    throw err;
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

// ================================
// EXPORTS
// ================================

export default {
  // Existing functions
  createTag,
  getAllTags,
  getTagByCode,
  updateTag,
  deleteTag,
  resetTagToUnused,
  activateTag,
  connectTagToAccount,
  getUnusedTag,
  setPersonalMessage,
  getPersonalMessage,
  getMyTags,
  
  // NEW FUNCTIONS
  bulkCreateTags,
  bulkDeleteTags,
  deleteBatch,
  deleteBatchTags,
  getAllBatches,
  getBatchById,
  exportBatchCsv,
  streamBatchZip,
  exportSelectedCsv,
  streamSelectedZip,
  getPublicTagUrl,
  getTagInventoryStatus,
  getUnassignedTagCount,
  checkTagAvailabilityForOrder,
  getTagLifecycleStats,
  getTagDashboardStats,
  generateTagCodes,
};