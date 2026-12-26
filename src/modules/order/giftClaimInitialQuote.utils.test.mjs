import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  isValidPreClaimInitialScan,
  buildBackfillReceivedQuotePayload,
  buildFallbackLatestReceivedQuoteFromScan,
} from "./giftClaimInitialQuote.utils.js";

test("Test A: valid guest pre-claim ScanHistory Initial Quote produces source:'scan' backfill payload", () => {
  const tagId = new mongoose.Types.ObjectId();
  const quoteId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const orderId = new mongoose.Types.ObjectId();
  const revealedAt = new Date("2026-12-26T08:00:00Z");

  const tag = { _id: tagId, tagCode: "TAG-GIFT-1", defaultCategory: "faith", resetAt: null };
  const lastScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: tagId,
    user: null,
    category: "faith",
    sourceType: "random",
    revealedAt,
    quote: {
      _id: quoteId,
      text: "Walk in faith.",
      category: "faith",
      isActive: true,
      isGift: false,
      isPersonalGift: false,
    },
  };

  assert.equal(isValidPreClaimInitialScan(lastScan, tag), true);

  const payload = buildBackfillReceivedQuotePayload({ userId, lastScan, tag, orderId });
  assert.equal(payload.user.toString(), userId.toString());
  assert.equal(payload.quote.toString(), quoteId.toString());
  assert.equal(payload.source, "scan");
  assert.equal(payload.categorySlug, "faith");
  assert.equal(payload.receivedAt.toISOString(), revealedAt.toISOString());
  assert.equal(payload.metadata.backfilledFromGiftClaim, true);
});

test("Test B: Gift Message / personal gift quote is strictly rejected from Initial Quote backfill and fallback", () => {
  const tagId = new mongoose.Types.ObjectId();
  const tag = { _id: tagId, tagCode: "TAG-GIFT-2", defaultCategory: "love", resetAt: null };

  const giftScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: tagId,
    category: "gift",
    revealedAt: new Date("2026-12-26T08:00:00Z"),
    quote: {
      _id: new mongoose.Types.ObjectId(),
      text: "Happy Birthday from Mom!",
      category: "gift",
      isActive: true,
      isGift: true,
      isPersonalGift: true,
    },
  };

  assert.equal(isValidPreClaimInitialScan(giftScan, tag), false);
  assert.equal(buildFallbackLatestReceivedQuoteFromScan(giftScan, tag), null);
});

test("Test C: Existing claimed account recovery builds Dashboard fallback from valid ScanHistory", () => {
  const tagId = new mongoose.Types.ObjectId();
  const quoteId = new mongoose.Types.ObjectId();
  const revealedAt = new Date("2026-12-25T10:00:00Z");

  const ownedTag = { _id: tagId, tagCode: "TAG-CLAIMED-1", defaultCategory: "strength", resetAt: null };
  const lastScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: tagId,
    category: "strength",
    revealedAt,
    quote: {
      _id: quoteId,
      text: "Strength grows in quiet moments.",
      category: "strength",
      isActive: true,
      isGift: false,
      isPersonalGift: false,
    },
  };

  const fallback = buildFallbackLatestReceivedQuoteFromScan(lastScan, ownedTag);
  assert.ok(fallback);
  assert.equal(fallback.quote._id.toString(), quoteId.toString());
  assert.equal(fallback.source, "scan");
  assert.equal(fallback.categorySlug, "strength");
  assert.equal(fallback.order, null);
});

test("Test D: Idempotency — deterministic user+quote backfill check prevents duplicates", () => {
  const tagId = new mongoose.Types.ObjectId();
  const quoteId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const existingRecords = [];

  const tag = { _id: tagId, tagCode: "TAG-IDEM", defaultCategory: "hope", resetAt: null };
  const lastScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: tagId,
    category: "hope",
    revealedAt: new Date("2026-12-26T09:00:00Z"),
    quote: { _id: quoteId, text: "Hold onto hope.", category: "hope", isActive: true },
  };

  // Simulate two claim attempts with idempotency check
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const exists = existingRecords.some(
      (r) => r.user.toString() === userId.toString() && r.quote.toString() === quoteId.toString()
    );
    if (!exists && isValidPreClaimInitialScan(lastScan, tag)) {
      existingRecords.push(buildBackfillReceivedQuotePayload({ userId, lastScan, tag }));
    }
  }

  assert.equal(existingRecords.length, 1);
});

test("Test E: Scan invalidated by tag.resetAt or mismatched tagId is rejected", () => {
  const tagId = new mongoose.Types.ObjectId();
  const otherTagId = new mongoose.Types.ObjectId();
  const tag = {
    _id: tagId,
    tagCode: "TAG-RESET",
    defaultCategory: "faith",
    resetAt: new Date("2026-12-26T10:00:00Z"),
  };

  const preResetScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: tagId,
    revealedAt: new Date("2026-12-26T09:00:00Z"),
    quote: { _id: new mongoose.Types.ObjectId(), text: "Old quote", category: "faith", isActive: true },
  };
  assert.equal(isValidPreClaimInitialScan(preResetScan, tag), false);

  const wrongTagScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: otherTagId,
    revealedAt: new Date("2026-12-26T11:00:00Z"),
    quote: { _id: new mongoose.Types.ObjectId(), text: "Other tag quote", category: "faith", isActive: true },
  };
  assert.equal(isValidPreClaimInitialScan(wrongTagScan, tag), false);
});

test("Test F: Normal non-gift scan after resetAt remains valid", () => {
  const tagId = new mongoose.Types.ObjectId();
  const tag = {
    _id: tagId,
    tagCode: "TAG-NORMAL",
    defaultCategory: "inspire",
    resetAt: new Date("2026-12-25T00:00:00Z"),
  };
  const validScan = {
    _id: new mongoose.Types.ObjectId(),
    tag: tagId,
    revealedAt: new Date("2026-12-26T12:00:00Z"),
    quote: { _id: new mongoose.Types.ObjectId(), text: "Shine bright.", category: "inspire", isActive: true },
  };
  assert.equal(isValidPreClaimInitialScan(validScan, tag), true);
});
