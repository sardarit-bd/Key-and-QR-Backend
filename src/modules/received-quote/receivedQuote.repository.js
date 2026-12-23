import ReceivedQuote from "./receivedQuote.model.js";

const QUOTE_POPULATE_FIELDS = "text category author description image theme allowReuse editorData renderedImages isActive order isGift isPersonalGift giftSenderName recipientUser giftDedication user";

const createReceivedQuote = (payload) => {
  return ReceivedQuote.create(payload);
};

const getReceivedQuoteById = async (id, userId = null) => {
  const filter = { _id: id };
  if (userId) filter.user = userId;

  return ReceivedQuote.findOne(filter)
    .populate("quote", QUOTE_POPULATE_FIELDS)
    .populate("category", "name slug icon color");
};

const getReceivedQuoteByQuoteId = async (quoteId, userId = null) => {
  const filter = { quote: quoteId };
  if (userId) filter.user = userId;

  return ReceivedQuote.findOne(filter)
    .sort({ receivedAt: -1 })
    .populate("quote", QUOTE_POPULATE_FIELDS)
    .populate("category", "name slug icon color");
};

const getLatestReceivedQuote = async (userId) => {
  return ReceivedQuote.findOne({ user: userId })
    .sort({ receivedAt: -1 })
    .populate("quote", QUOTE_POPULATE_FIELDS)
    .populate("category", "name slug icon color");
};

const getLatestNonGiftReceivedQuote = async (userId) => {
  const recent = await ReceivedQuote.find({
    user: userId,
    source: { $ne: "personal" },
  })
    .sort({ receivedAt: -1 })
    .limit(5)
    .populate("quote", QUOTE_POPULATE_FIELDS)
    .populate("category", "name slug icon color");

  return recent.find((rq) => !rq?.quote?.isPersonalGift) || null;
};

const getUserHistory = async ({
  userId,
  page = 1,
  limit = 10,
  category = null,
  source = null,
}) => {
  const skip = (page - 1) * limit;

  const filter = { user: userId };

  if (category) filter.category = category;
  if (source) filter.source = source;

  const [data, total] = await Promise.all([
    ReceivedQuote.find(filter)
      .sort({ receivedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("quote", QUOTE_POPULATE_FIELDS)
      .populate("category", "name slug icon color"),
    ReceivedQuote.countDocuments(filter),
  ]);

  return {
    meta: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPage: Math.ceil(total / limit),
    },
    data,
  };
};

// Lightweight date-only history (used by the streak engine's backfill).
const getUserHistoryDates = async (userId) => {
  return ReceivedQuote.find({ user: userId })
    .select("receivedAt")
    .sort({ receivedAt: 1 })
    .lean();
};

const NON_GIFT_REVEAL_FILTER = {
  source: { $ne: "personal" },
  categorySlug: { $ne: "gift" },
};

const getTodayReceivedQuotes = async (userId, dayKey) => {
  return ReceivedQuote.find({ user: userId, dayKey, ...NON_GIFT_REVEAL_FILTER })
    .sort({ receivedAt: -1 })
    .populate("quote", QUOTE_POPULATE_FIELDS)
    .populate("category", "name slug icon color");
};

const getQuotesWithin24Hours = async (userId = null, tagId = null) => {
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const filter = {
    receivedAt: { $gte: twentyFourHoursAgo },
    ...NON_GIFT_REVEAL_FILTER,
  };

  const orConditions = [];
  if (userId) {
    orConditions.push({ user: userId });
  }
  if (tagId) {
    orConditions.push({ "metadata.tagId": tagId });
  }

  if (orConditions.length === 1) {
    Object.assign(filter, orConditions[0]);
  } else if (orConditions.length > 1) {
    filter.$or = orConditions;
  }

  return ReceivedQuote.find(filter)
    .sort({ receivedAt: -1 })
    .populate("quote", QUOTE_POPULATE_FIELDS)
    .populate("category", "name slug icon color");
};

const existsForToday = async (userId, dayKey) => {
  return ReceivedQuote.exists({ user: userId, dayKey, ...NON_GIFT_REVEAL_FILTER });
};

const hasReceivedQuoteOnPriorDay = async (userId, quoteId, todayKey) => {
  return ReceivedQuote.exists({
    user: userId,
    quote: quoteId,
    dayKey: { $ne: todayKey },
  });
};

const hasReceivedQuoteToday = async (userId, quoteId, todayKey) => {
  return ReceivedQuote.exists({
    user: userId,
    quote: quoteId,
    dayKey: todayKey,
  });
};

const countToday = async (userId, dayKey) => {
  return ReceivedQuote.countDocuments({ user: userId, dayKey, ...NON_GIFT_REVEAL_FILTER });
};

const getByCategory = async (userId, category, { page = 1, limit = 10 } = {}) => {
  const skip = (page - 1) * limit;

  const filter = { user: userId, category };

  const [data, total] = await Promise.all([
    ReceivedQuote.find(filter)
      .sort({ receivedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate("quote", QUOTE_POPULATE_FIELDS),
    ReceivedQuote.countDocuments(filter),
  ]);

  return {
    meta: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      totalPage: Math.ceil(total / limit),
    },
    data,
  };
};

const getStatistics = async (userId) => {
  const [total, favorites, unread, today, categoryDistribution] =
    await Promise.all([
      ReceivedQuote.countDocuments({ user: userId }),
      ReceivedQuote.countDocuments({ user: userId, isFavoriteSnapshot: true }),
      ReceivedQuote.countDocuments({ user: userId, isRead: false }),
      ReceivedQuote.countDocuments({
        user: userId,
        dayKey: new Date().toISOString().split("T")[0],
      }),
      ReceivedQuote.aggregate([
        { $match: { user: userId } },
        { $group: { _id: "$category", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
    ]);

  return {
    totalQuotes: total,
    favorites: favorites,
    unread: unread,
    today: today,
    categoryDistribution: categoryDistribution,
  };
};

const getLatestReceivedAt = async (userId) => {
  return ReceivedQuote.findOne({ user: userId })
    .sort({ receivedAt: -1 })
    .select("receivedAt");
};

// No-repeat cycle support:
// Returns the highest cycle number the user has within a category (0 when none).
const getCurrentCycle = async (userId, categoryId) => {
  const doc = await ReceivedQuote.findOne({
    user: userId,
    category: categoryId,
  })
    .sort({ cycle: -1 })
    .select("cycle");

  return doc?.cycle ?? 0;
};

// Returns the distinct quote ObjectIds already received in a given cycle.
// cycle: null (legacy rows with no cycle number) are treated as cycle 0.
const getReceivedQuoteIdsForCycle = async (userId, categoryId, cycle) => {
  return ReceivedQuote.find({
    user: userId,
    category: categoryId,
    cycle: { $in: [cycle, null] },
  }).distinct("quote");
};

const updateReadStatus = async (id, isRead, userId = null) => {
  const filter = { _id: id };
  if (userId) filter.user = userId;

  return ReceivedQuote.findOneAndUpdate(
    filter,
    { isRead },
    { returnDocument: "after", runValidators: true }
  );
};

const updateFavoriteSnapshot = async (id, isFavorite, userId = null) => {
  const filter = { _id: id };
  if (userId) filter.user = userId;

  return ReceivedQuote.findOneAndUpdate(
    filter,
    { isFavoriteSnapshot: isFavorite },
    { returnDocument: "after", runValidators: true }
  );
};

export default {
  createReceivedQuote,
  getReceivedQuoteById,
  getReceivedQuoteByQuoteId,
  getLatestReceivedQuote,
  getLatestNonGiftReceivedQuote,
  getUserHistory,
  getUserHistoryDates,
  getTodayReceivedQuotes,
  getQuotesWithin24Hours,
  existsForToday,
  hasReceivedQuoteOnPriorDay,
  hasReceivedQuoteToday,
  countToday,
  getByCategory,
  getStatistics,
  getLatestReceivedAt,
  getCurrentCycle,
  getReceivedQuoteIdsForCycle,
  updateReadStatus,
  updateFavoriteSnapshot,
};
