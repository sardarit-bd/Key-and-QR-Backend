import Favorite from "./favorite.model.js";
import Quote from "../quote/quote.model.js";
import Product from "../../models/product.model.js";

/**
 * Create a favorite
 */
const createFavorite = async (payload, session = null) => {
    if (session) {
        const [doc] = await Favorite.create([payload], { session, ordered: true });
        return doc;
    }
    return Favorite.create(payload);
};

/**
 * Find a single favorite by user and reference
 */
const findFavorite = (userId, productId = null, quoteId = null) => {
    const filter = {
        user: userId,
        isDeleted: false,
    };
    
    if (productId) filter.product = productId;
    if (quoteId) filter.quote = quoteId;
    
    return Favorite.findOne(filter);
};

/**
 * Get user favorites with filtering, sorting, and pagination
 */
const getUserFavorites = async (
    userId,
    options = {}
) => {
    const {
        page = 1,
        limit = 10,
        type = null,
        sortBy = 'createdAt',
        sortOrder = 'desc',
        search = '',
        category = '',
    } = options;

    const skip = (page - 1) * limit;

    // Build filter
    const filter = {
        user: userId,
        isDeleted: false,
    };

    // Filter by type — handle three cases:
    // 1. type field matches exactly
    // 2. type field doesn't exist (created before type field was added)
    // 3. type field is null/undefined (schema default not applied to old docs)
    if (type && ['product', 'quote'].includes(type)) {
        if (type === 'quote') {
            filter.$or = [
                { type: 'quote' },
                { type: { $exists: false }, quote: { $ne: null } },
            ];
        } else {
            filter.$or = [
                { type: 'product' },
                { type: { $exists: false }, product: { $ne: null } },
            ];
        }
    }

    // Build sort
    const sort = {};
    sort[sortBy] = sortOrder === 'desc' ? -1 : 1;

    // Determine populate fields
    let populateFields = '';
    if (type === 'product' || !type) {
        populateFields = 'product';
    }
    if (type === 'quote' || !type) {
        populateFields = populateFields ? `${populateFields} quote` : 'quote';
    }

    // Search: resolve matching quote IDs first, then filter favorites.
    // Favorites reference quotes by ObjectId; quote text lives in the Quote
    // collection, so a two-step query is needed for server-side text search.
    if (search && type !== 'product') {
        const matchingQuoteIds = await Quote.find({
            $or: [
                { text: { $regex: search, $options: 'i' } },
                { author: { $regex: search, $options: 'i' } },
                { category: { $regex: search, $options: 'i' } },
            ],
        }).distinct('_id');

        if (matchingQuoteIds.length === 0) {
            // No quotes match — return empty result immediately.
            return {
                meta: {
                    page: parseInt(page),
                    limit: parseInt(limit),
                    total: 0,
                    totalPage: 0,
                },
                data: [],
            };
        }

        // Intersect with any existing type filter.
        if (filter.$or) {
            // type='quote' or type='product' $or is already set — narrow it.
            filter.$and = [
                { $or: filter.$or },
                { quote: { $in: matchingQuoteIds } },
            ];
            delete filter.$or;
        } else {
            filter.quote = { $in: matchingQuoteIds };
        }
    }

    // Category filter — find matching quote IDs by category, then filter.
    // Category lives on the Quote doc (populated), so we resolve IDs first.
    if (category && category !== 'all' && type !== 'product') {
        const catQuoteIds = await Quote.find({ category }).distinct('_id');
        if (catQuoteIds.length === 0) {
            return {
                meta: { page: parseInt(page), limit: parseInt(limit), total: 0, totalPage: 0 },
                data: [],
            };
        }
        if (filter.$or) {
            filter.$and = [{ $or: filter.$or }, { quote: { $in: catQuoteIds } }];
            delete filter.$or;
        } else if (filter.$and) {
            filter.$and.push({ quote: { $in: catQuoteIds } });
        } else {
            filter.quote = { $in: catQuoteIds };
        }
    }

    const FAVORITE_QUOTE_FIELDS = 'text category author description image theme renderedImages editorData isGift giftDedication giftSenderName';

    // Build query
    let query = Favorite.find(filter)
        .populate('product', 'name price image description')
        .populate('quote', FAVORITE_QUOTE_FIELDS)
        .sort(sort)
        .skip(skip)
        .limit(limit);

    // Search in populated fields (if needed)
    // Note: Search in populated fields requires additional handling
    // This is a simplified version

    const [rawDocs, total] = await Promise.all([
        query.lean(),
        Favorite.countDocuments(filter),
    ]);

    // Filter out orphaned favorites where quote or product was deleted
    const data = type === 'quote'
        ? rawDocs.filter((item) => Boolean(item.quote))
        : type === 'product'
        ? rawDocs.filter((item) => Boolean(item.product))
        : rawDocs.filter((item) => Boolean(item.quote || item.product));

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
 * Get favorite by ID (with ownership check)
 */
const getFavoriteById = (id, userId) => {
    const FAVORITE_QUOTE_FIELDS = 'text category author description image theme renderedImages editorData isGift giftDedication giftSenderName';

    return Favorite.findOne({
        _id: id,
        user: userId,
        isDeleted: false,
    })
    .populate('product', 'name price image description')
    .populate('quote', FAVORITE_QUOTE_FIELDS);
};

/**
 * Delete favorite (hard delete for simplicity)
 */
const deleteFavorite = (id, userId, session = null) => {
    return Favorite.findOneAndDelete(
        {
            _id: id,
            user: userId,
        },
        session ? { session } : undefined
    );
};

/**
 * Soft delete favorite (keep for audit)
 */
const softDeleteFavorite = (id, userId, session = null) => {
    return Favorite.findOneAndUpdate(
        {
            _id: id,
            user: userId,
            isDeleted: false,
        },
        {
            isDeleted: true,
        },
        session ? { returnDocument: "after", session } : { returnDocument: "after" }
    );
};

/**
 * Delete favorite by reference (product or quote)
 */
const deleteFavoriteByReference = (userId, productId = null, quoteId = null, session = null) => {
    const filter = {
        user: userId,
        isDeleted: false,
    };
    
    if (productId) filter.product = productId;
    if (quoteId) filter.quote = quoteId;
    
    return Favorite.findOneAndDelete(filter, session ? { session } : undefined);
};

/**
 * Batch create favorites
 */
const batchCreateFavorites = async (userId, items, session = null) => {
    const favorites = items.map(item => ({
        user: userId,
        product: item.productId || null,
        quote: item.quoteId || null,
        type: item.productId ? 'product' : 'quote',
    }));

    return Favorite.insertMany(
        favorites,
        session ? { ordered: true, session } : { ordered: false }
    );
};

/**
 * Get favorite count by type
 */
const getFavoriteCountByType = async (userId, type = null, session = null) => {
    const filter = {
        user: userId,
        isDeleted: false,
    };
    
    if (type && ['product', 'quote'].includes(type)) {
        filter.type = type;
    }
    
    const query = Favorite.countDocuments(filter);
    if (session) query.session(session);
    return query;
};

/**
 * Find already-favorited active product IDs for a user in a single $in query.
 */
const findExistingProductFavoriteIds = async (userId, productIds, session = null) => {
    if (!productIds || productIds.length === 0) return new Set();

    const query = Favorite.find({
        user: userId,
        isDeleted: false,
        type: "product",
        product: { $in: productIds },
    }).select("product");

    if (session) query.session(session);
    const docs = await query.lean();
    return new Set(docs.map((doc) => doc.product.toString()));
};

/**
 * Check if multiple items are favorited
 */
const checkMultipleFavorites = async (userId, items) => {
    const results = [];
    
    for (const item of items) {
        const filter = {
            user: userId,
            isDeleted: false,
        };
        
        if (item.productId) filter.product = item.productId;
        if (item.quoteId) filter.quote = item.quoteId;
        
        const favorite = await Favorite.findOne(filter);
        results.push({
            ...item,
            isFavorite: !!favorite,
            favoriteId: favorite?._id || null,
        });
    }
    
    return results;
};

/**
 * Get favorites for a batch of quote ids (single query — avoids N+1).
 * Returns a Map of quoteId → favoriteId for the given user.
 */
const getFavoritesByQuoteIds = async (userId, quoteIds) => {
    if (!quoteIds || quoteIds.length === 0) return new Map();

    const favorites = await Favorite.find({
        user: userId,
        isDeleted: false,
        quote: { $in: quoteIds },
    }).select("quote _id");

    const map = new Map();
    for (const fav of favorites) {
        map.set(fav.quote.toString(), fav._id.toString());
    }
    return map;
};

export default {
    createFavorite,
    findFavorite,
    getUserFavorites,
    getFavoriteById,
    deleteFavorite,
    softDeleteFavorite,
    deleteFavoriteByReference,
    batchCreateFavorites,
    getFavoriteCountByType,
    findExistingProductFavoriteIds,
    checkMultipleFavorites,
    getFavoritesByQuoteIds,
};