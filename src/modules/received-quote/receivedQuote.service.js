import AppError from "../../utils/AppError.js";
import httpStatus from "../../constants/httpStatus.js";
import receivedQuoteRepository from "./receivedQuote.repository.js";
import categoryRepository from "../category/category.repository.js";
import quoteRepository from "../quote/quote.repository.js";
import subscriptionRepository from "../subscription/subscription.repository.js";
import streakService from "../streak/streak.service.js";
import favoriteRepository from "../favorite/favorite.repository.js";
import ScanHistory from "../scan/scan.model.js";
import Tag from "../tag/tag.model.js";
import User from "../../models/user.model.js";
import { getDayKey, getNextAvailableAt } from "../../utils/dateUtils.js";

// Canonical allowed free category slugs
const FREE_CATEGORY_SLUGS = ["inspiration", "inspire"];

// Digital-only lifetime trial reveal limit (users without a physical tag or Plus)
const DIGITAL_TRIAL_LIMIT = 3;
const ROLLING_24H_MS = 24 * 60 * 60 * 1000;

// Daily limits for the dashboard quote engine.
const DASHBOARD_DAILY_LIMITS = {
  free: 1,
  subscriber: 3,
};

// Resolve the CURRENT favorite state for a batch of received quotes using a
// single favorites query — the old isFavoriteSnapshot is never trusted alone.
const annotateFavorites = async (receivedQuotes, userId) => {
  if (!receivedQuotes || receivedQuotes.length === 0) return receivedQuotes;

  const quoteIds = receivedQuotes
    .filter((rq) => rq.quote)
    .map((rq) => rq.quote._id);

  const favoriteMap = await favoriteRepository.getFavoritesByQuoteIds(
    userId,
    quoteIds
  );

  return receivedQuotes.map((rq) => {
    const rqObj = rq.toObject ? rq.toObject() : rq;
    const quote = rqObj.quote;
    const quoteId = quote?._id?.toString();
    const quoteCat = quote?.category;
    const category = rqObj.category;
    const isGenericPool = !category || category.slug === "inspire" || category.slug === "inspiration" || rqObj.categorySlug === "inspire" || rqObj.categorySlug === "inspiration";

    let resolvedCategory = category;
    const isFreePlan = rqObj.metadata?.plan === "free";
    if (!isFreePlan && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase())) {
      resolvedCategory = {
        ...(category && typeof category === 'object' ? (category.toObject ? category.toObject() : category) : {}),
        name: quoteCat.charAt(0).toUpperCase() + quoteCat.slice(1),
        slug: quoteCat.toLowerCase(),
      };
    }

    return {
      ...rqObj,
      category: resolvedCategory,
      favorite: quoteId ? favoriteMap.has(quoteId) : false,
    };
  });
};

const saveReceivedQuote = async (payload) => {
  return receivedQuoteRepository.createReceivedQuote(payload);
};

const getLatestQuote = async (userId) => {
  const receivedQuote = await receivedQuoteRepository.getLatestReceivedQuote(
    userId
  );

  if (!receivedQuote) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "No received quotes found",
      "NO_RECEIVED_QUOTES"
    );
  }

  const [annotated] = await annotateFavorites([receivedQuote], userId);
  return annotated;
};

const getReceivedQuoteById = async (id, userId) => {
  const receivedQuote = await receivedQuoteRepository.getReceivedQuoteById(
    id,
    userId
  );

  if (!receivedQuote) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Received quote not found",
      "RECEIVED_QUOTE_NOT_FOUND"
    );
  }

  const [annotated] = await annotateFavorites([receivedQuote], userId);
  return annotated;
};

const getHistory = async (query, userId) => {
  const page = Number(query.page) || 1;
  const limit = Number(query.limit) || 10;
  const category = query.category || null;
  const source = query.source || null;

  const result = await receivedQuoteRepository.getUserHistory({
    userId,
    page,
    limit,
    category,
    source,
  });

  result.data = await annotateFavorites(result.data, userId);
  return result;
};

const getTodayHistory = async (userId, tz = null) => {
  const dayKey = getDayKey(tz);
  const result = await receivedQuoteRepository.getTodayReceivedQuotes(
    userId,
    dayKey
  );
  return annotateFavorites(result, userId);
};

const getStatistics = async (userId) => {
  return receivedQuoteRepository.getStatistics(userId);
};

// ===============================
// READ AGAIN
// ===============================

/**
 * Re-open an existing received quote.
 * Marks the quote as read, resolves the CURRENT favorite state, and returns
 * the complete quote. MUST NOT create a ReceivedQuote, change the streak,
 * consume daily usage, or advance the category cycle.
 */
const readAgain = async (receivedQuoteId, userId) => {
  let receivedQuote = await receivedQuoteRepository.getReceivedQuoteById(
    receivedQuoteId,
    userId
  );

  // Defensive fallback: if receivedQuoteId is a Quote._id, lookup user's received quote by quote
  if (!receivedQuote) {
    receivedQuote = await receivedQuoteRepository.getReceivedQuoteByQuoteId(
      receivedQuoteId,
      userId
    );
  }

  if (!receivedQuote) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Received quote not found",
      "RECEIVED_QUOTE_NOT_FOUND"
    );
  }

  if (!receivedQuote.quote) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "The quote for this record is no longer available",
      "QUOTE_NOT_FOUND"
    );
  }

  // Mark as read (idempotent — no duplicate history, no new doc).
  if (!receivedQuote.isRead) {
    await receivedQuoteRepository.updateReadStatus(
      receivedQuote._id,
      true,
      userId
    );
    receivedQuote.isRead = true;
  }

  // Resolve current favorite state from the Favorites module.
  const favoriteMap = await favoriteRepository.getFavoritesByQuoteIds(userId, [
    receivedQuote.quote._id,
  ]);
  const favoriteId = favoriteMap.get(receivedQuote.quote._id.toString()) || null;

  const quote = receivedQuote.quote;
  const category = receivedQuote.category;
  const quoteCat = quote?.category;
  const isGenericPool = !category || category.slug === "inspire" || category.slug === "inspiration" || receivedQuote.categorySlug === "inspire" || receivedQuote.categorySlug === "inspiration";

  const isFreePlan = receivedQuote.metadata?.plan === "free";
  const resolvedCategoryName = (!isFreePlan && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase()))
    ? quoteCat.charAt(0).toUpperCase() + quoteCat.slice(1)
    : (category?.name || receivedQuote.categorySlug || "Inspiration");

  const resolvedCategorySlug = (!isFreePlan && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase()))
    ? quoteCat.toLowerCase()
    : (category?.slug || receivedQuote.categorySlug || "inspiration");

  return {
    receivedQuoteId: receivedQuote._id,
    quote: {
      _id: quote._id,
      text: quote.text,
      author: quote.author || "MyInspireTag",
      description: quote.description || null,
      image: quote.image || null,
      theme: quote.theme || null,
      editorData: quote.editorData || null,
      renderedImages: quote.renderedImages || null,
    },
    category: {
      id: category?._id || null,
      name: resolvedCategoryName,
      slug: resolvedCategorySlug,
      icon: category?.icon || null,
      color: category?.color || null,
    },
    receivedAt: receivedQuote.receivedAt,
    favorite: !!favoriteId,
    favoriteId,
    isRead: true,
  };
};

// Pure rolling 24-hour cooldown evaluator (UTC epoch ms, timezone-independent).
// Returns { isInCooldown, nextAvailableAt, timeUntilResetMs }.
const evaluateRolling24hCooldown = (lastReceivedAt, nowMs = Date.now()) => {
  if (!lastReceivedAt) {
    return { isInCooldown: false, nextAvailableAt: null, timeUntilResetMs: 0 };
  }
  const lastMs = new Date(lastReceivedAt).getTime();
  if (!Number.isFinite(lastMs)) {
    return { isInCooldown: false, nextAvailableAt: null, timeUntilResetMs: 0 };
  }
  const elapsedMs = nowMs - lastMs;
  if (elapsedMs < ROLLING_24H_MS) {
    const nextMs = lastMs + ROLLING_24H_MS;
    return {
      isInCooldown: true,
      nextAvailableAt: new Date(nextMs).toISOString(),
      timeUntilResetMs: Math.max(0, nextMs - nowMs),
    };
  }
  return { isInCooldown: false, nextAvailableAt: null, timeUntilResetMs: 0 };
};

// Shared daily-usage & digital-trial resolution used by BOTH the receive engine
// and the dashboard home API, so limits stay consistent in one place.
const getDailyUsage = async (userId, tz = null) => {
  const plan = await resolvePlan(userId);
  const isPremium = plan === "subscriber";
  const dailyLimit = DASHBOARD_DAILY_LIMITS[plan];
  const dayKey = getDayKey(tz);

  const [ownedTag, userDoc, latestReceived] = await Promise.all([
    Tag.findOne({ owner: userId }).select("_id defaultCategory").lean(),
    User.findById(userId).select("digitalTrialRevealsUsed").lean(),
    receivedQuoteRepository.getLatestNonGiftReceivedQuote
      ? receivedQuoteRepository.getLatestNonGiftReceivedQuote(userId)
      : receivedQuoteRepository.getLatestReceivedQuote(userId),
  ]);

  const hasPhysicalTag = Boolean(ownedTag);
  const isDigitalOnly = !isPremium && !hasPhysicalTag;
  const digitalTrialUsed = Number(userDoc?.digitalTrialRevealsUsed || 0);
  const digitalTrialRemaining = isDigitalOnly
    ? Math.max(DIGITAL_TRIAL_LIMIT - digitalTrialUsed, 0)
    : null;
  const isTrialExhausted = isDigitalOnly && digitalTrialUsed >= DIGITAL_TRIAL_LIMIT;

  let usedToday = 0;
  let nextAvailableAt = null;

  if (isPremium) {
    usedToday = await receivedQuoteRepository.countToday(userId, dayKey);
    if (usedToday >= dailyLimit) {
      nextAvailableAt = getNextAvailableAt(tz);
    }
  } else {
    // Rolling 24-hour window for Free users (both physical tag & digital trial)
    const lastReceivedTimestamp = latestReceived?.receivedAt || latestReceived?.createdAt || null;
    const cooldown = evaluateRolling24hCooldown(lastReceivedTimestamp);
    if (cooldown.isInCooldown) {
      usedToday = 1;
      nextAvailableAt = cooldown.nextAvailableAt;
    }
  }

  const remainingToday = isTrialExhausted ? 0 : Math.max(dailyLimit - usedToday, 0);
  const isLimitReached = isTrialExhausted || usedToday >= dailyLimit;

  return {
    plan,
    dailyLimit,
    usedToday,
    remainingToday,
    isLimitReached,
    nextAvailableAt,
    dayKey,
    hasPhysicalTag,
    defaultCategory: ownedTag?.defaultCategory || null,
    isDigitalOnly,
    digitalTrialLimit: DIGITAL_TRIAL_LIMIT,
    digitalTrialUsed,
    digitalTrialRemaining,
    isTrialExhausted,
  };
};

// ===============================
// QUOTE RECEIVE ENGINE
// ===============================

// Resolve the plan for a user: subscriber when they hold an active/trialing
// subscriber subscription, otherwise free.
const resolvePlan = async (userId) => {
  if (!userId) return "free";

  const activeSubscriptions =
    await subscriptionRepository.findActiveSubscriptionsByUser(userId);
  if (activeSubscriptions && activeSubscriptions.length > 0) {
    return "subscriber";
  }

  const user = await User.findById(userId).select("isPremium subscriptionTier role");
  if (
    user?.isPremium ||
    user?.subscriptionTier === "subscriber" ||
    user?.role === "admin" ||
    user?.role === "moderator"
  ) {
    return "subscriber";
  }

  return "free";
};

// Resolve the quote category string/array filter for selection.
// Free users: STRICTLY limited to the allowed free category pool (inspiration/inspire).
// Premium users: can select any category, or if inspire/surprise-me is requested, pool from all categories (null).
const resolveQuoteCategory = (requestedSlug, isPremium, category) => {
  const isFreeRequest = !requestedSlug || FREE_CATEGORY_SLUGS.includes(requestedSlug.toLowerCase());

  if (!isPremium) {
    // If a free user attempts to access a premium category or any category outside the free pool
    if (category.isPremium || !isFreeRequest) {
      throw new AppError(
        httpStatus.FORBIDDEN,
        "This category requires a premium subscription",
        "PREMIUM_CATEGORY_REQUIRED"
      );
    }
    // Free tier strictly pulls ONLY from the allowed free category pool
    return FREE_CATEGORY_SLUGS;
  }

  // Subscriber tier:
  // "inspire" or "surprise-me" acts as surprise me (pools from all active categories)
  if (requestedSlug === "inspire" || requestedSlug === "surprise-me") {
    return null;
  }

  // Specific category requested by subscriber
  return category.slug;
};

// Execute one no-repeat selection pass.
// Returns { quote, cycle } or { exhausted: true } when every quote in the
// pool has already been received within the current cycle.
const selectQuoteFromPool = async (userId, categoryId, quoteCategory, cycle) => {
  const receivedIds = await receivedQuoteRepository.getReceivedQuoteIdsForCycle(
    userId,
    categoryId,
    cycle
  );

  const quote = await quoteRepository.getRandomQuoteByCategory(
    quoteCategory,
    receivedIds
  );

  if (quote) {
    return { quote, cycle };
  }

  const totalInCategory = await quoteRepository.countActiveQuotes(quoteCategory);

  if (totalInCategory > 0 && receivedIds.length < totalInCategory) {
    // Unavailable only when the pool is exhausted (every quote already received).
    return { exhausted: true };
  }

  // Cycle is complete (or pool is empty): restart from a fresh cycle.
  return { quote: null, cycle: cycle + 1 };
};

const receiveDashboardQuote = async (userId, categorySlug, tz = null) => {
  const usage = await getDailyUsage(userId, tz);
  const plan = usage.plan;
  const isPremium = plan === "subscriber";
  const dailyLimit = usage.dailyLimit;
  const dayKey = usage.dayKey;

  // 0. Digital-only lifetime trial enforcement (3 free lifetime reveals)
  if (usage.isDigitalOnly && usage.isTrialExhausted) {
    throw new AppError(
      httpStatus.FORBIDDEN,
      "You've used all 3 free digital reveals. Continue with MyInspireTag+ or get a physical MyInspireTag!",
      "DIGITAL_TRIAL_EXHAUSTED"
    );
  }

  // 1. Category lookup (support "surprise-me" for Plus, and respect physical tag defaultCategory for Free)
  const isSurpriseMe =
    isPremium && typeof categorySlug === "string" && categorySlug.toLowerCase() === "surprise-me";

  let effectiveSlug = categorySlug;
  if (!isPremium && usage.hasPhysicalTag && usage.defaultCategory && (!categorySlug || FREE_CATEGORY_SLUGS.includes(categorySlug.toLowerCase()))) {
    effectiveSlug = usage.defaultCategory;
  }

  const normalizedSlug =
    isSurpriseMe || effectiveSlug === "inspire" || !effectiveSlug
      ? "inspiration"
      : effectiveSlug;
  const category = (await categoryRepository.findBySlug(normalizedSlug))
    || (await categoryRepository.findBySlug("inspire"));

  if (!category) {
    throw new AppError(
      httpStatus.NOT_FOUND,
      "Category not found",
      "CATEGORY_NOT_FOUND"
    );
  }

  if (!category.isActive) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      "Category is not active",
      "CATEGORY_INACTIVE"
    );
  }

  const slug = isSurpriseMe ? "surprise-me" : (category.slug || normalizedSlug);
  let quoteCategory;
  if (!isPremium && usage.hasPhysicalTag && usage.defaultCategory && slug.toLowerCase() === usage.defaultCategory.toLowerCase()) {
    quoteCategory = usage.defaultCategory;
  } else {
    quoteCategory = resolveQuoteCategory(slug, isPremium, category);
  }

  // 2. Daily / rolling 24h limit
  const todayCount = usage.usedToday;

  if (usage.isLimitReached) {
    const appErr = new AppError(
      httpStatus.TOO_MANY_REQUESTS,
      isPremium
        ? "You've reached your daily quote limit. Come back tomorrow!"
        : "Your next quote will be available after 24 hours.",
      "DAILY_LIMIT_REACHED"
    );
    appErr.nextResetTime = usage.nextAvailableAt || null;
    throw appErr;
  }

  // 2.1. Check if user already scanned a tag today without a ReceivedQuote (Fail-safe bridge)
  if (todayCount === 0) {
    try {
      const todayScan = await ScanHistory.findOne({
        user: userId,
        scanDateKey: dayKey,
        quote: { $ne: null },
      }).populate("quote").sort({ createdAt: -1 });

      if (todayScan?.quote && todayScan.quote.isActive !== false) {
        const scanQuote = todayScan.quote;
        const scanQuoteCat = scanQuote.category?.toLowerCase() || "";
        const isScanInFreePool =
          FREE_CATEGORY_SLUGS.includes(scanQuoteCat) ||
          (Boolean(usage.defaultCategory) && scanQuoteCat === usage.defaultCategory.toLowerCase());

        // For free users, only bridge if the scan quote belongs to the free category pool
        if (isPremium || isScanInFreePool) {
          const categoryId = category._id;
          const currentCycle = await receivedQuoteRepository.getCurrentCycle(userId, categoryId);

          const receivedQuote = await receivedQuoteRepository.createReceivedQuote({
            user: userId,
            quote: scanQuote._id,
            category: categoryId,
            categorySlug: category.slug,
            receivedAt: new Date(),
            source: "scan",
            dayKey,
            isRead: true,
            isFavoriteSnapshot: false,
            cycle: currentCycle || 1,
            metadata: {
              plan,
              categorySlug: category.slug,
              quoteCategory: Array.isArray(quoteCategory) ? quoteCategory.join(",") : (quoteCategory || "inspire"),
              fromScanBridge: true,
            },
          });

          const streak = await streakService.updateStreakAfterReceive(
            userId,
            receivedQuote.receivedAt,
            tz
          );

          const remainingToday = dailyLimit - 1;
          const quoteCat = scanQuote.category;
          const isGenericPool = slug === "inspire" || slug === "inspiration" || !category || category.slug === "inspire" || category.slug === "inspiration";

          const resolvedCategoryName = (isPremium && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase()))
            ? quoteCat.charAt(0).toUpperCase() + quoteCat.slice(1)
            : category.name;

          const resolvedCategorySlug = (isPremium && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase()))
            ? quoteCat.toLowerCase()
            : category.slug;

          return {
            _id: receivedQuote._id,
            quote: {
              _id: scanQuote._id,
              text: scanQuote.text,
              author: scanQuote.author || "MyInspireTag",
              description: scanQuote.description || null,
              image: scanQuote.image || null,
              theme: scanQuote.theme || null,
              editorData: scanQuote.editorData || null,
              renderedImages: scanQuote.renderedImages || null,
            },
            category: {
              _id: category._id,
              name: resolvedCategoryName,
              slug: resolvedCategorySlug,
              icon: category.icon,
              color: category.color,
            },
            receivedAt: receivedQuote.receivedAt,
          remainingToday,
          dailyLimit,
          streak: streak
            ? {
                current: streak.current,
                longest: streak.longest,
                lastReceivedDate: streak.lastReceivedDate,
                todayCounted: streak.lastReceivedDate === dayKey,
              }
            : null,
          };
        }
      }
    } catch (bridgeErr) {
      // Fall through to normal quote selection if bridge fails
    }
  }

  // 2.2 Atomically reserve a lifetime digital-trial reveal slot before quote selection
  // Prevents concurrent requests from exceeding DIGITAL_TRIAL_LIMIT (3)
  let updatedTrialUsed = usage.digitalTrialUsed;
  let digitalTrialSlotReserved = false;
  if (usage.isDigitalOnly) {
    const reservedUser = await User.findOneAndUpdate(
      {
        _id: userId,
        $or: [
          { digitalTrialRevealsUsed: { $lt: DIGITAL_TRIAL_LIMIT } },
          { digitalTrialRevealsUsed: { $exists: false } },
          { digitalTrialRevealsUsed: null },
        ],
      },
      { $inc: { digitalTrialRevealsUsed: 1 } },
      { returnDocument: "after" }
    );
    if (!reservedUser) {
      const appErr = new AppError(
        httpStatus.FORBIDDEN,
        "You've completed your 3 free reveals. Continue with MyInspireTag+ or get a physical tag.",
        "DIGITAL_TRIAL_EXHAUSTED"
      );
      appErr.meta = {
        isDigitalOnly: true,
        digitalTrialLimit: DIGITAL_TRIAL_LIMIT,
        digitalTrialUsed: DIGITAL_TRIAL_LIMIT,
        digitalTrialRemaining: 0,
        isTrialExhausted: true,
      };
      throw appErr;
    }
    digitalTrialSlotReserved = true;
    updatedTrialUsed = Number(reservedUser.digitalTrialRevealsUsed || 1);
  }

  // 3. First-reveal Hero Quote preference + no-repeat selection
  const categoryId = category._id;
  let selection;
  let receivedQuote;
  try {
    const currentCycle = await receivedQuoteRepository.getCurrentCycle(
      userId,
      categoryId
    );

    selection = { quote: null, cycle: currentCycle };
    const isFirstEverDigitalReveal = usage.isDigitalOnly && updatedTrialUsed === 1;
    if (isFirstEverDigitalReveal) {
      const heroQuote = await quoteRepository.getHeroQuoteByCategory(quoteCategory, []);
      if (heroQuote) {
        selection = { quote: heroQuote, cycle: currentCycle };
      }
    }

    if (!selection.quote) {
      selection = await selectQuoteFromPool(
        userId,
        categoryId,
        quoteCategory,
        currentCycle
      );
    }

    if (selection.exhausted) {
      throw new AppError(
        httpStatus.NOT_FOUND,
        "No available quotes in this category right now",
        "NO_QUOTES_AVAILABLE"
      );
    }

    if (!selection.quote) {
      // Cycle complete — restart with a fresh cycle
      selection = await selectQuoteFromPool(
        userId,
        categoryId,
        quoteCategory,
        selection.cycle
      );
    }

    if (!selection.quote) {
      throw new AppError(
        httpStatus.NOT_FOUND,
        "No available quotes in this category right now",
        "NO_QUOTES_AVAILABLE"
      );
    }

    // 4. Persist
    receivedQuote = await receivedQuoteRepository.createReceivedQuote({
      user: userId,
      quote: selection.quote._id,
      category: categoryId,
      categorySlug: category.slug,
      receivedAt: new Date(),
      source: "dashboard",
      dayKey,
      isRead: false,
      isFavoriteSnapshot: false,
      cycle: selection.cycle,
      metadata: {
        plan,
        categorySlug: category.slug,
        quoteCategory: Array.isArray(quoteCategory) ? quoteCategory.join(",") : (quoteCategory || "inspire"),
      },
    });
  } catch (err) {
    if (digitalTrialSlotReserved) {
      await User.findByIdAndUpdate(userId, { $inc: { digitalTrialRevealsUsed: -1 } }).catch(() => {});
    }
    throw err;
  }

  // 5. Streak — only after the quote is successfully saved.
  // Increases once per day, driven exclusively by new dashboard receives.
  const streak = await streakService.updateStreakAfterReceive(
    userId,
    receivedQuote.receivedAt,
    tz
  );

  const remainingToday = dailyLimit - (todayCount + 1);

  const quoteCat = selection.quote?.category;
  const isGenericPool = slug === "inspire" || slug === "inspiration" || !category || category.slug === "inspire" || category.slug === "inspiration";

  const resolvedCategoryName = (isPremium && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase()))
    ? quoteCat.charAt(0).toUpperCase() + quoteCat.slice(1)
    : category.name;

  const resolvedCategorySlug = (isPremium && isGenericPool && quoteCat && !FREE_CATEGORY_SLUGS.includes(quoteCat.toLowerCase()))
    ? quoteCat.toLowerCase()
    : category.slug;

  return {
    _id: receivedQuote._id,
    quote: {
      _id: selection.quote._id,
      text: selection.quote.text,
      author: selection.quote.author || "MyInspireTag",
      description: selection.quote.description || null,
      image: selection.quote.image || null,
      theme: selection.quote.theme || null,
      editorData: selection.quote.editorData || null,
      renderedImages: selection.quote.renderedImages || null,
    },
    category: {
      _id: category._id,
      name: resolvedCategoryName,
      slug: resolvedCategorySlug,
      icon: category.icon,
      color: category.color,
    },
    receivedAt: receivedQuote.receivedAt,
    remainingToday,
    dailyLimit,
    usedToday: todayCount + 1,
    isDigitalOnly: usage.isDigitalOnly,
    digitalTrialLimit: DIGITAL_TRIAL_LIMIT,
    digitalTrialUsed: updatedTrialUsed,
    digitalTrialRemaining: usage.isDigitalOnly ? Math.max(DIGITAL_TRIAL_LIMIT - updatedTrialUsed, 0) : null,
    isTrialExhausted: usage.isDigitalOnly && updatedTrialUsed >= DIGITAL_TRIAL_LIMIT,
    streak: streak
      ? {
          current: streak.current,
          longest: streak.longest,
          lastReceivedDate: streak.lastReceivedDate,
          todayCounted: streak.lastReceivedDate === dayKey,
        }
      : null,
  };
};

export default {
  saveReceivedQuote,
  getLatestQuote,
  getReceivedQuoteById,
  getHistory,
  getTodayHistory,
  getStatistics,
  getDailyUsage,
  evaluateRolling24hCooldown,
  readAgain,
  receiveDashboardQuote,
};
