import Order from "../order/order.model.js";
import QuoteAssignment from "../quoteAssignment/quoteAssignment.model.js";
import scanRepository from "../scan/scan.repository.js";
import {
    isValidPreClaimInitialScan,
    buildFallbackLatestReceivedQuoteFromScan,
} from "../order/giftClaimInitialQuote.utils.js";
import Tag from "../tag/tag.model.js";
import Quote from "../quote/quote.model.js";
import Favorite from "../favorite/favorite.model.js";
import Subscription from "../subscription/subscription.model.js";
import heroRepository from "../hero/hero.repository.js";
import activityService from "./activity.service.js";
import authRepository from "../auth/auth.repository.js";
import logger from "../../utils/logger.js";
import receivedQuoteService from "../received-quote/receivedQuote.service.js";
import receivedQuoteRepository from "../received-quote/receivedQuote.repository.js";
import categoryRepository from "../category/category.repository.js";
import favoriteRepository from "../favorite/favorite.repository.js";
import streakService from "../streak/streak.service.js";

/**
 * Dashboard Service
 * Provides unified dashboard data for authenticated users
 */
class DashboardService {
    /**
     * Generate a server-side truncated preview for dashboard cards.
     */
    buildPreviewText(text, maxLength = 120) {
        if (!text) return "";
        const trimmed = text.trim();
        if (trimmed.length <= maxLength) return trimmed;
        return `${trimmed.slice(0, maxLength).trimEnd()}...`;
    }

    /**
     * Resolve which categories are available to the user today.
     * Free users: only Inspire. Subscribers: all active categories
     * (locked only when today's limit is reached).
     */
    buildAvailableCategories(categories, plan, isLimitReached) {
        return categories.map((category) => {
            const isPremium = !!category.isPremium;
            const isInspire = category.slug === "inspire" || category.slug === "inspiration";

            let isLocked = false;
            let lockedReason = null;

            if (plan === "free") {
                if (!isInspire) {
                    isLocked = true;
                    lockedReason = "premium";
                } else if (isLimitReached) {
                    isLocked = true;
                    lockedReason = "daily-limit";
                }
            } else {
                if (isLimitReached) {
                    isLocked = true;
                    lockedReason = "daily-limit";
                }
            }

            return {
                id: category._id,
                name: category.name,
                slug: category.slug,
                description: category.description || null,
                icon: category.icon || null,
                iconType: category.iconType || null,
                iconUrl: category.iconUrl || null,
                color: category.color,
                count: category.quoteCount || 0,
                quoteCount: category.quoteCount || 0,
                isPremium,
                isLocked,
                isAvailableToday: !isLocked,
            };
        });
    }

    /**
     * NEW dashboard home — SINGLE aggregated endpoint.
     * GET /api/v1/dashboard/home
     */
    async getHomeData(userId, tz = null) {
        const [
            latestReceivedQuote,
            dailyUsage,
            receivedStats,
            favoriteCount,
            categories,
            historyDates,
            user,
            scanStats,
            giftedCount,
            ownedTagDocs,
            pendingGiftOrdersCount,
            subscription,
        ] = await Promise.all([
            receivedQuoteRepository.getLatestNonGiftReceivedQuote(userId),
            receivedQuoteService.getDailyUsage(userId, tz),
            receivedQuoteRepository.getStatistics(userId),
            favoriteRepository.getFavoriteCountByType(userId, "quote"),
            categoryRepository.getAllCategories({ page: 1, limit: 100, includeInactive: false }),
            receivedQuoteRepository.getUserHistoryDates(userId),
            authRepository.findUserById(userId),
            scanRepository.getUserScanStats(userId),
            Tag.countDocuments({
                owner: userId,
                isActive: true,
                personalMessage: { $ne: null, $ne: "" },
            }),
            // Single source of truth for owned/claimed physical tags: Tag.owner === userId && isActive === true.
            // Never count unpaid orders or unclaimed gift tags bought for other recipients.
            Tag.find({
                owner: userId,
                isActive: true,
            })
                .select("_id tagCode isActivated activatedAt defaultCategory subscriptionType giftClaimedAt resetAt createdAt")
                .sort({ activatedAt: -1, createdAt: -1 })
                .lean(),
            Order.countDocuments({
                user: userId,
                purchaseType: "gift",
                paymentStatus: "paid",
                giftStatus: { $in: ["pending_claim", "partially_claimed"] },
            }),
            Subscription.findOne({
                user: userId,
                status: { $in: ["active", "trialing", "past_due"] },
                subscriptionType: "subscriber",
            }).lean(),
        ]);

        const ownedTags = (ownedTagDocs || []).map((t) => ({
            id: t._id.toString(),
            tagCode: t.tagCode,
            isActivated: Boolean(t.isActivated),
            activatedAt: t.activatedAt || null,
            isClaimedGift: Boolean(t.giftClaimedAt),
            giftClaimedAt: t.giftClaimedAt || null,
            defaultCategory: t.defaultCategory || null,
            subscriptionType: t.subscriptionType || "free",
            status: t.isActivated ? "active" : "assigned",
        }));
        const ownedTagCount = ownedTags.length;

        const categoryList = categories?.data || [];
        const plan = dailyUsage.plan;
        const greeting = this.buildGreeting(user?.name);

        // ---- Streak (source of truth: ReceivedQuote) ----
        const streak = await streakService.getStreakForDashboard(
            userId,
            historyDates || [],
            tz
        );

        // ---- Latest Inspiration ----
        // Recover pre-claim Initial Quote from ScanHistory for existing already-claimed physical tags
        // when no non-gift ReceivedQuote exists yet (never falls back to Gift Message).
        let resolvedLatestReceivedQuote = latestReceivedQuote;
        if (!resolvedLatestReceivedQuote && Array.isArray(ownedTagDocs) && ownedTagDocs.length > 0) {
            for (const ownedTag of ownedTagDocs) {
                try {
                    const lastTagScan = await scanRepository.getLastScan(ownedTag._id);
                    if (isValidPreClaimInitialScan(lastTagScan, ownedTag)) {
                        resolvedLatestReceivedQuote = buildFallbackLatestReceivedQuoteFromScan(
                            lastTagScan,
                            ownedTag
                        );
                        break;
                    }
                } catch {}
            }
        }

        let latestInspiration = {
            hasReceivedQuote: false,
            latestQuote: null,
        };

        if (resolvedLatestReceivedQuote) {
            const quote = resolvedLatestReceivedQuote.quote;
            const text = quote?.text || "";

            // Current favorite state (NOT the old snapshot).
            const favoriteMap = quote
                ? await favoriteRepository.getFavoritesByQuoteIds(userId, [
                      quote._id,
                  ])
                : new Map();
            const isFavorite = quote
                ? favoriteMap.has(quote._id.toString())
                : false;

            const quoteCat = quote?.category;
            const categoryDoc = resolvedLatestReceivedQuote.category;
            const isGenericPool = !categoryDoc || categoryDoc.slug === "inspire" || categoryDoc.slug === "inspiration" || resolvedLatestReceivedQuote.categorySlug === "inspire" || resolvedLatestReceivedQuote.categorySlug === "inspiration";

            let resolvedCategoryName = categoryDoc?.name || (resolvedLatestReceivedQuote.categorySlug ? (resolvedLatestReceivedQuote.categorySlug.charAt(0).toUpperCase() + resolvedLatestReceivedQuote.categorySlug.slice(1)) : "Inspiration");
            let resolvedCategorySlug = categoryDoc?.slug || resolvedLatestReceivedQuote.categorySlug || "inspiration";

            if (isGenericPool && quoteCat && !["inspire", "inspiration"].includes(quoteCat.toLowerCase())) {
                if (plan === "free") {
                    resolvedCategoryName = "Inspiration";
                    resolvedCategorySlug = "inspiration";
                } else {
                    resolvedCategoryName = quoteCat.charAt(0).toUpperCase() + quoteCat.slice(1);
                    resolvedCategorySlug = quoteCat.toLowerCase();
                }
            }

            const isGiftQuote = Boolean(
                quote?.isGift ||
                quote?.isPersonalGift ||
                quote?.order ||
                resolvedLatestReceivedQuote?.order ||
                resolvedLatestReceivedQuote?.source === "personal"
            );

            const fallbackDedicationText =
                text ||
                quote?.text ||
                quote?.editorData?.desktop?.elements?.find(el => el.id === 'el_init_text' || el.type === 'text')?.textData?.content ||
                quote?.editorData?.mobile?.elements?.find(el => el.id === 'el_init_text' || el.type === 'text')?.textData?.content ||
                null;

            const orderId = quote?.order ? quote.order.toString() : (resolvedLatestReceivedQuote?.order ? resolvedLatestReceivedQuote.order.toString() : null);

            const hasValidQuoteDedication = Boolean(
                quote?.giftDedication &&
                typeof quote.giftDedication.text === "string" &&
                quote.giftDedication.text.trim().length > 0
            );

            const giftDedication = hasValidQuoteDedication
                ? {
                    text: quote.giftDedication.text.trim(),
                    senderName: quote.giftDedication.senderName || quote?.giftSenderName || quote?.author || "A loved one",
                    recipientName: quote.giftDedication.recipientName || null,
                    orderId: quote.giftDedication.orderId ? quote.giftDedication.orderId.toString() : (orderId || null),
                    quoteId: quote._id,
                }
                : (isGiftQuote && fallbackDedicationText ? {
                    text: fallbackDedicationText,
                    senderName: quote?.giftSenderName || quote?.author || "A loved one",
                    recipientName: null,
                    orderId: orderId || null,
                    quoteId: quote?._id || null,
                } : null);

            const giftSenderName = quote?.giftSenderName || giftDedication?.senderName || (isGiftQuote ? (quote?.author || "A loved one") : null);

            latestInspiration = {
                hasReceivedQuote: true,
                isGift: isGiftQuote,
                isPersonalGift: isGiftQuote,
                giftDedication,
                giftSenderName,
                orderId,
                latestQuote: {
                    id: resolvedLatestReceivedQuote._id,
                    quoteId: quote?._id || null,
                    text: text || fallbackDedicationText,
                    previewText: this.buildPreviewText(text || fallbackDedicationText),
                    fullText: text || fallbackDedicationText,
                    author: quote?.author || "MyInspireTag",
                    description: quote?.description || null,
                    image: quote?.image || null,
                    theme: quote?.theme || null,
                    editorData: quote?.editorData || null,
                    renderedImages: quote?.renderedImages || null,
                    category: {
                        id: categoryDoc?._id || null,
                        name: resolvedCategoryName,
                        slug: resolvedCategorySlug,
                        icon: categoryDoc?.icon || null,
                        color: categoryDoc?.color || null,
                    },
                    receivedAt: resolvedLatestReceivedQuote.receivedAt,
                    favorite: isFavorite,
                    favoriteId: favoriteMap.get(quote?._id.toString()) || null,
                    isGift: isGiftQuote,
                    isPersonalGift: isGiftQuote,
                    giftDedication,
                    giftSenderName,
                    orderId,
                },
            };
        }

        // ---- Persistent Gift Dedication for Recipient ONLY ----
        // Recipient keeps access to their personal gift dedication even after rotating daily quotes.
        // Gift Senders (order.user / quote.user) MUST NOT see their own sent gift dedication here.
        let persistentGiftDedication = (latestInspiration.giftDedication && latestInspiration.giftDedication.text?.trim()) ? latestInspiration.giftDedication : null;
        try {
            if (!persistentGiftDedication) {
                // 1. Check for gift quotes explicitly linked to this user as RECIPIENT
                let giftQuoteDoc = await Quote.findOne({
                    recipientUser: userId,
                    isGift: true,
                    isActive: true,
                }).sort({ createdAt: -1 });

                // 2. Check gift orders CLAIMED by this user as recipient (never orders merely purchased by sender)
                let claimedOrderIds = [];
                const claimedGiftOrders = await Order.find({
                    giftClaimedBy: userId,
                    purchaseType: "gift",
                }).select("_id quote giftMessage giftSenderName shippingAddress");

                if (claimedGiftOrders.length > 0) {
                    claimedOrderIds = claimedGiftOrders.map(o => o._id);
                }

                // 3. Check physical tags owned/claimed by this user as recipient
                const userTags = await Tag.find({
                    owner: userId,
                    isActive: true,
                    giftClaimedAt: { $ne: null },
                }).select("_id tagCode assignedOrderId personalMessage");

                const tagOrderIds = userTags.map(t => t.assignedOrderId).filter(Boolean);
                const allRecipientOrderIds = [...new Set([...claimedOrderIds.map(id => id.toString()), ...tagOrderIds.map(id => id.toString())])];

                // If no gift quote yet, look up by recipient order IDs or claimed gift tag IDs
                if (!giftQuoteDoc && (allRecipientOrderIds.length > 0 || userTags.length > 0)) {
                    giftQuoteDoc = await Quote.findOne({
                        $or: [
                            ...(allRecipientOrderIds.length > 0 ? [{ order: { $in: allRecipientOrderIds }, isGift: true }] : []),
                            ...(userTags.length > 0 ? [{ tag: { $in: userTags.map(t => t._id) }, isGift: true }] : []),
                        ],
                        isActive: true,
                    }).sort({ createdAt: -1 });
                }

                if (giftQuoteDoc) {
                    const senderName =
                        giftQuoteDoc.giftDedication?.senderName ||
                        giftQuoteDoc.giftSenderName ||
                        giftQuoteDoc.author ||
                        "A loved one";
                    const dedicationText =
                        giftQuoteDoc.giftDedication?.text ||
                        giftQuoteDoc.text ||
                        null;

                    if (dedicationText?.trim()) {
                        persistentGiftDedication = {
                            quoteId: giftQuoteDoc._id,
                            text: dedicationText.trim(),
                            senderName,
                            recipientName: giftQuoteDoc.giftDedication?.recipientName || user?.name || null,
                            orderId: giftQuoteDoc.order ? giftQuoteDoc.order.toString() : null,
                        };
                    }
                }

                // Fallback to claimed gift order message or claimed gift tag personalMessage
                if (!persistentGiftDedication) {
                    const orderWithMsg = claimedGiftOrders.find(o => o.giftMessage?.trim());
                    if (orderWithMsg) {
                        persistentGiftDedication = {
                            text: orderWithMsg.giftMessage.trim(),
                            senderName: orderWithMsg.giftSenderName || "A loved one",
                            recipientName: orderWithMsg.shippingAddress?.fullName || user?.name || null,
                            orderId: orderWithMsg._id.toString(),
                        };
                    }
                }

                if (!persistentGiftDedication) {
                    const tagWithMsg = userTags.find(t => t.personalMessage?.trim());
                    if (tagWithMsg) {
                        let senderName = "A loved one";
                        if (tagWithMsg.assignedOrderId) {
                            const linkedOrder = claimedGiftOrders.find(o => o._id.toString() === tagWithMsg.assignedOrderId.toString());
                            if (linkedOrder?.giftSenderName) senderName = linkedOrder.giftSenderName;
                        }
                        persistentGiftDedication = {
                            text: tagWithMsg.personalMessage.trim(),
                            senderName,
                            recipientName: user?.name || null,
                            orderId: tagWithMsg.assignedOrderId ? tagWithMsg.assignedOrderId.toString() : null,
                        };
                    }
                }
            }
        } catch (giftErr) {
            logger.warn(`Failed resolving persistent gift dedication for dashboard: ${giftErr.message}`);
        }

        if (persistentGiftDedication && persistentGiftDedication.text?.trim()) {
            latestInspiration.giftDedication = persistentGiftDedication;
            latestInspiration.giftSenderName = persistentGiftDedication.senderName;
            latestInspiration.isGift = true;
            latestInspiration.isPersonalGift = true;
            latestInspiration.hasGiftDedication = true;
            if (latestInspiration.latestQuote) {
                latestInspiration.latestQuote.giftDedication = persistentGiftDedication;
                latestInspiration.latestQuote.giftSenderName = persistentGiftDedication.senderName;
                latestInspiration.latestQuote.isGift = true;
                latestInspiration.latestQuote.isPersonalGift = true;
            }
        } else {
            latestInspiration.giftDedication = null;
            latestInspiration.hasGiftDedication = false;
            if (latestInspiration.latestQuote) {
                latestInspiration.latestQuote.giftDedication = null;
            }
        }

        return {
            user: user
                ? {
                      id: user._id,
                      name: user.name,
                      email: user.email,
                      profileImage: user.profileImage?.url || user.profileImage || null,
                      memberSince: user.createdAt,
                  }
                : null,
            greeting,
            giftDedication: persistentGiftDedication,
            subscription: {
                plan,
                isPremium: plan === "subscriber",
                status: subscription?.status || null,
                currentPeriodEnd: subscription?.currentPeriodEnd || null,
            },
            streak,
            latestInspiration,
            dailyUsage: {
                plan,
                dailyLimit: dailyUsage.dailyLimit,
                usedToday: dailyUsage.usedToday,
                remainingToday: dailyUsage.remainingToday,
                isLimitReached: dailyUsage.isLimitReached,
                nextAvailableAt: dailyUsage.nextAvailableAt || null,
                hasPhysicalTag: Boolean(dailyUsage.hasPhysicalTag),
                defaultCategory: dailyUsage.defaultCategory || null,
                isDigitalOnly: Boolean(dailyUsage.isDigitalOnly),
                digitalTrialLimit: dailyUsage.digitalTrialLimit ?? 3,
                digitalTrialUsed: dailyUsage.digitalTrialUsed ?? 0,
                digitalTrialRemaining: dailyUsage.digitalTrialRemaining ?? null,
                isTrialExhausted: Boolean(dailyUsage.isTrialExhausted),
            },
            categories: this.buildAvailableCategories(
                categoryList,
                plan,
                dailyUsage.isLimitReached
            ),
            ownedTags,
            statistics: {
                totalQuotesReceived: receivedStats?.totalQuotes || 0,
                favoriteCount: favoriteCount || 0,
                unreadCount: receivedStats?.unread || 0,
                scans: scanStats?.totalScans || 0,
                giftedMessages: giftedCount || 0,
                // Alias consumed by the existing dashboard mapper (dashboard.utils.js).
                tags: ownedTagCount || 0,
                assignedTagsCount: ownedTagCount || 0,
                hasAssignedTags: (ownedTagCount || 0) > 0,
                pendingGiftOrdersCount: pendingGiftOrdersCount || 0,
            },
        };
    }

    /**
     * Get complete dashboard overview — SINGLE aggregated endpoint
     * Returns everything the dashboard needs in one response
     */
    async getOverview(userId) {
        const [user, orders, tags, assignedQuotes, scanStats, recentActivity, favorites, subscription, hero, scanHistory, categoryList] = await Promise.all([
            authRepository.findUserById(userId),
            Order.find({ user: userId }).populate("product", "name price image").sort({ createdAt: -1 }).limit(5).lean(),
            Tag.find({ owner: userId }).sort({ createdAt: -1 }).lean(),
            this.getAssignedQuotes(userId),
            scanRepository.getUserScanStats(userId),
            this.getRecentActivity(userId),
            Favorite.countDocuments({ user: userId, isDeleted: false }),
            Subscription.findOne({ user: userId, status: { $in: ["active", "trialing", "past_due"] } }).lean(),
            heroRepository.getHeroContent().catch(() => null),
            scanRepository.getUserScanHistory({ userId, page: 1, limit: 5 }),
            categoryRepository.getAllCategories({ page: 1, limit: 100, includeInactive: false }),
        ]);

        // Build greeting
        const greeting = this.buildGreeting(user?.name);

        // Build streak from scan history
        const streak = this.calculateStreak(scanHistory?.data || []);

        // Determine subscription plan
        const plan = this.getPlan(subscription);

        // Build categories with counts, lock state and display metadata
        const categories = this.buildOverviewCategories(
            categoryList?.data || [],
            assignedQuotes,
            plan
        );

        // Build recent quotes from scan history
        const recentQuotes = (scanHistory?.data || []).map(scan => ({
            _id: scan._id,
            text: scan.quote?.text || "Quote viewed",
            category: scan.category || scan.quote?.category || "faith",
            author: scan.quote?.author || null,
            scannedAt: scan.createdAt,
        }));

        return {
            greeting,
            user: user ? {
                _id: user._id,
                name: user.name,
                email: user.email,
                profileImage: user.profileImage?.url || user.profileImage || null,
                createdAt: user.createdAt,
            } : null,
            subscription: {
                plan,
                status: subscription?.status || null,
                currentPeriodEnd: subscription?.currentPeriodEnd || null,
            },
            banner: hero ? {
                quote: hero.title || "Welcome to MyInspireTag",
                subtitle: hero.subtitle || "",
                ctaText: hero.buttonText || "Start Scanning",
            } : {
                quote: "Welcome to MyInspireTag",
                subtitle: "Scan your tag to receive daily inspiration",
                ctaText: "Start Scanning",
            },
            streak,
            recentQuotes,
            statistics: {
                totalQuotes: assignedQuotes.length,
                favorites,
                scans: scanStats.totalScans || 0,
                tags: tags.length,
            },
            categories,
            orders: orders.length,
            premium: {
                isPremium: plan === "subscriber" || plan === "premium",
                plan,
            },
            recentActivity,
        };
    }

    /**
     * Build time-based greeting
     */
    buildGreeting(name) {
        const hour = new Date().getHours();
        let timeGreeting;
        if (hour < 5) timeGreeting = "Good Night";
        else if (hour < 12) timeGreeting = "Good Morning";
        else if (hour < 17) timeGreeting = "Good Afternoon";
        else if (hour < 21) timeGreeting = "Good Evening";
        else timeGreeting = "Good Night";

        return {
            text: timeGreeting,
            name: name || "there",
            full: `${timeGreeting}, ${name || "there"}!`,
        };
    }

    /**
     * Calculate streak from scan history
     * Backend-only calculation — frontend just displays
     */
    calculateStreak(scans) {
        if (!scans || scans.length === 0) {
            return { current: 0, longest: 0, lastScanDate: null, weekActivity: [false, false, false, false, false, false, false] };
        }

        // Extract unique scan dates (YYYY-MM-DD)
        const scanDates = [...new Set(
            scans.map(s => new Date(s.createdAt).toISOString().split("T")[0])
        )].sort().reverse();

        if (scanDates.length === 0) {
            return { current: 0, longest: 0, lastScanDate: null, weekActivity: [false, false, false, false, false, false, false] };
        }

        // Build weekActivity: Monday=0 through Sunday=6
        const scanDateSet = new Set(scanDates);
        const weekActivity = [];
        const now = new Date();
        // Find Monday of current week
        const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
        const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
        const monday = new Date(now);
        monday.setDate(now.getDate() + mondayOffset);
        monday.setHours(0, 0, 0, 0);

        for (let i = 0; i < 7; i++) {
            const checkDate = new Date(monday);
            checkDate.setDate(monday.getDate() + i);
            const dateStr = checkDate.toISOString().split("T")[0];
            weekActivity.push(scanDateSet.has(dateStr));
        }

        const today = new Date().toISOString().split("T")[0];
        const yesterday = new Date(Date.now() - 86400000).toISOString().split("T")[0];

        // Current streak: count consecutive days ending today or yesterday
        let current = 0;
        let checkDate = new Date();

        // If no scan today, start from yesterday
        if (scanDates[0] !== today) {
            if (scanDates[0] !== yesterday) {
                return { current: 0, longest: 0, lastScanDate: scanDates[0], weekActivity };
            }
            checkDate = new Date(Date.now() - 86400000);
        }

        for (const dateStr of scanDates) {
            const expected = checkDate.toISOString().split("T")[0];
            if (dateStr === expected) {
                current++;
                checkDate = new Date(checkDate.getTime() - 86400000);
            } else if (dateStr < expected) {
                break;
            }
        }

        // Longest streak from all scan dates
        let longest = 0;
        let streak = 1;
        for (let i = 1; i < scanDates.length; i++) {
            const prev = new Date(scanDates[i - 1]);
            const curr = new Date(scanDates[i]);
            const diffDays = (prev - curr) / 86400000;
            if (diffDays === 1) {
                streak++;
            } else {
                longest = Math.max(longest, streak);
                streak = 1;
            }
        }
        longest = Math.max(longest, streak);

        return { current, longest, lastScanDate: scanDates[0], weekActivity };
    }

    /**
     * Determine subscription plan
     */
    getPlan(subscription) {
        if (!subscription) return "free";
        if (["active", "trialing"].includes(subscription.status)) return "subscriber";
        if (subscription.status === "past_due") return "subscriber";
        return "free";
    }

    /**
     * Build categories with quote counts
     */
    buildCategories(assignedQuotes) {
        const categoryMap = {};
        for (const item of assignedQuotes) {
            const cat = item.quote?.category || "faith";
            categoryMap[cat] = (categoryMap[cat] || 0) + 1;
        }
        return Object.entries(categoryMap).map(([name, count]) => ({ name, count }));
    }

    /**
     * Build rich categories for the dashboard overview:
     * full category metadata (id, name, slug, icon, color) + assigned quote
     * count + premium/daily-limit lock state, so the UI renders purely from
     * backend data.
     */
    buildOverviewCategories(categories, assignedQuotes, plan) {
        const categoryMap = {};
        for (const item of assignedQuotes) {
            const cat = item.quote?.category || "faith";
            categoryMap[cat] = (categoryMap[cat] || 0) + 1;
        }

        // Free users: only "inspire" is available; premium categories are locked.
        // (Daily-limit lock state is resolved by the /dashboard/home engine —
        // the overview reports plan-based locks.)
        return categories.map((category) => {
            const isPremium = !!category.isPremium;
            const isInspire = category.slug === "inspire" || category.slug === "inspiration";
            const isLocked = plan === "free" ? !isInspire : false;

            return {
                id: category._id,
                name: category.name,
                slug: category.slug,
                description: category.description || null,
                icon: category.icon || null,
                iconType: category.iconType || null,
                iconUrl: category.iconUrl || null,
                color: category.color,
                count: category.quoteCount ?? categoryMap[category.slug] ?? categoryMap[category.name] ?? 0,
                quoteCount: category.quoteCount ?? categoryMap[category.slug] ?? categoryMap[category.name] ?? 0,
                isPremium,
                isLocked,
                isAvailableToday: !isLocked,
            };
        });
    }

    /**
     * Get assigned quotes for user
     */
    async getAssignedQuotes(userId) {
        const tags = await Tag.find({ owner: userId }).lean();
        if (tags.length === 0) return [];

        const tagIds = tags.map(tag => tag._id);

        const [tagAssignments, userAssignments] = await Promise.all([
            QuoteAssignment.find({
                tag: { $in: tagIds },
                assignmentType: "tag",
                isActive: true,
            }).populate("quote", "text category author image theme allowReuse").populate("tag", "tagCode").sort({ priority: -1, createdAt: -1 }).lean(),
            QuoteAssignment.find({
                user: userId,
                assignmentType: "user",
                isActive: true,
            }).populate("quote", "text category author image theme allowReuse").populate("tag", "tagCode").sort({ priority: -1, createdAt: -1 }).lean(),
        ]);

        const allAssignments = [...tagAssignments, ...userAssignments];
        const quoteMap = new Map();

        for (const assignment of allAssignments) {
            if (!assignment.quote) continue;
            const quoteId = assignment.quote._id.toString();
            if (!quoteMap.has(quoteId)) {
                quoteMap.set(quoteId, {
                    quote: assignment.quote,
                    tags: [],
                    assignmentType: assignment.assignmentType,
                });
            }
            if (assignment.tag) {
                quoteMap.get(quoteId).tags.push(assignment.tag.tagCode);
            }
        }

        return Array.from(quoteMap.values());
    }

    /**
     * Get recent activity
     */
    async getRecentActivity(userId) {
        const [orders, scans, favorites] = await Promise.all([
            Order.find({ user: userId }).sort({ createdAt: -1 }).limit(5).lean(),
            scanRepository.getUserScanHistory({ userId, page: 1, limit: 5 }),
            activityService.getRecentActivities(userId, 5),
        ]);

        const activities = [];

        for (const order of orders) {
            activities.push({
                type: "order",
                title: `Order #${order._id.toString().slice(-6)}`,
                description: order.product?.name || "Product ordered",
                date: order.createdAt,
            });
        }

        if (scans?.data) {
            for (const scan of scans.data) {
                activities.push({
                    type: "scan",
                    title: "Quote Scanned",
                    description: scan.quote?.text?.substring(0, 60) || "Quote viewed",
                    date: scan.createdAt,
                });
            }
        }

        for (const activity of favorites) {
            activities.push({
                type: activity.type,
                title: activity.type === "favorite_added" ? "Quote Saved" : "Quote Removed",
                description: activity.description || "",
                date: activity.timestamp || activity.createdAt,
            });
        }

        activities.sort((a, b) => new Date(b.date) - new Date(a.date));
        return activities.slice(0, 10);
    }

    /**
     * Get all orders for a user
     */
    async getOrders(userId) {
        return Order.find({ user: userId })
            .populate("product", "name price image")
            .populate("assignedTag", "tagCode")
            .populate("assignedTags.tag", "tagCode")
            .sort({ createdAt: -1 });
    }

    /**
     * Get all tags for a user
     */
    async getTags(userId) {
        return Tag.find({ owner: userId }).sort({ createdAt: -1 });
    }

    /**
     * Get scan statistics for a user
     */
    async getScanStats(userId) {
        return scanRepository.getUserScanStats(userId);
    }

    /**
     * Check if user has any resources
     */
    async hasResources(userId) {
        const [orderCount, tagCount] = await Promise.all([
            Order.countDocuments({ user: userId }),
            Tag.countDocuments({ owner: userId }),
        ]);
        return orderCount > 0 || tagCount > 0;
    }

    /**
     * Get resource count summary
     */
    async getResourceCounts(userId) {
        const [orderCount, tagCount, scanCount] = await Promise.all([
            Order.countDocuments({ user: userId }),
            Tag.countDocuments({ owner: userId }),
            scanRepository.getUserScanCount(userId),
        ]);

        return {
            orders: orderCount,
            tags: tagCount,
            scans: scanCount || 0,
        };
    }
}

export default new DashboardService();
