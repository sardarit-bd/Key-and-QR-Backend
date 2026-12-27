import test from "node:test";
import assert from "node:assert/strict";
import {
  isGiftQuote,
  hasValidGiftDedication,
  isGiftCeremonyPending,
  resolveScanTimestamp,
} from "./tagUnlock.utils.js";

test("isGiftQuote excludes isPersonalGift, isGift, and category='gift' quotes", () => {
  assert.equal(isGiftQuote({ isPersonalGift: true, category: "faith" }), true);
  assert.equal(isGiftQuote({ isGift: true, category: "faith" }), true);
  assert.equal(isGiftQuote({ category: "gift" }), true);
  assert.equal(isGiftQuote({ category: "Gift" }), true);
  assert.equal(
    isGiftQuote({ isPersonalGift: false, isGift: false, category: "faith" }),
    false
  );
  assert.equal(isGiftQuote(null), false);
});

test("hasValidGiftDedication rejects empty or whitespace-only gift messages", () => {
  assert.equal(hasValidGiftDedication(null), false);
  assert.equal(hasValidGiftDedication({ text: "" }), false);
  assert.equal(hasValidGiftDedication({ text: "   \n  " }), false);
  assert.equal(hasValidGiftDedication({ text: "Happy Birthday!" }), true);
});

test("isGiftCeremonyPending shows on first-ever gift scan and never blocks after firstRevealCompleted or giftOpenedAt", () => {
  const validDedication = { text: "With love", senderName: "Mom" };

  // First-ever scan of gifted tag
  assert.equal(
    isGiftCeremonyPending({
      giftDedication: validDedication,
      giftOpenedAt: null,
      firstRevealCompleted: false,
      isTagClaimed: false,
      isAlreadyOwned: false,
    }),
    true
  );

  // Empty/whitespace gift dedication must not trigger blank ceremony
  assert.equal(
    isGiftCeremonyPending({
      giftDedication: { text: "   " },
      giftOpenedAt: null,
      firstRevealCompleted: false,
      isTagClaimed: false,
      isAlreadyOwned: false,
    }),
    false
  );

  // After initial reveal is completed (e.g., 24h later), Gift Ceremony must not block daily quotes
  assert.equal(
    isGiftCeremonyPending({
      giftDedication: validDedication,
      giftOpenedAt: null,
      firstRevealCompleted: true,
      isTagClaimed: false,
      isAlreadyOwned: false,
    }),
    false
  );

  // After giftOpenedAt is recorded
  assert.equal(
    isGiftCeremonyPending({
      giftDedication: validDedication,
      giftOpenedAt: new Date("2026-12-26T00:00:00Z"),
      firstRevealCompleted: false,
      isTagClaimed: false,
      isAlreadyOwned: false,
    }),
    false
  );
});

test("resolveScanTimestamp prefers revealedAt over createdAt and handles missing values", () => {
  const revealedAt = new Date("2026-12-26T12:00:00Z");
  const createdAt = new Date("2026-12-25T12:00:00Z");

  assert.equal(
    resolveScanTimestamp({ revealedAt, createdAt })?.toISOString(),
    revealedAt.toISOString()
  );
  assert.equal(
    resolveScanTimestamp({ createdAt })?.toISOString(),
    createdAt.toISOString()
  );
  assert.equal(resolveScanTimestamp(null), null);
});
