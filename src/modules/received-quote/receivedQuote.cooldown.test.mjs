import test from "node:test";
import assert from "node:assert/strict";
import receivedQuoteService from "./receivedQuote.service.js";
import receivedQuoteRepository from "./receivedQuote.repository.js";
import ReceivedQuote from "./receivedQuote.model.js";

const { evaluateRolling24hCooldown } = receivedQuoteService;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

test("cooldown is active just before 24 hours (1 second remaining)", () => {
  const lastAt = new Date("2026-12-21T14:00:00.000Z");
  const nowMs = lastAt.getTime() + DAY_MS - 1000;

  const res = evaluateRolling24hCooldown(lastAt, nowMs);
  assert.equal(res.isInCooldown, true);
  assert.equal(res.nextAvailableAt, "2026-12-22T14:00:00.000Z");
  assert.equal(res.timeUntilResetMs, 1000);
});

test("cooldown is active 1ms before 24 hours", () => {
  const lastAt = new Date("2026-12-21T14:00:00.000Z");
  const nowMs = lastAt.getTime() + DAY_MS - 1;

  const res = evaluateRolling24hCooldown(lastAt, nowMs);
  assert.equal(res.isInCooldown, true);
  assert.equal(res.timeUntilResetMs, 1);
});

test("cooldown expires at exactly 24 hours", () => {
  const lastAt = new Date("2026-12-21T14:00:00.000Z");
  const nowMs = lastAt.getTime() + DAY_MS;

  const res = evaluateRolling24hCooldown(lastAt, nowMs);
  assert.equal(res.isInCooldown, false);
  assert.equal(res.nextAvailableAt, null);
  assert.equal(res.timeUntilResetMs, 0);
});

test("cooldown is expired after 24 hours", () => {
  const lastAt = new Date("2026-12-21T14:00:00.000Z");
  const nowMs = lastAt.getTime() + DAY_MS + 5 * 60 * 1000;

  const res = evaluateRolling24hCooldown(lastAt, nowMs);
  assert.equal(res.isInCooldown, false);
  assert.equal(res.nextAvailableAt, null);
  assert.equal(res.timeUntilResetMs, 0);
});

test("timezone and UTC midnight boundary cases evaluate consistently in epoch ms", () => {
  // 2026-12-21T23:30:00+06:00 === 2026-12-21T17:30:00.000Z
  const lastStr = "2026-12-21T23:30:00+06:00";
  const expectedUnlockMs = new Date("2026-12-22T17:30:00.000Z").getTime();

  // 1 minute before unlock (already next calendar day in UTC and +06:00)
  const before = evaluateRolling24hCooldown(lastStr, expectedUnlockMs - 60_000);
  assert.equal(before.isInCooldown, true);
  assert.equal(before.nextAvailableAt, "2026-12-22T17:30:00.000Z");
  assert.equal(before.timeUntilResetMs, 60_000);

  // At exact unlock across negative offset (-05:00)
  const atExact = evaluateRolling24hCooldown(lastStr, new Date("2026-12-22T12:30:00-05:00").getTime());
  assert.equal(atExact.isInCooldown, false);
  assert.equal(atExact.nextAvailableAt, null);
});

test("cooldown is active at 23 hours 59 minutes (blocked)", () => {
  const lastAt = new Date("2026-12-21T14:00:00.000Z");
  const nowMs = lastAt.getTime() + 23 * HOUR_MS + 59 * 60 * 1000;

  const res = evaluateRolling24hCooldown(lastAt, nowMs);
  assert.equal(res.isInCooldown, true);
  assert.equal(res.nextAvailableAt, "2026-12-22T14:00:00.000Z");
  assert.equal(res.timeUntilResetMs, 60 * 1000);
});

test("cooldown is expired at 25 hours, 48 hours, and 72 hours (eligible)", () => {
  const lastAt = new Date("2026-12-19T14:00:00.000Z");

  for (const hours of [25, 48, 72]) {
    const res = evaluateRolling24hCooldown(lastAt, lastAt.getTime() + hours * HOUR_MS);
    assert.equal(res.isInCooldown, false, `Expected eligible at ${hours}h`);
    assert.equal(res.nextAvailableAt, null);
    assert.equal(res.timeUntilResetMs, 0);
  }
});

test("countToday excludes personal gift claim records so claiming a gift never consumes daily reveal quota", async (t) => {
  let capturedFilter = null;
  t.mock.method(ReceivedQuote, "countDocuments", async (filter) => {
    capturedFilter = filter;
    return 0;
  });

  const count = await receivedQuoteRepository.countToday("user-premium-1", "2026-12-23");
  assert.equal(count, 0);
  assert.equal(capturedFilter.user, "user-premium-1");
  assert.equal(capturedFilter.dayKey, "2026-12-23");
  assert.deepEqual(capturedFilter.source, { $ne: "personal" });
  assert.deepEqual(capturedFilter.categorySlug, { $ne: "gift" });
});

test("existsForToday, getTodayReceivedQuotes, and getQuotesWithin24Hours all exclude personal gift records", async (t) => {
  let existsFilter = null;
  const findFilters = [];

  t.mock.method(ReceivedQuote, "exists", async (filter) => {
    existsFilter = filter;
    return null;
  });
  t.mock.method(ReceivedQuote, "find", (filter) => {
    findFilters.push(filter);
    return {
      sort() { return this; },
      populate() { return this; },
      then(resolve) { resolve([]); },
    };
  });

  await receivedQuoteRepository.existsForToday("user-1", "2026-12-23");
  await receivedQuoteRepository.getTodayReceivedQuotes("user-1", "2026-12-23");
  await receivedQuoteRepository.getQuotesWithin24Hours("user-1", "tag-1");

  assert.deepEqual(existsFilter.source, { $ne: "personal" });
  assert.deepEqual(existsFilter.categorySlug, { $ne: "gift" });
  assert.equal(findFilters.length, 2);
  for (const f of findFilters) {
    assert.deepEqual(f.source, { $ne: "personal" });
    assert.deepEqual(f.categorySlug, { $ne: "gift" });
  }
});

test("null or invalid lastReceivedAt does not block", () => {
  assert.equal(evaluateRolling24hCooldown(null).isInCooldown, false);
  assert.equal(evaluateRolling24hCooldown(undefined).isInCooldown, false);
  assert.equal(evaluateRolling24hCooldown("not-a-date").isInCooldown, false);
});
