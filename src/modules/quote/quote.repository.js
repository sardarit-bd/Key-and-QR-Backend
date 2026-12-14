import Quote from "./quote.model.js";

/**
 * Create Quote
 */
const createQuote = (payload) => {
  return Quote.create(payload);
};

/**
 * Get all quotes with filters + pagination
 */
const getAllQuotes = async ({
  page = 1,
  limit = 10,
  search = "",
  category = null,
  isActive,
  allowReuse,
  isPersonalGift,
}) => {
  const skip = (page - 1) * limit;

  const filter = {};

  // Search (text, author, category)
  if (search) {
    const searchRegex = { $regex: search, $options: "i" };
    filter.$or = [
      { text: searchRegex },
      { author: searchRegex },
      { category: searchRegex },
    ];
  }

  // Category filter
  if (category && category !== "all") {
    filter.category = category;
  }

  // Active filter
  if (isActive !== undefined) {
    filter.isActive = isActive;
  }

  // Reuse filter
  if (allowReuse !== undefined) {
    filter.allowReuse = allowReuse;
  }

  // Personal gift filter
  if (isPersonalGift === false) {
    filter.isPersonalGift = { $ne: true };
  } else if (isPersonalGift !== undefined) {
    filter.isPersonalGift = isPersonalGift;
  }

  const [data, total] = await Promise.all([
    Quote.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),

    Quote.countDocuments(filter),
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

/**
 * Find by ID
 */
const findById = (id) => {
  return Quote.findById(id);
};

/**
 * Update Quote
 */
const updateQuote = (id, payload) => {
  return Quote.findByIdAndUpdate(id, payload, { returnDocument: "after" });
};

/**
 Delete Quote
 */
const deleteQuote = (id) => {
  return Quote.findByIdAndDelete(id);
};

/**
 Toggle Active
 */
const toggleActive = async (id) => {
  const quote = await Quote.findById(id);
  if (!quote) return null;

  return Quote.findByIdAndUpdate(
    id,
    { isActive: !quote.isActive },
    { returnDocument: "after" }
  );
};

/**
 Toggle Hero Quote (First Reveal)
 */
const toggleHero = async (id) => {
  const quote = await Quote.findById(id);
  if (!quote) return null;

  return Quote.findByIdAndUpdate(
    id,
    { isHero: !quote.isHero },
    { returnDocument: "after" }
  );
};

/**Get random Hero quote for first reveal (with optional category + excludeIds)*/
const getHeroQuoteByCategory = async (category = null, excludeIds = []) => {
  const filter = { isActive: true, isHero: true, isPersonalGift: { $ne: true } };

  if (category) {
    if (Array.isArray(category)) {
      filter.category = {
        $in: category.map((c) => new RegExp(`^${c}$`, "i")),
      };
    } else if (category instanceof RegExp) {
      filter.category = category;
    } else {
      filter.category = { $regex: new RegExp(`^${category}$`, "i") };
    }
  }

  if (excludeIds.length > 0) {
    filter._id = { $nin: excludeIds };
  }

  const quotes = await Quote.aggregate([
    { $match: filter },
    { $sample: { size: 1 } },
  ]);

  return quotes[0] || null;
};

/**Get random quote (with optional category + excludeIds)*/
const getRandomQuoteByCategory = async (category = null, excludeIds = []) => {
  const filter = { isActive: true, isPersonalGift: { $ne: true } };

  if (category) {
    if (Array.isArray(category)) {
      filter.category = {
        $in: category.map((c) => new RegExp(`^${c}$`, "i")),
      };
    } else if (category instanceof RegExp) {
      filter.category = category;
    } else {
      filter.category = { $regex: new RegExp(`^${category}$`, "i") };
    }
  }

  if (excludeIds.length > 0) {
    filter._id = { $nin: excludeIds };
  }

  const quotes = await Quote.aggregate([
    { $match: filter },
    { $sample: { size: 1 } },
  ]);

  return quotes[0] || null;
};

/**Count active quotes (with optional category) — used for cycle/remaining detection*/
const countActiveQuotes = async (category = null) => {
  const filter = { isActive: true, isPersonalGift: { $ne: true } };

  if (category) {
    if (Array.isArray(category)) {
      filter.category = {
        $in: category.map((c) => new RegExp(`^${c}$`, "i")),
      };
    } else if (category instanceof RegExp) {
      filter.category = category;
    } else {
      filter.category = { $regex: new RegExp(`^${category}$`, "i") };
    }
  }

  return Quote.countDocuments(filter);
};

export default {
  createQuote,
  getAllQuotes,
  findById,
  updateQuote,
  deleteQuote,
  toggleActive,
  toggleHero,
  getHeroQuoteByCategory,
  getRandomQuoteByCategory,
  countActiveQuotes,
};