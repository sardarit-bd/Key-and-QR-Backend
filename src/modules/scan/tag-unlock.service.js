import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import Tag from "../tag/tag.model.js";
import tagRepository from "../tag/tag.repository.js";
import scanRepository from "./scan.repository.js";
import Quote from "../quote/quote.model.js";
import PendingQuote from "../../models/pendingQuote.model.js";
import Order from "../order/order.model.js";
import subscriptionService from "../subscription/subscription.service.js";
import quoteAssignmentService from "../quoteAssignment/quoteAssignment.service.js";

import mongoose from "mongoose";
import Category from "../category/category.model.js";
import ReceivedQuote from "../received-quote/receivedQuote.model.js";
import receivedQuoteRepository from "../received-quote/receivedQuote.repository.js";
import subscriptionRepository from "../subscription/subscription.repository.js";
import streakService from "../streak/streak.service.js";
import User from "../../models/user.model.js";
import quoteRepository from "../quote/quote.repository.js";
import { getDayKey, getNextAvailableAt } from "../../utils/dateUtils.js";
import {
    isGiftQuote,
    hasValidGiftDedication,
    isGiftCeremonyPending,
    resolveScanTimestamp,
} from "./tagUnlock.utils.js";

const ROLLING_24H_MS = 24 * 60 * 60 * 1000;

/**
 * Calculate the exact cutoff date 6 calendar months prior to `referenceDate`.
 * Quotes revealed for a (User + Tag + Quote) combination before this cutoff
 * become eligible again.
 */
const getSixMonthsAgoDate = (referenceDate = new Date()) => {
    const cutoff = new Date(referenceDate);
    const originalDay = cutoff.getUTCDate();
    cutoff.setUTCDate(1);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
    const lastDayOfMonth = new Date(
        Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)
    ).getUTCDate();
    cutoff.setUTCDate(Math.min(originalDay, lastDayOfMonth));
    return cutoff;
};

/**
 * Mark a gifted physical tag's personal message as opened.
 * Strictly separate from normal quote reveals (never consumes quota or replaces normal quote).
 */
const markGiftOpened = async (tagCode) => {
    if (!tagCode || typeof tagCode !== "string" || !tagCode.trim()) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid QR code", "INVALID_TAG_CODE");
    }

    const tag = await tagRepository.findByTagCode(tagCode.trim());
    if (!tag) {
        throw new AppError(httpStatus.NOT_FOUND, "QR code not found", "TAG_NOT_FOUND");
    }

    if (!tag.isActive) {
        throw new AppError(httpStatus.BAD_REQUEST, "This QR code is no longer active", "TAG_INACTIVE");
    }

    const { giftDedication } = await resolveGiftDedication(tag);
    if (!giftDedication) {
        throw new AppError(httpStatus.BAD_REQUEST, "No gift message found for this QR code", "NO_GIFT_MESSAGE");
    }

    if (!tag.giftOpenedAt) {
        const openedAt = new Date();
        await tagRepository.updateTag(tag._id, { giftOpenedAt: openedAt });
        return { tagCode: tag.tagCode, giftOpenedAt: openedAt };
    }

    return { tagCode: tag.tagCode, giftOpenedAt: tag.giftOpenedAt };
};

const getActiveSelectableCategories = async () => {
    try {
        const cats = await Category.find({ isActive: true })
            .sort({ sortOrder: 1, name: 1 })
            .select("_id name slug icon iconType iconUrl color isPremium")
            .lean();
        return cats || [];
    } catch {
        return [];
    }
};

const syncReceivedQuoteForUser = async (targetUserId, quoteDoc, quoteSource, tag, explicitTodayKey = null, tz = null) => {
    if (!targetUserId || !quoteDoc?._id) return;
    try {
        const todayKey = explicitTodayKey || getDayKey(tz);
        const alreadyExists = await receivedQuoteRepository.existsForToday(targetUserId, todayKey);
        if (!alreadyExists) {
            let categoryDoc = null;
            if (quoteDoc.category) {
                categoryDoc = await Category.findOne({
                    $or: [
                        { slug: quoteDoc.category.toString().toLowerCase() },
                        { name: new RegExp(`^${quoteDoc.category}$`, "i") },
                    ],
                });
            }

            const created = await receivedQuoteRepository.createReceivedQuote({
                user: targetUserId,
                quote: quoteDoc._id,
                order: quoteDoc.order || tag?.assignedOrderId || null,
                category: categoryDoc?._id || null,
                categorySlug: categoryDoc?.slug || (quoteDoc.category ? quoteDoc.category.toString().toLowerCase() : "inspire"),
                receivedAt: revealedAt,
                source: quoteSource === "personal" ? "personal" : "scan",
                dayKey: todayKey,
                isRead: true,
                metadata: {
                    tagCode: tag?.tagCode,
                    tagId: tag?._id,
                    orderId: quoteDoc.order ? quoteDoc.order.toString() : (tag?.assignedOrderId ? tag.assignedOrderId.toString() : null),
                    sourceType: quoteSource,
                },
            });

            try {
                await streakService.updateStreakAfterReceive(targetUserId, created.receivedAt, tz || todayKey);
            } catch (streakErr) {
                // Non-fatal
            }
        }
    } catch (err) {
        // Non-fatal
    }
};

// Safely resolves audio track from quote root or editorData hierarchy
const resolveQuoteAudioTrack = (q) => {
    if (!q) return null;
    const directAudio = q?.audioTrack || q?.backgroundMusic || q?.audioUrl || q?.audio;
    if (directAudio) {
        return typeof directAudio === "string"
            ? { source: directAudio, autoplay: true, loop: true }
            : directAudio;
    }

    const editorData = q?.editorData;
    if (editorData) {
        const mobileAudioEl = editorData?.mobile?.elements?.find(
            (e) => e.type === "audio" && (e.audioData?.source || e.audioData?.url)
        );
        if (mobileAudioEl?.audioData) {
            const data = mobileAudioEl.audioData;
            return {
                ...data,
                source: data.source || data.url,
                autoplay: data.autoplay ?? true,
                loop: data.loop ?? true,
            };
        }

        const desktopAudioEl = editorData?.desktop?.elements?.find(
            (e) => e.type === "audio" && (e.audioData?.source || e.audioData?.url)
        );
        if (desktopAudioEl?.audioData) {
            const data = desktopAudioEl.audioData;
            return {
                ...data,
                source: data.source || data.url,
                autoplay: data.autoplay ?? true,
                loop: data.loop ?? true,
            };
        }

        const rootAudioEl = editorData?.elements?.find(
            (e) => e.type === "audio" && (e.audioData?.source || e.audioData?.url)
        );
        if (rootAudioEl?.audioData) {
            const data = rootAudioEl.audioData;
            return {
                ...data,
                source: data.source || data.url,
                autoplay: data.autoplay ?? true,
                loop: data.loop ?? true,
            };
        }

        const editorAudio = editorData?.mobile?.audio || editorData?.desktop?.audio || editorData?.audio;
        if (editorAudio) {
            return typeof editorAudio === "string"
                ? { source: editorAudio, autoplay: true, loop: true }
                : {
                    ...editorAudio,
                    source: editorAudio.source || editorAudio.url,
                    autoplay: editorAudio.autoplay ?? true,
                    loop: editorAudio.loop ?? true,
                };
        }
    }

    return null;
};

// Helper to format consistent quote response with audit status flags
const formatQuotePayload = (q, srcType, { isNewQuote = true, isAlreadyUnlocked = false, statusMessage = null, giftInfo = null, giftDedication = null } = {}) => {
    const imageUrl = q?.image?.url || (typeof q?.image === "string" ? q.image : null);
    const resolvedAudio = resolveQuoteAudioTrack(q);
    return {
        _id: q?._id,
        quote: q?.text || "",
        text: q?.text || "",
        category: q?.category || "faith",
        author: q?.author || null,
        description: q?.description || null,
        image: imageUrl,
        theme: q?.theme || null,
        editorData: q?.editorData || null,
        renderedImages: q?.renderedImages || null,
        audioTrack: resolvedAudio,
        allowReuse: typeof q?.allowReuse === "boolean" ? q.allowReuse : true,
        sourceType: srcType,
        isPersonalMessage: Boolean(q?.isPersonalGift || q?.category === "gift"),
        isNewQuoteToday: isNewQuote,
        isAlreadyUnlockedToday: isAlreadyUnlocked,
        message: statusMessage,
        gift: giftInfo,
        isGift: Boolean(giftInfo?.isGift || giftDedication),
        giftOrderId: giftInfo?.orderId || giftDedication?.orderId || null,
        isClaimable: Boolean(giftInfo?.isClaimable),
        giftDedication: giftDedication || null,
    };
};

/**
 * Resolve dedicated gift quote and dedication metadata for a tag
 */
const resolveGiftDedication = async (tag) => {
    if (!tag) return { giftQuote: null, giftDedication: null };

    let giftQuote = null;
    // 1. Authoritative 1:1 link via tag.assignedGiftId -> PendingQuote.quote
    if (tag.assignedGiftId) {
        try {
            const giftPq = await PendingQuote.findById(tag.assignedGiftId).select("quote").lean();
            if (giftPq?.quote) {
                giftQuote = await Quote.findById(giftPq.quote);
            }
        } catch {}
    }
    // 2. Direct tag-scoped gift Quote
    if (!giftQuote && tag._id) {
        try {
            giftQuote = await Quote.findOne({ tag: tag._id, isGift: true });
        } catch {}
    }
    // 3. Synchronized QuoteAssignment projection
    if (!giftQuote && tag._id) {
        try {
            const tagAssignment = await quoteAssignmentService.getTopAssignmentByTag(tag._id);
            if (tagAssignment?.quote?.isGift) {
                giftQuote = tagAssignment.quote;
            }
        } catch {}
    }
    // 4. Legacy personalMessage fallback (non-destructive for pre-migration tags)
    if (!giftQuote && tag.personalMessage && tag.personalMessage.trim() !== "") {
        try {
            giftQuote = await Quote.findOne({ text: tag.personalMessage.trim(), isGift: true });
            if (!giftQuote) {
                giftQuote = await Quote.create({
                    text: tag.personalMessage.trim(),
                    category: "gift",
                    author: "Gift Sender",
                    giftSenderName: "Gift Sender",
                    isGift: true,
                    isPersonalGift: true,
                    order: tag.assignedOrderId || null,
                    recipientUser: tag.owner || null,
                    isActive: true,
                    allowReuse: false,
                });
            }
        } catch (e) {
            try {
                giftQuote = await Quote.findOne({ text: tag.personalMessage.trim() });
            } catch {}
        }
    }

    if (!giftQuote && (!tag.personalMessage || tag.personalMessage.trim() === "")) {
        return { giftQuote: null, giftDedication: null };
    }

    const rawDedicationText = giftQuote?.giftDedication?.text || giftQuote?.text || tag.personalMessage;
    const normalizedDedicationText =
        typeof rawDedicationText === "string" ? rawDedicationText.trim() : "";

    if (!normalizedDedicationText) {
        return { giftQuote, giftDedication: null };
    }

    const giftDedication = {
        text: normalizedDedicationText,
        senderName: giftQuote?.giftDedication?.senderName || giftQuote?.giftSenderName || giftQuote?.author || "A loved one",
        quoteId: giftQuote?._id || null,
        recipientName: giftQuote?.giftDedication?.recipientName || null,
        orderId: giftQuote?.order ? giftQuote.order.toString() : (tag.assignedOrderId ? tag.assignedOrderId.toString() : null),
    };

    return { giftQuote, giftDedication };
};

// ===============================
// 🆕 PUBLIC SCAN PREVIEW - No Auth Required, Zero Quota Consumption
// ===============================

/**
 * ✅ Public QR Code Scan Preview
 * 
 * Inspects tag status and returns quota metadata:
 * - canReveal: boolean (true if today's limit is not reached; free: 1/day, subscriber: 3/day)
 * - remainingQuotesToday: number
 * - latestQuote: revealed quote if already revealed today and limit reached, or null if eligible for new reveal
 * 
 * CRITICAL: Zero writes to PublicScan, ScanHistory, or ReceivedQuote. Zero streak updates.
 */
/**
 * Returns true if a historical Scan/ReceivedQuote record occurred on or after
 * the tag's most recent admin reset boundary (or if the tag has never been reset).
 * Prevents a resold tag from inheriting a previous customer's quote or 24h cooldown
 * without deleting historical Scan or ReceivedQuote records.
 */
const isRecordAfterTagReset = (recordDate, resetAt) => {
    if (!resetAt) return true;
    if (!recordDate) return false;
    return new Date(recordDate).getTime() >= new Date(resetAt).getTime();
};

const publicUnlock = async (tagCode, user = null, tzOrReq = null) => {
    // 0. Validate QR Code format
    if (!tagCode || typeof tagCode !== "string" || !tagCode.trim()) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "Invalid QR code",
            "INVALID_TAG_CODE"
        );
    }

    const tz = typeof tzOrReq === "string" ? tzOrReq : (tzOrReq?.headers?.["x-timezone"] || null);
    const todayKey = getDayKey(tz);

    let tag;
    try {
        tag = await tagRepository.findByTagCode(tagCode.trim());
    } catch (err) {
        throw new AppError(
            httpStatus.INTERNAL_SERVER_ERROR,
            "Unable to process QR code right now. Please try again.",
            "TAG_LOOKUP_FAILED"
        );
    }

    if (!tag) {
        throw new AppError(
            httpStatus.NOT_FOUND,
            "QR code not found",
            "TAG_NOT_FOUND"
        );
    }

    if (!tag.isActive) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "This QR code is no longer active",
            "TAG_INACTIVE"
        );
    }

    // Read-only preview: do NOT mutate tag.isActivated on GET requests.
    // Activation happens on explicit POST /scan/reveal/:tagCode or POST /tags/activate/:tagCode.

    // Resolve minimal safe gift claim metadata (never expose buyer PII)
    const authUserId = user?.userId || user?._id || user?.id || null;
    let giftInfo = null;
    let orderDoc = null;
    if (tag.assignedOrderId) {
        try {
            orderDoc = await Order.findById(tag.assignedOrderId).select("purchaseType giftStatus paymentStatus user");
            if (orderDoc && orderDoc.purchaseType === "gift") {
                const isBuyer = Boolean(authUserId && orderDoc.user && orderDoc.user.toString() === authUserId.toString());
                giftInfo = {
                    isGift: true,
                    orderId: orderDoc._id.toString(),
                    giftStatus: tag.owner ? "claimed" : (orderDoc.giftStatus || "pending_claim"),
                    isBuyer,
                    isClaimable: !tag.owner && orderDoc.paymentStatus === "paid" && !isBuyer,
                };
            }
        } catch (e) {
            // non-fatal
        }
    }

    const { giftQuote, giftDedication } = await resolveGiftDedication(tag);
    const targetUserId = authUserId || (tag.owner ? tag.owner.toString() : null);
    const isTagClaimed = Boolean(tag.owner);

    let hasViewedDedication = false;
    if (giftQuote?._id && targetUserId) {
        try {
            hasViewedDedication = Boolean(await ReceivedQuote.exists({ user: targetUserId, quote: giftQuote._id }));
        } catch {}
    }

    const isAlreadyOwned = Boolean(tag.owner && (!user || tag.owner.toString() !== (user._id || user.id || user.userId)?.toString()));
    const isOwner = Boolean(user && tag.owner && tag.owner.toString() === (user._id || user.id || user.userId)?.toString());
    // Gifted first-scan ceremony is strictly separate from normal quote reveal quota
    // and never blocks daily quote access once the gift was opened or first reveal completed.
    const giftCeremonyPending = isGiftCeremonyPending({
        giftDedication,
        giftOpenedAt: tag.giftOpenedAt,
        firstRevealCompleted: tag.firstRevealCompleted,
        isTagClaimed,
        isAlreadyOwned,
    });

    // Resolve user tier and daily limit (free: 1 per rolling 24h, subscriber: 3/day).
    let isSubscriber = false;
    if (authUserId) {
        try {
            const activeSubs = await subscriptionRepository.findActiveSubscriptionsByUser(authUserId);
            if (activeSubs && activeSubs.length > 0) {
                isSubscriber = true;
            } else {
                const userDoc = await User.findById(authUserId).select("isPremium subscriptionTier");
                if (userDoc?.isPremium || userDoc?.subscriptionTier === "subscriber") {
                    isSubscriber = true;
                } else if (tag.owner && tag.owner.toString() === authUserId.toString() && tag.subscriptionType === "subscriber") {
                    isSubscriber = true;
                }
            }
        } catch (subErr) {
            // fallback free
        }
    }
    const dailyLimit = isSubscriber ? 3 : 1;

    // Check active quote & rolling 24h window WITHOUT mutating DB
    let usedToday = 0;
    let latestRevealedQuote = null;
    let latestRevealedAt = null;
    let latestSource = "random";

    // Always fetch the most recent scan on this tag so "View Current Quote" works even after 24h passes
    const lastTagScan = await scanRepository.getLastScan(tag._id);
    const lastScanAt = resolveScanTimestamp(lastTagScan);
    if (
        lastTagScan?.quote &&
        lastTagScan.quote.isActive !== false &&
        !isGiftQuote(lastTagScan.quote) &&
        isRecordAfterTagReset(lastScanAt, tag.resetAt)
    ) {
        latestRevealedQuote = lastTagScan.quote;
        latestRevealedAt = lastScanAt;
        latestSource = lastTagScan.sourceType || "scan";
    }

    const nowMs = Date.now();
    if (!isSubscriber) {
        // Free physical tag: strict rolling 24-hour window from last reveal
        if (latestRevealedAt && nowMs - latestRevealedAt.getTime() < ROLLING_24H_MS) {
            usedToday = 1;
        }
        if (
            usedToday === 0 &&
            tag.lastRevealedAt &&
            isRecordAfterTagReset(tag.lastRevealedAt, tag.resetAt)
        ) {
            const tagRevealedAt = new Date(tag.lastRevealedAt);
            if (!Number.isNaN(tagRevealedAt.getTime()) && nowMs - tagRevealedAt.getTime() < ROLLING_24H_MS) {
                usedToday = 1;
                if (!latestRevealedAt) {
                    latestRevealedAt = tagRevealedAt;
                }
            }
        }
        if (authUserId && usedToday === 0) {
            const recentReceived = await receivedQuoteRepository.getQuotesWithin24Hours(authUserId, tag._id);
            const recAt = recentReceived?.[0]?.receivedAt
                ? new Date(recentReceived[0].receivedAt)
                : (recentReceived?.[0]?.createdAt ? new Date(recentReceived[0].createdAt) : null);
            if (
                recentReceived &&
                recentReceived.length > 0 &&
                recentReceived[0]?.quote &&
                !isGiftQuote(recentReceived[0].quote) &&
                isRecordAfterTagReset(recAt, tag.resetAt)
            ) {
                latestRevealedQuote = recentReceived[0].quote;
                latestRevealedAt = recAt;
                latestSource = recentReceived[0].source || "scan";
                if (latestRevealedAt && nowMs - latestRevealedAt.getTime() < ROLLING_24H_MS) {
                    usedToday = 1;
                }
            }
        }
    } else if (authUserId) {
        const userUsage = await receivedQuoteRepository.countToday(authUserId, todayKey);
        usedToday = userUsage;
        if (userUsage > 0) {
            const userQuotes = await receivedQuoteRepository.getTodayReceivedQuotes(authUserId, todayKey);
            if (userQuotes && userQuotes.length > 0 && userQuotes[0]?.quote) {
                latestRevealedQuote = userQuotes[0].quote;
                latestRevealedAt = userQuotes[0].receivedAt ? new Date(userQuotes[0].receivedAt) : null;
                latestSource = userQuotes[0].source || "scan";
            }
        }
    }

    const canReveal = usedToday < dailyLimit;
    const remainingQuotesToday = Math.max(0, dailyLimit - usedToday);
    const dailyLimitReached = !canReveal;

    let nextResetTime = null;
    let timeUntilResetMs = 0;
    if (dailyLimitReached) {
        if (!isSubscriber && latestRevealedAt) {
            const nextMs = latestRevealedAt.getTime() + ROLLING_24H_MS;
            nextResetTime = new Date(nextMs).toISOString();
            timeUntilResetMs = Math.max(0, nextMs - nowMs);
        } else {
            nextResetTime = getNextAvailableAt(tzOrReq || tz);
            timeUntilResetMs = Math.max(0, new Date(nextResetTime).getTime() - nowMs);
        }
    }

    // Always expose formattedLatestQuote when a previous quote exists so "View Current Quote" never disappears
    let formattedLatestQuote = null;
    if (latestRevealedQuote) {
        formattedLatestQuote = formatQuotePayload(latestRevealedQuote, latestSource, {
            isNewQuote: false,
            isAlreadyUnlocked: dailyLimitReached,
            statusMessage: dailyLimitReached
                ? "Your next quote will be available in 24 hours."
                : "Your current quote is still available to view.",
            giftInfo,
            giftDedication,
        });
    }

    const needsCategorySelection = Boolean(!tag.defaultCategory && !tag.firstRevealCompleted && !latestRevealedQuote);
    const availableCategories = (needsCategorySelection || isSubscriber)
        ? await getActiveSelectableCategories()
        : [];

    // Resolve preview category and audio
    let previewCategory = formattedLatestQuote?.category || "inspire";
    let previewAudio = formattedLatestQuote?.audioTrack || null;
    if (!formattedLatestQuote) {
        try {
            const tagAssignment = await quoteAssignmentService.getTopAssignmentByTag(tag._id);
            if (tagAssignment?.quote?.category) {
                previewCategory = tagAssignment.quote.category;
            }
            if (tagAssignment?.quote) {
                previewAudio = resolveQuoteAudioTrack(tagAssignment.quote);
            }
        } catch (assignErr) {}
    }

    return {
        canReveal,
        remainingQuotesToday,
        dailyLimit,
        dailyLimitReached,
        nextResetTime,
        timeUntilResetMs,
        usedToday,
        latestQuote: formattedLatestQuote,
        tagCode: tag.tagCode,
        category: previewCategory,
        audioTrack: previewAudio || formattedLatestQuote?.audioTrack || null,
        gift: giftInfo,
        isGift: Boolean(giftInfo?.isGift || giftDedication),
        giftOrderId: giftInfo?.orderId || giftDedication?.orderId || null,
        isClaimable: Boolean(giftInfo?.isClaimable && !isAlreadyOwned),
        giftDedication: giftDedication || null,
        giftCeremonyPending,
        giftOpenedAt: tag.giftOpenedAt || null,
        needsCategorySelection,
        defaultCategory: tag.defaultCategory || null,
        availableCategories,
        isSubscriber,
        isPersonalMessage: false,
        isAlreadyOwned,
        isOwner,
        ...(formattedLatestQuote || {}),
        isPersonalMessage: false,
        audioTrack: previewAudio || formattedLatestQuote?.audioTrack || null,
        canReveal,
        remainingQuotesToday,
        dailyLimitReached,
        nextResetTime,
        timeUntilResetMs,
        usedToday,
        latestQuote: formattedLatestQuote,
        giftDedication: hasValidGiftDedication(giftDedication) ? giftDedication : null,
        giftCeremonyPending,
        giftOpenedAt: tag.giftOpenedAt || null,
        needsCategorySelection,
        defaultCategory: tag.defaultCategory || null,
        availableCategories,
        isSubscriber,
        isAlreadyOwned,
        isOwner,
    };
};

// ===============================
// 🚀 EXPLICIT REVEAL - Consumes Quota, Persists ReceivedQuote, Updates Streak
// ===============================

/**
 * ✅ Explicit Quote Reveal
 * 
 * Called ONLY when the user taps "Reveal Today's Quote".
 * Validates quota eligibility (free: 1, subscriber: 3).
 * Fetches the next rotating quote (bypassing already received quotes).
 * Persists ReceivedQuote and updates streak.
 */
const revealQuote = async (tagCode, user = null, category = null, tzOrReq = null, req = null) => {
    if (!tagCode || typeof tagCode !== "string" || !tagCode.trim()) {
        throw new AppError(
            httpStatus.BAD_REQUEST,
            "Invalid QR code",
            "INVALID_TAG_CODE"
        );
    }

    const tz = typeof tzOrReq === "string"
        ? tzOrReq
        : (tzOrReq?.headers?.["x-timezone"] || req?.headers?.["x-timezone"] || null);
    const todayKey = getDayKey(tz);

    let tag;
    try {
        tag = await tagRepository.findByTagCode(tagCode.trim());
    } catch (err) {
        throw new AppError(
            httpStatus.INTERNAL_SERVER_ERROR,
            "Unable to process QR code right now. Please try again.",
            "TAG_LOOKUP_FAILED"
        );
    }

    if (!tag) {
        throw new AppError(httpStatus.NOT_FOUND, "QR code not found", "TAG_NOT_FOUND");
    }

    if (!tag.isActive) {
        throw new AppError(httpStatus.BAD_REQUEST, "This QR code is no longer active", "TAG_INACTIVE");
    }

    if (!tag.isActivated) {
        const activated = await tagRepository.activateTagIfNotActivated(tag.tagCode);
        if (activated) tag = activated;
    }

    // Resolve gift info (never expose buyer PII)
    const authUserId = user?.userId || user?._id || user?.id || null;
    let giftInfo = null;
    let orderDoc = null;
    if (tag.assignedOrderId) {
        try {
            orderDoc = await Order.findById(tag.assignedOrderId).select("purchaseType giftStatus paymentStatus user");
            if (orderDoc && orderDoc.purchaseType === "gift") {
                const isBuyer = Boolean(authUserId && orderDoc.user && orderDoc.user.toString() === authUserId.toString());
                giftInfo = {
                    isGift: true,
                    orderId: orderDoc._id.toString(),
                    giftStatus: tag.owner ? "claimed" : (orderDoc.giftStatus || "pending_claim"),
                    isBuyer,
                    isClaimable: !tag.owner && orderDoc.paymentStatus === "paid" && !isBuyer,
                };
            }
        } catch (e) {}
    }

    const { giftQuote, giftDedication } = await resolveGiftDedication(tag);
    const targetUserId = authUserId || (tag.owner ? tag.owner.toString() : null);
    const isTagClaimed = Boolean(tag.owner);

    let hasViewedDedication = false;
    if (giftQuote?._id && targetUserId) {
        try {
            hasViewedDedication = Boolean(await ReceivedQuote.exists({ user: targetUserId, quote: giftQuote._id }));
        } catch {}
    }

    const isAlreadyOwned = Boolean(tag.owner && (!user || tag.owner.toString() !== (user._id || user.id || user.userId)?.toString()));
    const isOwner = Boolean(user && tag.owner && tag.owner.toString() === (user._id || user.id || user.userId)?.toString());
    // Gift message is strictly separate from normal quote reveals (never consumes or replaces normal quote)

    // Resolve tier & limits (only authenticated users obtain subscriber quota)
    let isSubscriber = false;
    if (authUserId) {
        try {
            const activeSubs = await subscriptionRepository.findActiveSubscriptionsByUser(authUserId);
            if (activeSubs && activeSubs.length > 0) {
                isSubscriber = true;
            } else {
                const userDoc = await User.findById(authUserId).select("isPremium subscriptionTier");
                if (userDoc?.isPremium || userDoc?.subscriptionTier === "subscriber") {
                    isSubscriber = true;
                } else if (tag.owner && tag.owner.toString() === authUserId.toString() && tag.subscriptionType === "subscriber") {
                    isSubscriber = true;
                }
            }
        } catch (subErr) {}
    }
    const dailyLimit = isSubscriber ? 3 : 1;

    // Quota eligibility check with rolling 24-hour window for Free physical tags
    let usedToday = 0;
    let existingActiveQuote = null;
    let existingActiveAt = null;
    let existingSourceType = "scan";
    const nowMs = Date.now();

    const lastTagScan = await scanRepository.getLastScan(tag._id);
    const lastScanAt = resolveScanTimestamp(lastTagScan);
    if (
        lastTagScan?.quote &&
        lastTagScan.quote.isActive !== false &&
        !isGiftQuote(lastTagScan.quote) &&
        isRecordAfterTagReset(lastScanAt, tag.resetAt)
    ) {
        if (lastScanAt && nowMs - lastScanAt.getTime() < ROLLING_24H_MS) {
            existingActiveQuote = lastTagScan.quote;
            existingActiveAt = lastScanAt;
            existingSourceType = lastTagScan.sourceType || "scan";
        }
    }

    if (!existingActiveQuote && !isSubscriber) {
        try {
            const recentReceived = await receivedQuoteRepository.getQuotesWithin24Hours(authUserId || tag.owner || null, tag._id);
            if (recentReceived && recentReceived.length > 0 && recentReceived[0]?.quote && !isGiftQuote(recentReceived[0].quote)) {
                const recAt = recentReceived[0].receivedAt ? new Date(recentReceived[0].receivedAt) : new Date(recentReceived[0].createdAt);
                if (recAt && isRecordAfterTagReset(recAt, tag.resetAt) && nowMs - recAt.getTime() < ROLLING_24H_MS) {
                    existingActiveQuote = recentReceived[0].quote;
                    existingActiveAt = recAt;
                    existingSourceType = recentReceived[0].source || "scan";
                }
            }
        } catch (e) {}
    }

    if (isSubscriber && authUserId) {
        usedToday = await receivedQuoteRepository.countToday(authUserId, todayKey);
    } else {
        usedToday = existingActiveQuote ? 1 : 0;
    }

    // If quota reached
    if (usedToday >= dailyLimit) {
        if (existingActiveQuote) {
            const nextResetTime = (!isSubscriber && existingActiveAt)
                ? new Date(existingActiveAt.getTime() + ROLLING_24H_MS).toISOString()
                : getNextAvailableAt(tzOrReq || req || tz);
            const timeUntilResetMs = Math.max(0, new Date(nextResetTime).getTime() - nowMs);
            const formatted = formatQuotePayload(existingActiveQuote, existingSourceType, {
                isNewQuote: false,
                isAlreadyUnlocked: true,
                statusMessage: "Your next quote will be available in 24 hours.",
                giftInfo,
                giftDedication,
            });
            return {
                ...formatted,
                canReveal: false,
                remainingQuotesToday: 0,
                dailyLimit,
                dailyLimitReached: true,
                nextResetTime,
                timeUntilResetMs,
                usedToday,
                latestQuote: formatted,
                giftDedication: giftDedication || null,
                defaultCategory: tag.defaultCategory || null,
                isSubscriber,
                isAlreadyOwned,
                isOwner,
            };
        }

        const nextResetTime = getNextAvailableAt(tzOrReq || req || tz);
        const timeUntilResetMs = Math.max(0, new Date(nextResetTime).getTime() - nowMs);
        const appErr = new AppError(
            httpStatus.TOO_MANY_REQUESTS,
            "You've reached your reveal limit. Please check back later!",
            "DAILY_LIMIT_REACHED"
        );
        appErr.dailyLimitReached = true;
        appErr.nextResetTime = nextResetTime;
        appErr.timeUntilResetMs = timeUntilResetMs;
        throw appErr;
    }

    // BUG-W3-01: Atomic rolling 24h reveal slot reservation for Free physical tags
    // Prevents concurrent reveal requests on the same tag from both succeeding.
    let reservedFreeRevealAt = null;
    const previousLastRevealedAt = tag.lastRevealedAt || null;
    if (!isSubscriber) {
        const cutoff = new Date(nowMs - ROLLING_24H_MS);
        const reservedAt = new Date(nowMs);
        const reservedTag = await Tag.findOneAndUpdate(
            {
                _id: tag._id,
                $or: [
                    { lastRevealedAt: null },
                    { lastRevealedAt: { $exists: false } },
                    { lastRevealedAt: { $lte: cutoff } },
                ],
            },
            { $set: { lastRevealedAt: reservedAt } },
            { returnDocument: "after" }
        );

        if (!reservedTag) {
            const nextMs = (tag.lastRevealedAt ? new Date(tag.lastRevealedAt).getTime() : nowMs) + ROLLING_24H_MS;
            const nextResetTime = new Date(nextMs).toISOString();
            const timeUntilResetMs = Math.max(0, nextMs - nowMs);
            const appErr = new AppError(
                httpStatus.TOO_MANY_REQUESTS,
                "Your next quote will be available after 24 hours.",
                "DAILY_LIMIT_REACHED"
            );
            appErr.dailyLimitReached = true;
            appErr.nextResetTime = nextResetTime;
            appErr.timeUntilResetMs = timeUntilResetMs;
            throw appErr;
        }
        reservedFreeRevealAt = reservedAt;
        tag.lastRevealedAt = reservedAt;
    }

    // Persist first-scan category on Tag when selected on first reveal
    const normalizedRequestedCategory =
        typeof category === "string" && category.trim() ? category.trim().toLowerCase() : null;

    // Validate explicitly requested category against centralized active Category collection
    if (normalizedRequestedCategory && normalizedRequestedCategory !== "surprise-me") {
        const activeCategoryDoc = await Category.findOne({
            slug: normalizedRequestedCategory,
            isActive: true,
        })
            .select("_id slug")
            .lean();
        if (!activeCategoryDoc) {
            if (reservedFreeRevealAt) {
                await Tag.updateOne(
                    { _id: tag._id, lastRevealedAt: reservedFreeRevealAt },
                    { $set: { lastRevealedAt: previousLastRevealedAt } }
                ).catch(() => {});
            }
            throw new AppError(
                httpStatus.BAD_REQUEST,
                "Selected category is not available. Please choose an active category.",
                "INVALID_CATEGORY"
            );
        }
    }

    const isFirstReveal = !tag.firstRevealCompleted;
    const previousDefaultCategory = tag.defaultCategory || null;
    let effectiveDefaultCategory = previousDefaultCategory;
    let didSetDefaultCategory = false;

    if (!effectiveDefaultCategory && normalizedRequestedCategory && normalizedRequestedCategory !== "surprise-me") {
        effectiveDefaultCategory = normalizedRequestedCategory;
        await tagRepository.updateTag(tag._id, { defaultCategory: effectiveDefaultCategory });
        tag.defaultCategory = effectiveDefaultCategory;
        didSetDefaultCategory = true;
    }

    // Quote Selection: Priority 1 & 2: Active Quote Assignment (Tag > User)
    let assignedQuote = null;
    let assignmentSourceType = null;
    try {
        const tagAssignment = await quoteAssignmentService.getTopAssignmentByTag(tag._id);
        if (tagAssignment?.quote && tagAssignment.quote.isActive !== false) {
            assignedQuote = tagAssignment.quote;
            assignmentSourceType = "tag_assignment";
        } else if (tag.owner) {
            const userAssignment = await quoteAssignmentService.getTopAssignmentByUser(tag.owner);
            if (userAssignment?.quote && userAssignment.quote.isActive !== false) {
                assignedQuote = userAssignment.quote;
                assignmentSourceType = "user_assignment";
            }
        }
    } catch (err) {}

    // Never let a personal gift dedication assignment (or a quote from another category
    // when the user explicitly chose a category) replace the user's normal quote reveal
    let bypassedAssignedQuoteId = null;
    const isAssignedQuoteGift = Boolean(
        assignedQuote &&
        (assignedQuote.isGift ||
            assignedQuote.isPersonalGift ||
            String(assignedQuote.category || "").toLowerCase() === "gift" ||
            (giftQuote?._id && assignedQuote._id?.toString() === giftQuote._id.toString()))
    );
    const isAssignedQuoteWrongCategory = Boolean(
        assignedQuote &&
        normalizedRequestedCategory &&
        normalizedRequestedCategory !== "surprise-me" &&
        String(assignedQuote.category || "").toLowerCase() !== normalizedRequestedCategory
    );
    if (isAssignedQuoteGift || isAssignedQuoteWrongCategory) {
        bypassedAssignedQuoteId = assignedQuote._id;
        assignedQuote = null;
        assignmentSourceType = null;
    }

    // Compute 6-month no-repeat quote exclusion list for exact (User + Tag + Quote) combination.
    // Full reveal history is preserved permanently; quotes revealed > 6 months ago become eligible again.
    const sixMonthsAgo = getSixMonthsAgoDate();
    const recentSixMonthQuoteIds = [];
    const recentSixMonthQuoteIdSet = new Set();

    const addRecentQuoteId = (id) => {
        if (!id) return;
        const key = id.toString();
        if (!recentSixMonthQuoteIdSet.has(key)) {
            recentSixMonthQuoteIdSet.add(key);
            recentSixMonthQuoteIds.push(id);
        }
    };

    try {
        const recentScanIds = await scanRepository.getRecentlyRevealedQuoteIds(
            tag._id,
            targetUserId,
            sixMonthsAgo
        );
        if (Array.isArray(recentScanIds)) {
            for (const rid of recentScanIds) addRecentQuoteId(rid);
        }
    } catch (err) {}

    if (targetUserId) {
        try {
            const recentTagReceivedIds = await ReceivedQuote.find({
                user: targetUserId,
                "metadata.tagId": tag._id,
                receivedAt: { $gt: sixMonthsAgo },
            }).distinct("quote");
            if (Array.isArray(recentTagReceivedIds)) {
                for (const rid of recentTagReceivedIds) addRecentQuoteId(rid);
            }
        } catch (err) {}
    }

    if (assignedQuote && recentSixMonthQuoteIdSet.has(assignedQuote._id.toString())) {
        bypassedAssignedQuoteId = assignedQuote._id;
        assignedQuote = null;
        assignmentSourceType = null;
    }

    if (assignedQuote && targetUserId) {
        try {
            const alreadyReceivedOnPriorDay = await receivedQuoteRepository.hasReceivedQuoteOnPriorDay(
                targetUserId,
                assignedQuote._id,
                todayKey
            );
            if (alreadyReceivedOnPriorDay) {
                const unlockedTodayWithThisQuote = await receivedQuoteRepository.hasReceivedQuoteToday(
                    targetUserId,
                    assignedQuote._id,
                    todayKey
                );
                if (!unlockedTodayWithThisQuote) {
                    bypassedAssignedQuoteId = assignedQuote._id;
                    assignedQuote = null;
                    assignmentSourceType = null;
                }
            }
        } catch (err) {}
    }

    let selectedQuote = null;
    let quoteSource = null;

    if (assignedQuote) {
        selectedQuote = assignedQuote;
        quoteSource = assignmentSourceType;
    } else {
        // Priority 3: Rotating random quote enforcing 6-month (User + Tag + Quote) no-repeat rule
        const excludeIds = [];
        const excludeIdSet = new Set();
        const pushExcludeId = (id) => {
            if (!id) return;
            const key = id.toString();
            if (excludeIdSet.has(key)) return;
            excludeIdSet.add(key);
            try {
                excludeIds.push(new mongoose.Types.ObjectId(id));
            } catch {
                excludeIds.push(id);
            }
        };

        if (bypassedAssignedQuoteId) {
            pushExcludeId(bypassedAssignedQuoteId);
        }
        if (giftQuote?._id) {
            pushExcludeId(giftQuote._id);
        }

        for (const rid of recentSixMonthQuoteIds) {
            pushExcludeId(rid);
        }

        // Resolve target category filter:
        // - Plus subscriber: requested category (or all active categories when "surprise-me" / omitted)
        // - Free physical tag: tag.defaultCategory (persisted on first scan), fallback to inspiration/inspire for legacy tags
        let targetCategoryFilter = null;
        if (isSubscriber) {
            if (normalizedRequestedCategory && normalizedRequestedCategory !== "surprise-me") {
                targetCategoryFilter = normalizedRequestedCategory;
            }
        } else {
            targetCategoryFilter = effectiveDefaultCategory
                ? effectiveDefaultCategory
                : ["inspiration", "inspire"];
        }

        // Hero Quote on first reveal: prefer an active Hero quote in the chosen category, fallback to normal quote
        let randomQuotes = [];
        if (isFirstReveal) {
            const heroQuote = await quoteRepository.getHeroQuoteByCategory(targetCategoryFilter, excludeIds);
            if (heroQuote) {
                randomQuotes = [heroQuote];
            }
        }

        if (randomQuotes.length === 0) {
            const matchFilter = { isActive: true, isPersonalGift: { $ne: true }, isGift: { $ne: true }, category: { $ne: "gift" } };
            if (targetCategoryFilter) {
                matchFilter.category = Array.isArray(targetCategoryFilter)
                    ? { $in: targetCategoryFilter.map((c) => new RegExp(`^${c}$`, "i")) }
                    : { $regex: new RegExp(`^${targetCategoryFilter}$`, "i") };
            }
            if (excludeIds.length > 0) {
                matchFilter._id = { $nin: excludeIds };
            }

            randomQuotes = await Quote.aggregate([
                { $match: matchFilter },
                { $sample: { size: 1 } },
            ]);
        }

        if (!randomQuotes || randomQuotes.length === 0) {
            // If all quotes in category have been received, restart cycle (exclude only today's quotes)
            const todayReceivedIds = targetUserId
                ? (await ReceivedQuote.find({ user: targetUserId, dayKey: todayKey }).distinct("quote"))
                : [];
            const cycleFilter = { isActive: true, isPersonalGift: { $ne: true } };
            if (targetCategoryFilter) {
                cycleFilter.category = Array.isArray(targetCategoryFilter)
                    ? { $in: targetCategoryFilter.map((c) => new RegExp(`^${c}$`, "i")) }
                    : { $regex: new RegExp(`^${targetCategoryFilter}$`, "i") };
            }
            if (todayReceivedIds.length > 0) {
                cycleFilter._id = { $nin: todayReceivedIds };
            }
            randomQuotes = await Quote.aggregate([
                { $match: cycleFilter },
                { $sample: { size: 1 } },
            ]);
        }

        if (!randomQuotes || randomQuotes.length === 0) {
            const fallbackFilter = { isActive: true, isPersonalGift: { $ne: true } };
            if (targetCategoryFilter) {
                fallbackFilter.category = Array.isArray(targetCategoryFilter)
                    ? { $in: targetCategoryFilter.map((c) => new RegExp(`^${c}$`, "i")) }
                    : { $regex: new RegExp(`^${targetCategoryFilter}$`, "i") };
            }
            randomQuotes = await Quote.aggregate([
                { $match: fallbackFilter },
                { $sample: { size: 1 } },
            ]);
        }

        // When the user explicitly selected a category and it has zero active quotes,
        // do NOT silently substitute a quote from another category; rollback and return a clear error.
        if ((!randomQuotes || randomQuotes.length === 0) && normalizedRequestedCategory && normalizedRequestedCategory !== "surprise-me") {
            if (reservedFreeRevealAt) {
                await Tag.updateOne(
                    { _id: tag._id, lastRevealedAt: reservedFreeRevealAt },
                    { $set: { lastRevealedAt: previousLastRevealedAt } }
                ).catch(() => {});
            }
            if (didSetDefaultCategory) {
                await tagRepository.updateTag(tag._id, { defaultCategory: previousDefaultCategory }).catch(() => {});
                tag.defaultCategory = previousDefaultCategory;
            }
            throw new AppError(
                httpStatus.NOT_FOUND,
                "No quotes available in this category right now. Please choose another category.",
                "CATEGORY_NO_QUOTES_AVAILABLE"
            );
        }

        // Final fallback only when no specific category was requested
        if (!randomQuotes || randomQuotes.length === 0) {
            randomQuotes = await Quote.aggregate([
                { $match: { isActive: true, isPersonalGift: { $ne: true } } },
                { $sample: { size: 1 } },
            ]);
        }

        if (!randomQuotes || randomQuotes.length === 0) {
            if (reservedFreeRevealAt) {
                await Tag.updateOne(
                    { _id: tag._id, lastRevealedAt: reservedFreeRevealAt },
                    { $set: { lastRevealedAt: previousLastRevealedAt } }
                ).catch(() => {});
            }
            throw new AppError(
                httpStatus.NOT_FOUND,
                "No quote available for this QR code",
                "NO_QUOTE_AVAILABLE"
            );
        }

        selectedQuote = randomQuotes[0];
        quoteSource = "random";
    }

    // Mark firstRevealCompleted on Tag after first reveal
    if (!tag.firstRevealCompleted) {
        await tagRepository.updateTag(tag._id, { firstRevealCompleted: true });
        tag.firstRevealCompleted = true;
    }

    // Persist complete reveal history with reveal timestamp
    const revealedAt = new Date();
    await scanRepository.createPublicScan({
        tag: tag._id,
        quote: selectedQuote._id,
        category: selectedQuote.category,
        scanDateKey: todayKey,
        sourceType: quoteSource,
        revealedAt,
    });

    const scanUserId = user?.userId || user?._id || user?.id || null;
    if (scanUserId) {
        try {
            await scanRepository.createScan({
                tag: tag._id,
                user: scanUserId,
                quote: selectedQuote._id,
                category: selectedQuote.category,
                scanDateKey: todayKey,
                sourceType: quoteSource,
                revealedAt,
            });
        } catch (err) {}
    }

    // Persist ReceivedQuote and update streak at this exact moment
    let updatedStreak = null;
    if (targetUserId) {
        try {
            let categoryDoc = null;
            if (selectedQuote.category) {
                categoryDoc = await Category.findOne({
                    $or: [
                        { slug: selectedQuote.category.toString().toLowerCase() },
                        { name: new RegExp(`^${selectedQuote.category}$`, "i") },
                    ],
                });
            }

            const createdReceived = await receivedQuoteRepository.createReceivedQuote({
                user: targetUserId,
                quote: selectedQuote._id,
                category: categoryDoc?._id || null,
                categorySlug: categoryDoc?.slug || (selectedQuote.category ? selectedQuote.category.toString().toLowerCase() : "inspire"),
                receivedAt: revealedAt,
                source: "scan",
                dayKey: todayKey,
                isRead: true,
                metadata: {
                    tagCode: tag?.tagCode,
                    tagId: tag?._id,
                    sourceType: quoteSource,
                },
            });

            try {
                updatedStreak = await streakService.updateStreakAfterReceive(
                    targetUserId,
                    createdReceived.receivedAt,
                    tz || todayKey
                );
            } catch (streakErr) {}
        } catch (syncErr) {
            console.error("Failed to persist received quote on reveal:", syncErr);
        }
    }

    const newUsedToday = usedToday + 1;
    const remainingQuotesToday = Math.max(0, dailyLimit - newUsedToday);
    const canRevealNext = remainingQuotesToday > 0;
    const dailyLimitReached = !canRevealNext;

    let nextResetTime = null;
    let timeUntilResetMs = 0;
    if (dailyLimitReached) {
        if (!isSubscriber) {
            // BUG-W3-02: Rolling 24-hour reset window for Free physical tags
            const nextMs = Date.now() + ROLLING_24H_MS;
            nextResetTime = new Date(nextMs).toISOString();
            timeUntilResetMs = ROLLING_24H_MS;
        } else {
            nextResetTime = getNextAvailableAt(tzOrReq || req || tz);
            timeUntilResetMs = Math.max(0, new Date(nextResetTime).getTime() - Date.now());
        }
    }

    const formattedQuote = formatQuotePayload(selectedQuote, quoteSource, {
        isNewQuote: true,
        isAlreadyUnlocked: false,
        statusMessage: null,
        giftInfo,
        giftDedication,
    });

    const availableCategories = isSubscriber ? await getActiveSelectableCategories() : [];

    return {
        ...formattedQuote,
        canReveal: canRevealNext,
        remainingQuotesToday,
        dailyLimit,
        dailyLimitReached,
        nextResetTime,
        timeUntilResetMs,
        usedToday: newUsedToday,
        latestQuote: formattedQuote,
        giftDedication: giftDedication || null,
        giftCeremonyPending: false,
        giftOpenedAt: tag.giftOpenedAt || null,
        needsCategorySelection: false,
        defaultCategory: tag.defaultCategory || null,
        availableCategories,
        isSubscriber,
        isAlreadyOwned,
        isOwner,
        streak: updatedStreak ? {
            current: updatedStreak.current,
            longest: updatedStreak.longest,
            lastReceivedDate: updatedStreak.lastReceivedDate,
        } : null,
    };
};

// ===============================
// EXISTING SERVICE FUNCTIONS
// ===============================

/**
 * Smart assignment (user > tag + rotation + allowReuse)
 */
const getAssignedQuote = async (tagId, usedQuoteIds = []) => {
    // Tag-based assignment only
    const assignments = await quoteAssignmentService.getAssignmentsByTag(tagId);

    if (!assignments || !assignments.length) return null;

    // filter by allowReuse + already used
    const filtered = assignments.filter((a) => {
        if (!a.quote) return false;
        const qId = a.quote._id.toString();
        if (!a.quote.allowReuse && usedQuoteIds.includes(qId)) {
            return false;
        }
        return true;
    });

    const finalList = filtered.length ? filtered : assignments;
    const randomIndex = Math.floor(Math.random() * finalList.length);

    return {
        source: "tag",
        quote: finalList[randomIndex].quote,
    };
};

/**
 * Unlock tag (legacy alias for revealQuote)
 */
const unlockTag = async (tagCode, user, category, tz = null) => {
    return revealQuote(tagCode, user, category, tz);
};

// ===============================
// EXPORTS
// ===============================

export default {
    publicUnlock,
    revealQuote,
    markGiftOpened,
    unlockTag,
    getAssignedQuote,
    isRecordAfterTagReset,
};