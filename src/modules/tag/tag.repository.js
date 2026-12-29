import mongoose from "mongoose";
import Tag from "./tag.model.js";
import logger from "../../utils/logger.js";

// ================================
// EXISTING FUNCTIONS
// ================================

const createTag = async (payload) => {
  return Tag.create(payload);
};

const findByTagCode = async (tagCode) => {
  return Tag.findOne({ tagCode });
};

const getAllTags = async (query = {}) => {
  const { page = 1, limit = 10, search, batchId, isActivated, isActive, unused, subscriptionType, status } = query;

  const parsedPage = Math.max(1, parseInt(page, 10) || 1);
  const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));

  const filter = {};

  if (batchId) {
    filter.batchId = String(batchId).trim();
  }

  if (search) {
    const normalizedSearch = String(search).trim();
    if (normalizedSearch) {
      const escaped = normalizedSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (normalizedSearch.toUpperCase().startsWith("BATCH-")) {
        filter.batchId = { $regex: escaped, $options: "i" };
      } else {
        filter.tagCode = { $regex: escaped, $options: "i" };
      }
    }
  }

  if (isActivated !== undefined) {
    filter.isActivated = isActivated === "true" || isActivated === true;
  }

  if (isActive !== undefined) {
    filter.isActive = isActive === "true" || isActive === true;
  }

  if (subscriptionType && subscriptionType !== "all") {
    filter.subscriptionType = subscriptionType;
  }

  if (unused === "true" || unused === true) {
    const assignedTagIds = await getAssignedTagIdsFromActiveOrders();
    filter.owner = null;
    filter.isActivated = false;
    filter.assignedOrderId = null;
    filter.assignedGiftId = null;
    filter.isActive = true;
    filter._id = { $nin: assignedTagIds };
  }

  if (status && status !== "all") {
    if (status === "unused") {
      const assignedTagIds = await getAssignedTagIdsFromActiveOrders();
      filter.owner = null;
      filter.isActivated = false;
      filter.assignedOrderId = null;
      filter.assignedGiftId = null;
      filter.isActive = true;
      filter._id = { $nin: assignedTagIds };
    } else if (status === "assigned") {
      filter.isActive = true;
      filter.$and = [
        ...(filter.$and || []),
        {
          $or: [
            { assignedOrderId: { $ne: null } },
            { assignedGiftId: { $ne: null } },
          ],
        },
      ];
    } else if (status === "activated") {
      filter.owner = { $ne: null };
      filter.isActive = true;
    } else if (status === "disabled") {
      filter.isActive = false;
    }
  }

  const skip = (parsedPage - 1) * parsedLimit;

  const [rawTags, total] = await Promise.all([
    Tag.find(filter)
      .populate("owner", "name email")
      .populate({
        path: "assignedOrderId",
        populate: {
          path: "items.product",
          model: "Product",
          select: "name price"
        }
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .lean(),
    Tag.countDocuments(filter),
  ]);

  const tagIds = rawTags.map((t) => t._id);
  const ownerIds = rawTags.map((t) => t.owner?._id || t.owner).filter(Boolean);

  let tagAssignments = [];
  let userAssignments = [];

  if (tagIds.length > 0) {
    try {
      const QuoteAssignment = mongoose.model("QuoteAssignment");
      [tagAssignments, userAssignments] = await Promise.all([
        QuoteAssignment.find({
          tag: { $in: tagIds },
          assignmentType: "tag",
          isActive: true,
        })
          .populate("quote", "text category author image renderedImages editorData")
          .sort({ priority: -1, createdAt: -1 })
          .lean(),
      ownerIds.length > 0
        ? QuoteAssignment.find({
            user: { $in: ownerIds },
            assignmentType: "user",
            isActive: true,
          })
            .populate("quote", "text category author image renderedImages editorData")
            .sort({ priority: -1, createdAt: -1 })
            .lean()
        : [],
    ]);
    } catch (err) {
      logger.warn("Failed to fetch quote assignments for tags:", err?.message || err);
    }
  }

  const tagAssignmentMap = new Map();
  tagAssignments.forEach((a) => {
    const tId = a.tag?.toString();
    if (tId && !tagAssignmentMap.has(tId)) {
      tagAssignmentMap.set(tId, a);
    }
  });

  const userAssignmentMap = new Map();
  userAssignments.forEach((a) => {
    const uId = a.user?.toString();
    if (uId && !userAssignmentMap.has(uId)) {
      userAssignmentMap.set(uId, a);
    }
  });

  const data = rawTags.map((tag) => {
    const tagObj = tag.toObject ? tag.toObject() : { ...tag };
    const directAssignment = tagAssignmentMap.get(tag._id.toString());
    const ownerId = (tag.owner?._id || tag.owner)?.toString();
    const fallbackUserAssignment = ownerId ? userAssignmentMap.get(ownerId) : null;
    const activeAssignment = directAssignment || fallbackUserAssignment || null;

    return {
      ...tagObj,
      assignedQuote: activeAssignment?.quote || null,
      assignmentType: directAssignment ? "tag" : fallbackUserAssignment ? "user" : null,
      assignmentPriority: activeAssignment?.priority ?? 0,
      assignmentId: activeAssignment?._id || null,
    };
  });

  return {
    meta: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      totalPage: Math.ceil(total / parsedLimit),
    },
    data,
  };
};

const findById = async (id) => {
  return Tag.findById(id);
};

const updateTag = async (id, payload, session = null) => {
  const options = { returnDocument: "after" };
  if (session) options.session = session;
  return Tag.findByIdAndUpdate(id, payload, options);
};

const findUnusedTag = async () => {
  const assignedTagIds = await getAssignedTagIdsFromActiveOrders();

  return Tag.findOne({
    owner: null,
    isActive: true,
    _id: { $nin: assignedTagIds },
  }).sort({ createdAt: 1 });
};

const findUnusedTagStrict = async () => {
  return Tag.findOne({
    isActivated: false,
    owner: null,
    isActive: true,
  }).sort({ createdAt: 1 });
};

const resetTag = async (tagId, session = null) => {
  const options = { returnDocument: "after" };
  if (session) options.session = session;
  
  return Tag.findByIdAndUpdate(
    tagId,
    {
      owner: null,
      isActivated: false,
      activatedAt: null,
      personalMessage: null,
      assignedOrderId: null,
      giftClaimedAt: null,
      giftBuyer: null,
    },
    options
  );
};

const removeOwner = async (tagId) => {
  return Tag.findByIdAndUpdate(
    tagId,
    {
      owner: null,
      isActivated: false,
      activatedAt: null,
    },
    { returnDocument: "after" }
  );
};

const updatePersonalMessage = async (tagCode, message) => {
  return Tag.findOneAndUpdate(
    { tagCode },
    { personalMessage: message },
    { returnDocument: "after" }
  );
};

const findByTagCodeWithOwner = async (tagCode) => {
  return Tag.findOne({ tagCode }).populate("owner", "name email");
};

const findTagsByOwner = async (ownerId) => {
  // Single source of truth: a user owns ONLY active tags where Tag.owner === ownerId.
  // Never merge buyer orders here — unclaimed gift tags and unpaid/pending order tags
  // must NOT appear as owned by the buyer.
  const tags = await Tag.find({
    owner: ownerId,
    isActive: true,
  })
    .populate("owner", "name email")
    .populate({
      path: "assignedOrderId",
      select: "_id user purchaseType grandTotal createdAt fulfillmentStatus paymentStatus items shippingAddress",
      populate: {
        path: "items.product",
        select: "name title images image price",
      },
    })
    .sort({ activatedAt: -1, createdAt: -1 });

  // Protect buyer privacy: if a tag was received as a claimed gift by a different user,
  // strip buyer payment/order/shipping details from assignedOrderId before returning.
  const ownerIdStr = ownerId ? ownerId.toString() : null;
  return tags.map((tagDoc) => {
    const orderRef = tagDoc.assignedOrderId;
    if (
      orderRef &&
      typeof orderRef === "object" &&
      orderRef.purchaseType === "gift" &&
      orderRef.user &&
      ownerIdStr &&
      orderRef.user.toString() !== ownerIdStr
    ) {
      const obj = typeof tagDoc.toObject === "function" ? tagDoc.toObject() : { ...tagDoc };
      obj.assignedOrderId = {
        _id: orderRef._id,
        purchaseType: "gift",
        createdAt: orderRef.createdAt,
      };
      return obj;
    }
    return tagDoc;
  });
};

const isTagFree = async (tagId) => {
  const tag = await findById(tagId);
  return tag && tag.owner === null && tag.isActive === true;
};

const findMultipleUnusedTags = async (limit = 10) => {
  const assignedTagIds = await getAssignedTagIdsFromActiveOrders();

  return Tag.find({
    owner: null,
    isActive: true,
    isActivated: false,
    _id: { $nin: assignedTagIds },
  })
    .sort({ createdAt: 1 })
    .limit(limit);
};

const isTagAssignedToActiveOrder = async (tagId) => {
  const Order = mongoose.model("Order");
  const existingOrder = await Order.findOne({
    assignedTag: tagId,
    fulfillmentStatus: { $nin: ["cancelled", "returned"] },
  });
  return !!existingOrder;
};

// ================================
// NEW FUNCTIONS FROM IMPROVEMENTS
// ================================

/**
 * ATOMIC TAG ASSIGNMENT - Race Condition Fix
 * Find and assign multiple tags atomically using findOneAndUpdate
 */
const findAndAssignMultipleTags = async (limit = 10, userId, orderId, session = null, personalMessage = null) => {
  if (limit <= 0) return [];

  const assignedTagIds = await getAssignedTagIdsFromActiveOrders(session);
  const assignedTags = [];

  const updateFields = {
    owner: userId,
    isActivated: true,
    activatedAt: new Date(),
    assignedOrderId: orderId,
  };

  if (personalMessage && typeof personalMessage === "string" && personalMessage.trim() !== "") {
    updateFields.personalMessage = personalMessage.trim();
  }

  for (let i = 0; i < limit; i++) {
    const options = {
      returnDocument: "after",
      sort: { createdAt: 1 }, // FIFO — oldest tags first
    };
    if (session) options.session = session;

    const tag = await Tag.findOneAndUpdate(
      {
        owner: null,
        isActive: true,
        isActivated: false,
        assignedOrderId: null,
        _id: { $nin: assignedTagIds.concat(assignedTags) },
      },
      updateFields,
      options,
    );

    if (tag) {
      assignedTags.push(tag._id);
      logger.info(`✅ Tag ${tag.tagCode} assigned atomically to order ${orderId}`);
    } else {
      logger.warn(`⚠️ No more tags available for order ${orderId}. Needed: ${limit - i}, Found: ${assignedTags.length}`);
      break;
    }
  }

  return assignedTags;
};

/**
 * GET ASSIGNED TAG IDS FROM ACTIVE ORDERS
 * Optimized version with session support
 */
const getAssignedTagIdsFromActiveOrders = async (session = null) => {
  const Order = mongoose.model("Order");
  
  const result = await Order.aggregate([
    {
      $match: {
        fulfillmentStatus: { $nin: ["cancelled", "returned"] },
        $or: [
          { assignedTag: { $ne: null } },
          { "assignedTags.tag": { $ne: null } },
        ],
      },
    },
    {
      $project: {
        tags: {
          $concatArrays: [
            { $cond: [{ $ne: ["$assignedTag", null] }, ["$assignedTag"], []] },
            { $ifNull: ["$assignedTags.tag", []] },
          ],
        },
      },
    },
    { $unwind: "$tags" },
    { $group: { _id: null, tags: { $addToSet: "$tags" } } },
  ]);

  const tagIds = result.length > 0 ? result[0].tags : [];
  if (tagIds.length === 0) return [];

  // Reconcile against authoritative Tag.assignedOrderId so historical Order
  // references never block a reset/resold Tag from returning to available inventory.
  const activeTagQuery = Tag.find({
    _id: { $in: tagIds },
    assignedOrderId: { $ne: null },
  }).select("_id");
  if (session) activeTagQuery.session(session);
  const activelyAssignedTags = await activeTagQuery;

  return activelyAssignedTags.map((t) => t._id.toString());
};

/**
 * COUNT UNASSIGNED TAGS
 * For inventory management
 */
const countUnassignedTags = async () => {
  const assignedTagIds = await getAssignedTagIdsFromActiveOrders();
  
  return Tag.countDocuments({
    owner: null,
    isActive: true,
    isActivated: false,
    assignedOrderId: null,
    _id: { $nin: assignedTagIds },
  });
};

/**
 * GET TAG AVAILABILITY STATUS
 * Returns detailed inventory info
 */
const getTagAvailabilityStatus = async () => {
  const totalTags = await Tag.countDocuments({ isActive: true });
  const assignedTagIds = await getAssignedTagIdsFromActiveOrders();
  
  const unassignedTags = await Tag.find({
    owner: null,
    isActive: true,
    isActivated: false,
    assignedOrderId: null,
    _id: { $nin: assignedTagIds },
  });

  return {
    total: totalTags,
    unassigned: unassignedTags.length,
    assigned: totalTags - unassignedTags.length,
    lowInventory: unassignedTags.length < 100,
    criticalInventory: unassignedTags.length < 50,
    tags: unassignedTags.map(tag => ({
      id: tag._id,
      tagCode: tag.tagCode,
      createdAt: tag.createdAt,
    })),
  };
};

/**
 * BULK CREATE TAGS
 * For admin inventory management
 */
const bulkCreateTags = async (tagCodes, batchSize = 250, batchId = null) => {
  const results = {
    success: [],
    failed: [],
    total: 0,
  };

  for (let i = 0; i < tagCodes.length; i += batchSize) {
    const batch = tagCodes.slice(i, i + batchSize);
    const tags = batch.map((code) => ({
      tagCode: code,
      isActive: true,
      isActivated: false,
      owner: null,
      assignedOrderId: null,
      batchId: batchId || null,
    }));

    try {
      const inserted = await Tag.insertMany(tags, { ordered: false });
      results.success.push(...inserted);
      results.total += inserted.length;
      logger.info(`✅ Created ${inserted.length} tags in batch ${Math.floor(i / batchSize) + 1}`);
    } catch (error) {
      if (error.writeErrors) {
        for (const writeError of error.writeErrors) {
          if (writeError.code === 11000) {
            results.failed.push({
              code: writeError.op?.tagCode || writeError.err?.op?.tagCode,
              error: "Duplicate tag code",
            });
          } else {
            results.failed.push({
              code: writeError.op?.tagCode || writeError.err?.op?.tagCode,
              error: writeError.errmsg,
            });
          }
        }
        if (error.insertedDocs && error.insertedDocs.length > 0) {
          results.success.push(...error.insertedDocs);
          results.total += error.insertedDocs.length;
        }
      } else {
        throw error;
      }
    }
  }

  return results;
};

// ================================
// EXPORTS
// ================================

/**
 * Atomically activate a discovered (unowned, not-yet-activated) tag.
 * Only matches tags that are isActivated:false AND owner:null, so it never
 * touches order-assigned tags (already isActivated:true) or tags a user is
 * claiming via POST /tags/activate — no conflict with order-based activation.
 */
const activateTagIfNotActivated = async (tagCode) => {
  return Tag.findOneAndUpdate(
    { tagCode, isActivated: false, owner: null, isActive: true },
    { isActivated: true, owner: null, activatedAt: new Date() },
    { returnDocument: "after" }
  );
};

const assignTagAtomically = async (tagId, orderId, ownerId = null, personalMessage = null) => {
  const updateFields = {
    owner: ownerId || null,
    isActivated: Boolean(ownerId),
    activatedAt: ownerId ? new Date() : null,
    assignedOrderId: orderId,
  };

  if (personalMessage && typeof personalMessage === "string" && personalMessage.trim() !== "") {
    updateFields.personalMessage = personalMessage.trim();
  }

  return Tag.findOneAndUpdate(
    {
      _id: tagId,
      isActive: true,
      $and: [
        {
          $or: [
            { assignedOrderId: null },
            { assignedOrderId: orderId },
          ],
        },
        {
          $or: ownerId
            ? [{ owner: null }, { owner: ownerId }]
            : [{ owner: null }],
        },
      ],
    },
    updateFields,
    { returnDocument: "after" }
  );
};

const deleteTagById = async (id, session = null) => {
  const options = {};
  if (session) options.session = session;
  return Tag.findByIdAndDelete(id, options);
};

export default {
  // Existing functions
  createTag,
  findByTagCode,
  getAllTags,
  findById,
  updateTag,
  deleteTagById,
  findUnusedTag,
  findUnusedTagStrict,
  resetTag,
  removeOwner,
  updatePersonalMessage,
  findByTagCodeWithOwner,
  findTagsByOwner,
  isTagFree,
  findMultipleUnusedTags,
  isTagAssignedToActiveOrder,
  getAssignedTagIdsFromActiveOrders,
  activateTagIfNotActivated,
  assignTagAtomically,

  // NEW FUNCTIONS
  findAndAssignMultipleTags,
  countUnassignedTags,
  getTagAvailabilityStatus,
  bulkCreateTags,
};