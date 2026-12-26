import { getDayKey } from "../../utils/dateUtils.js";

/**
 * Validates whether a ScanHistory record represents a real, non-gift Initial Quote
 * revealed on `tag` after any `tag.resetAt` boundary.
 */
export function isValidPreClaimInitialScan(lastScan, tag) {
  if (!lastScan || !lastScan.quote || !tag) {
    return false;
  }

  // Verify scan belongs to this exact tag when tag ref is present
  if (lastScan.tag && tag._id) {
    const scanTagId = (lastScan.tag._id || lastScan.tag).toString();
    if (scanTagId !== tag._id.toString()) {
      return false;
    }
  }

  const q = lastScan.quote;
  if (q.isActive === false) {
    return false;
  }

  // Exclude Gift Messages / personal gift quotes
  const cat = String(q.category || lastScan.category || "").trim().toLowerCase();
  if (q.isGift || q.isPersonalGift || cat === "gift") {
    return false;
  }

  // Respect tag.resetAt boundary
  if (tag.resetAt) {
    const scanDate = lastScan.revealedAt || lastScan.createdAt;
    if (!scanDate) return false;
    if (new Date(scanDate).getTime() < new Date(tag.resetAt).getTime()) {
      return false;
    }
  }

  return Boolean(q._id);
}

/**
 * Builds the idempotent ReceivedQuote document payload to backfill a guest's
 * pre-claim Initial Quote during gift tag claiming.
 */
export function buildBackfillReceivedQuotePayload({ userId, lastScan, tag, orderId = null }) {
  const q = lastScan.quote;
  const receivedAt = lastScan.revealedAt
    ? new Date(lastScan.revealedAt)
    : lastScan.createdAt
      ? new Date(lastScan.createdAt)
      : new Date();

  const categorySlug = String(
    q.category || lastScan.category || tag?.defaultCategory || "inspire"
  )
    .trim()
    .toLowerCase();

  return {
    user: userId,
    quote: q._id,
    order: orderId || null,
    category: null,
    categorySlug,
    receivedAt,
    source: "scan",
    dayKey: getDayKey(null, receivedAt),
    isRead: true,
    metadata: {
      tagCode: tag?.tagCode || null,
      tagId: tag?._id || null,
      orderId: orderId ? orderId.toString() : null,
      sourceType: lastScan.sourceType || "scan",
      backfilledFromGiftClaim: true,
    },
  };
}

/**
 * Adapts a valid pre-claim ScanHistory record into the ReceivedQuote shape
 * expected by `dashboardService.getHomeData()` for existing already-claimed accounts.
 */
export function buildFallbackLatestReceivedQuoteFromScan(lastScan, tag) {
  if (!isValidPreClaimInitialScan(lastScan, tag)) {
    return null;
  }
  const q = lastScan.quote;
  const receivedAt = lastScan.revealedAt
    ? new Date(lastScan.revealedAt)
    : lastScan.createdAt
      ? new Date(lastScan.createdAt)
      : new Date();

  return {
    _id: lastScan._id,
    quote: q,
    category: null,
    categorySlug: String(q.category || lastScan.category || tag?.defaultCategory || "inspire")
      .trim()
      .toLowerCase(),
    receivedAt,
    source: "scan",
    order: null,
  };
}
