/**
 * Pure helpers for physical-tag Gift Message separation and 24-hour cooldown consistency.
 */

export const isGiftQuote = (quote) =>
  Boolean(
    quote &&
      (quote.isPersonalGift ||
        quote.isGift ||
        String(quote.category || "").trim().toLowerCase() === "gift")
  );

export const hasValidGiftDedication = (giftDedication) =>
  Boolean(
    giftDedication &&
      typeof giftDedication.text === "string" &&
      giftDedication.text.trim().length > 0
  );

export const isGiftCeremonyPending = ({
  giftDedication = null,
  giftOpenedAt = null,
  firstRevealCompleted = false,
  isTagClaimed = false,
  isAlreadyOwned = false,
} = {}) =>
  Boolean(
    hasValidGiftDedication(giftDedication) &&
      !giftOpenedAt &&
      !firstRevealCompleted &&
      (!isTagClaimed || !isAlreadyOwned)
  );

export const resolveScanTimestamp = (scanRecord) => {
  const raw = scanRecord?.revealedAt || scanRecord?.createdAt || null;
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};
