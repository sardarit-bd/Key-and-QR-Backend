import mongoose from "mongoose";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import logger from "../../utils/logger.js";
import favoriteRepository from "./favorite.repository.js";
import productRepository from "../product/product.repository.js";
import quoteRepository from "../quote/quote.repository.js";
import activityService from "../activity/activity.service.js";
import subscriptionService from "../subscription/subscription.service.js";
import FavoriteQuota from "./favoriteQuota.model.js";

// Free user product favorites cap (quotes are unlimited for all registered users)
const FREE_PRODUCT_FAVORITES_CAP = 50;

/**
 * Run a product-favorite mutation inside a MongoDB transaction when connected to a replica set,
 * guaranteeing ACID consistency between `favorites` and `favoritequotas` (eliminates first-time
 * init races and partial-write counter drift). Falls back cleanly when no replica-set DB is
 * connected (e.g., standalone dev or unit tests).
 */
const runWithOptionalTransaction = async (work) => {
    if (mongoose.connection?.readyState !== 1) {
        return work(null);
    }

    let session = null;
    try {
        session = await mongoose.startSession();
    } catch {
        return work(null);
    }

    try {
        let result;
        await session.withTransaction(async () => {
            result = await work(session);
        });
        return result;
    } catch (err) {
        // Standalone MongoDB without replica set throws code 20 (IllegalOperation)
        if (
            err?.code === 20 ||
            String(err?.message || "").includes("Transaction numbers are only allowed on a replica set")
        ) {
            return work(null);
        }
        throw err;
    } finally {
        await session.endSession();
    }
};

/**
 * Helper: Check whether the user currently has an active subscriber subscription
 */
const hasActiveUserSubscription = async (userId) => {
    const subscriptions = await subscriptionService.getMySubscriptions(userId);
    return subscriptions.some(
        (s) => s.subscriptionType === "subscriber" && ["active", "trialing", "past_due"].includes(s.status)
    );
};

/**
 * Ensure the user's atomic FavoriteQuota document exists.
 * Inside a transaction, a concurrent first-time initializer triggers WriteConflict/11000
 * which causes session.withTransaction() to retry against the committed quota document.
 */
const ensureProductQuotaDoc = async (userId, session = null) => {
    const existsQuery = FavoriteQuota.exists({ user: userId });
    if (session && typeof existsQuery?.session === "function") {
        existsQuery.session(session);
    }
    const exists = await existsQuery;
    if (exists) return;

    const actualProductCount = await favoriteRepository.getFavoriteCountByType(
        userId,
        "product",
        session
    );

    try {
        if (session) {
            await FavoriteQuota.create(
                [{ user: userId, activeProductCount: actualProductCount }],
                { session, ordered: true }
            );
        } else {
            await FavoriteQuota.create({
                user: userId,
                activeProductCount: actualProductCount,
            });
        }
    } catch (err) {
        // Outside a transaction, ignore duplicate key if a concurrent initializer won;
        // inside a transaction, rethrow so MongoDB aborts & retries cleanly on the committed doc.
        if (!session && err?.code === 11000) {
            return;
        }
        throw err;
    }
};

/**
 * Atomically reserve `delta` product favorite slots for a Free user.
 * Uses MongoDB single-document conditional findOneAndUpdate so concurrent requests are strictly serialized.
 */
const reserveFreeProductSlots = async (userId, delta, session = null) => {
    if (delta <= 0) return;
    if (delta > FREE_PRODUCT_FAVORITES_CAP) {
        throw new AppError(
            httpStatus.FORBIDDEN,
            `Free users can save up to ${FREE_PRODUCT_FAVORITES_CAP} product favorites. Upgrade to Premium for unlimited favorites.`
        );
    }

    await ensureProductQuotaDoc(userId, session);

    const reserved = await FavoriteQuota.findOneAndUpdate(
        {
            user: userId,
            activeProductCount: { $lte: FREE_PRODUCT_FAVORITES_CAP - delta },
        },
        {
            $inc: { activeProductCount: delta },
        },
        session ? { returnDocument: "after", session } : { returnDocument: "after" }
    );

    if (!reserved) {
        throw new AppError(
            httpStatus.FORBIDDEN,
            `Free users can save up to ${FREE_PRODUCT_FAVORITES_CAP} product favorites. Upgrade to Premium for unlimited favorites.`
        );
    }
};

/**
 * Release previously reserved product favorite slots on insert failure / rollback (non-tx path).
 * Never silently swallows DB write errors: logs structured consistency alert and attempts one reconciliation.
 */
const releaseProductSlots = async (userId, delta) => {
    if (delta <= 0) return;
    try {
        await FavoriteQuota.updateOne(
            { user: userId, activeProductCount: { $gte: delta } },
            { $inc: { activeProductCount: -delta } }
        );
    } catch (err) {
        logger.error("FavoriteQuota consistency error: failed to release reserved product slots", {
            userId: userId?.toString?.() || userId,
            delta,
            error: err.message,
        });
        // Single bounded reconciliation attempt against live active product count
        try {
            const actualCount = await favoriteRepository.getFavoriteCountByType(userId, "product");
            await FavoriteQuota.updateOne(
                { user: userId },
                { $set: { activeProductCount: actualCount } }
            );
        } catch (reconcileErr) {
            logger.error("FavoriteQuota reconciliation failed after release error", {
                userId: userId?.toString?.() || userId,
                error: reconcileErr.message,
            });
            throw reconcileErr;
        }
    }
};

/**
 * Keep FavoriteQuota in sync when a Plus subscriber adds products or any user removes a product favorite.
 * Ensures quota doc exists first so concurrent first-time add + remove never drops a decrement.
 */
const adjustProductQuota = async (userId, delta, session = null) => {
    if (!delta) return;

    await ensureProductQuotaDoc(userId, session);

    const filter = delta > 0
        ? { user: userId }
        : { user: userId, activeProductCount: { $gte: Math.abs(delta) } };

    try {
        await FavoriteQuota.updateOne(
            filter,
            { $inc: { activeProductCount: delta } },
            session ? { session } : undefined
        );
    } catch (err) {
        logger.error("FavoriteQuota consistency error: failed to adjust product quota", {
            userId: userId?.toString?.() || userId,
            delta,
            error: err.message,
        });
        if (session) {
            throw err;
        }
        // Single bounded reconciliation against live active product count when outside a transaction
        const actualCount = await favoriteRepository.getFavoriteCountByType(userId, "product");
        await FavoriteQuota.updateOne(
            { user: userId },
            { $set: { activeProductCount: actualCount } }
        );
    }
};

/**
 * Add a favorite (Product or Quote)
 * 
 * Flow:
 * 1. Validate input (productId or quoteId)
 * 2. Check if item exists
 * 3. Check if already favorited
 * 4. Check favorites cap for free users
 * 5. Create favorite
 */
const addFavorite = async (userId, { productId, quoteId }) => {
    // Validate: Must have either product or quote
    if (!productId && !quoteId) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "Either productId or quoteId is required"
        );
    }

    // Validate: Cannot have both
    if (productId && quoteId) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "Cannot favorite both product and quote at the same time"
        );
    }

    // Check if already favorited
    const existing = await favoriteRepository.findFavorite(
        userId,
        productId,
        quoteId
    );

    if (existing) {
        throw new AppError(
            httpStatus.CONFLICT,
            "Item is already in favorites"
        );
    }

    // Validate existence BEFORE reserving quota slots
    let itemName = '';
    if (productId) {
        const product = await productRepository.getProductById(productId);
        if (!product) {
            throw new AppError(httpStatus.NOT_FOUND, "Product not found");
        }
        itemName = product.name;
    }

    if (quoteId) {
        const quote = await quoteRepository.findById(quoteId);
        if (!quote) {
            throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
        }
        itemName = quote.text.substring(0, 50);
    }

    // Atomic product favorites cap for Free users (quotes & gift dedications are unlimited)
    let favorite;
    if (productId) {
        const hasActiveSubscription = await hasActiveUserSubscription(userId);
        favorite = await runWithOptionalTransaction(async (session) => {
            let reservedFreeSlot = false;
            if (!hasActiveSubscription) {
                await reserveFreeProductSlots(userId, 1, session);
                reservedFreeSlot = true;
            } else {
                await adjustProductQuota(userId, 1, session);
            }

            try {
                return await favoriteRepository.createFavorite(
                    {
                        user: userId,
                        product: productId,
                        quote: null,
                        type: "product",
                    },
                    session
                );
            } catch (createErr) {
                // In non-tx fallback, release reserved/adjusted slot while preserving the original error
                if (!session) {
                    try {
                        if (reservedFreeSlot) {
                            await releaseProductSlots(userId, 1);
                        } else {
                            await adjustProductQuota(userId, -1, null);
                        }
                    } catch (rollbackErr) {
                        logger.error("FavoriteQuota rollback error after createFavorite failure", {
                            userId: userId?.toString?.() || userId,
                            error: rollbackErr.message,
                        });
                    }
                }
                throw createErr;
            }
        });
    } else {
        favorite = await favoriteRepository.createFavorite({
            user: userId,
            product: null,
            quote: quoteId,
            type: "quote",
        });
    }

    // Populate for response
    const populatedFavorite = await favoriteRepository.getFavoriteById(
        favorite._id,
        userId
    );

    // Log activity for dashboard
    try {
        await activityService.logActivity({
            userId,
            type: 'favorite_added',
            targetType: productId ? 'product' : 'quote',
            targetId: productId || quoteId,
            description: `Added "${itemName}" to favorites`,
            metadata: {
                favoriteId: favorite._id,
                productId: productId || null,
                quoteId: quoteId || null,
            },
        });
    } catch (error) {
        // Non-blocking: Don't fail if activity logging fails
        console.error('Failed to log favorite activity:', error);
    }

    return populatedFavorite;
};

/**
 * Get user favorites with pagination and filtering
 */
const getUserFavorites = async (userId, options = {}) => {
    const {
        page = 1,
        limit = 10,
        type = null,
        sortBy = 'createdAt',
        sortOrder = 'desc',
        search = '',
        category = '',
    } = options;

    return favoriteRepository.getUserFavorites(userId, {
        page,
        limit,
        type,
        sortBy,
        sortOrder,
        search,
        category,
    });
};

/**
 * Remove a favorite (hard delete)
 */
const removeFavorite = async (favoriteId, userId) => {
    // Get favorite before deletion for activity logging
    const favorite = await favoriteRepository.getFavoriteById(favoriteId, userId);

    if (!favorite) {
        // Idempotent: Return null if already removed
        return null;
    }

    // Delete (wrap product deletion + quota decrement in transaction when available)
    const isProductFavorite = Boolean(favorite.type === 'product' || favorite.product);
    const deleted = isProductFavorite
        ? await runWithOptionalTransaction(async (session) => {
              // Ensure quota doc exists before deletion so concurrent first-time add + remove never drifts
              await ensureProductQuotaDoc(userId, session);
              const removed = await favoriteRepository.deleteFavorite(favoriteId, userId, session);
              if (!removed) return null;
              await adjustProductQuota(userId, -1, session);
              return removed;
          })
        : await favoriteRepository.deleteFavorite(favoriteId, userId);

    if (!deleted) {
        return null;
    }

    // Log activity
    try {
        const itemName = favorite.product?.name ||
            (favorite.quote?.text || '').substring(0, 50) ||
            'Favorite';

        await activityService.logActivity({
            userId,
            type: 'favorite_removed',
            targetType: favorite.type || 'unknown',
            targetId: favorite.product?._id || favorite.quote?._id || favoriteId,
            description: `Removed "${itemName}" from favorites`,
            metadata: {
                favoriteId: favorite._id,
                productId: favorite.product?._id || null,
                quoteId: favorite.quote?._id || null,
            },
        });
    } catch (error) {
        // Non-blocking
        console.error('Failed to log favorite removal activity:', error);
    }

    return deleted;
};

/**
 * Remove favorite by reference (product or quote)
 */
const removeFavoriteByReference = async (userId, productId = null, quoteId = null) => {
    if (!productId && !quoteId) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "Either productId or quoteId is required"
        );
    }

    // Get favorite before deletion
    const favorite = await favoriteRepository.findFavorite(
        userId,
        productId,
        quoteId
    );

    if (!favorite) {
        // Idempotent
        return null;
    }

    // Delete (wrap product deletion + quota decrement in transaction when available)
    const isProductFavorite = Boolean(productId || favorite.type === 'product' || favorite.product);
    const deleted = isProductFavorite
        ? await runWithOptionalTransaction(async (session) => {
              await ensureProductQuotaDoc(userId, session);
              const removed = await favoriteRepository.deleteFavoriteByReference(
                  userId,
                  productId,
                  quoteId,
                  session
              );
              if (!removed) return null;
              await adjustProductQuota(userId, -1, session);
              return removed;
          })
        : await favoriteRepository.deleteFavoriteByReference(
              userId,
              productId,
              quoteId
          );

    if (!deleted) {
        return null;
    }

    // Log activity (similar to above)
    try {
        const itemName = deleted.product?.name ||
            (deleted.quote?.text || '').substring(0, 50) ||
            'Favorite';

        await activityService.logActivity({
            userId,
            type: 'favorite_removed',
            targetType: deleted.type || 'unknown',
            targetId: deleted.product?._id || deleted.quote?._id || deleted._id,
            description: `Removed "${itemName}" from favorites`,
            metadata: {
                favoriteId: deleted._id,
                productId: deleted.product?._id || null,
                quoteId: deleted.quote?._id || null,
            },
        });
    } catch (error) {
        console.error('Failed to log favorite removal activity:', error);
    }

    return deleted;
};

/**
 * Check if item is favorited
 */
const isFavorite = async (userId, productId = null, quoteId = null) => {
    if (!productId && !quoteId) {
        return { exists: false, favoriteId: null };
    }

    const favorite = await favoriteRepository.findFavorite(
        userId,
        productId,
        quoteId
    );

    return {
        exists: !!favorite,
        favoriteId: favorite?._id || null,
    };
};

/**
 * Get favorite by ID with ownership validation
 */
const getFavoriteById = async (favoriteId, userId) => {
    const favorite = await favoriteRepository.getFavoriteById(favoriteId, userId);
    if (!favorite) {
        throw new AppError(httpStatus.NOT_FOUND, "Favorite not found");
    }
    return favorite;
};

/**
 * Batch add favorites
 */
const batchAddFavorites = async (userId, items) => {
    if (!items || items.length === 0) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "At least one item is required"
        );
    }

    // Validate each item & deduplicate products within the incoming batch
    const validatedItems = [];
    const seenBatchProductIds = new Set();
    for (const item of items) {
        if (item.productId && item.quoteId) {
            throw new AppError(
                httpStatus.BAD_REQUEST,
                "Cannot favorite both product and quote at the same time"
            );
        } else if (item.productId) {
            const pidStr = item.productId.toString();
            if (seenBatchProductIds.has(pidStr)) {
                continue;
            }
            const product = await productRepository.getProductById(item.productId);
            if (!product) {
                throw new AppError(
                    httpStatus.NOT_FOUND,
                    `Product ${item.productId} not found`
                );
            }
            seenBatchProductIds.add(pidStr);
            validatedItems.push({
                productId: item.productId,
                quoteId: null,
            });
        } else if (item.quoteId) {
            const quote = await quoteRepository.findById(item.quoteId);
            if (!quote) {
                throw new AppError(
                    httpStatus.NOT_FOUND,
                    `Quote ${item.quoteId} not found`
                );
            }
            validatedItems.push({
                productId: null,
                quoteId: item.quoteId,
            });
        } else {
            throw new AppError(
                httpStatus.BAD_REQUEST,
                "Each item must have productId or quoteId"
            );
        }
    }

    // If batch has no products (quotes only), insert directly without touching product quota
    if (seenBatchProductIds.size === 0) {
        return favoriteRepository.batchCreateFavorites(userId, validatedItems);
    }

    const hasActiveSubscription = await hasActiveUserSubscription(userId);

    return runWithOptionalTransaction(async (session) => {
        // Single $in query to exclude already-favorited products (prevents duplicate-key batch failure)
        const existingProductIds = await favoriteRepository.findExistingProductFavoriteIds(
            userId,
            Array.from(seenBatchProductIds),
            session
        );

        const itemsToInsert = validatedItems.filter(
            (item) => !item.productId || !existingProductIds.has(item.productId.toString())
        );

        const newProductsCount = itemsToInsert.filter((item) => Boolean(item.productId)).length;

        if (itemsToInsert.length === 0) {
            return [];
        }

        let reservedBatchSlots = 0;
        if (newProductsCount > 0 && !hasActiveSubscription) {
            await reserveFreeProductSlots(userId, newProductsCount, session);
            reservedBatchSlots = newProductsCount;
        }

        try {
            const created = await favoriteRepository.batchCreateFavorites(
                userId,
                itemsToInsert,
                session
            );
            const insertedProductsCount = Array.isArray(created)
                ? created.filter((doc) => doc?.type === "product" || doc?.product).length
                : 0;

            if (reservedBatchSlots > 0 && insertedProductsCount < reservedBatchSlots) {
                if (session) {
                    await adjustProductQuota(userId, -(reservedBatchSlots - insertedProductsCount), session);
                } else {
                    await releaseProductSlots(userId, reservedBatchSlots - insertedProductsCount);
                }
            }

            if (hasActiveSubscription && insertedProductsCount > 0) {
                await adjustProductQuota(userId, insertedProductsCount, session);
            }

            return created;
        } catch (batchErr) {
            // Outside a transaction, reconcile quota against actual insertedDocs for BOTH Free and Plus users,
            // then rethrow the original error. Inside a transaction, abort automatically rolls back all writes.
            if (!session) {
                const insertedDocs = Array.isArray(batchErr?.insertedDocs) ? batchErr.insertedDocs : [];
                const insertedProductsCount = insertedDocs.filter(
                    (doc) => doc?.type === "product" || doc?.product
                ).length;

                try {
                    if (reservedBatchSlots > 0) {
                        const unusedSlots = Math.max(0, reservedBatchSlots - insertedProductsCount);
                        if (unusedSlots > 0) {
                            await releaseProductSlots(userId, unusedSlots);
                        }
                    } else if (hasActiveSubscription && insertedProductsCount > 0) {
                        await adjustProductQuota(userId, insertedProductsCount, null);
                    }
                } catch (reconcileErr) {
                    logger.error("FavoriteQuota consistency error during batch failure recovery", {
                        userId: userId?.toString?.() || userId,
                        error: reconcileErr.message,
                    });
                }
            }
            throw batchErr;
        }
    });
};

/**
 * Get favorite statistics for user
 */
const getFavoriteStats = async (userId) => {
    const [productCount, quoteCount] = await Promise.all([
        favoriteRepository.getFavoriteCountByType(userId, 'product'),
        favoriteRepository.getFavoriteCountByType(userId, 'quote'),
    ]);

    return {
        total: productCount + quoteCount,
        products: productCount,
        quotes: quoteCount,
    };
};

/**
 * Check multiple favorites at once
 */
const checkMultipleFavorites = async (userId, items) => {
    return favoriteRepository.checkMultipleFavorites(userId, items);
};

export default {
    addFavorite,
    getUserFavorites,
    removeFavorite,
    removeFavoriteByReference,
    isFavorite,
    getFavoriteById,
    batchAddFavorites,
    getFavoriteStats,
    checkMultipleFavorites,
};