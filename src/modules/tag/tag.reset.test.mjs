import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Tag from "./tag.model.js";
import QuoteAssignment from "../quoteAssignment/quoteAssignment.model.js";
import PendingQuote from "../../models/pendingQuote.model.js";
import tagService from "./tag.service.js";
import tagRepository from "./tag.repository.js";
import tagUnlockService from "../scan/tag-unlock.service.js";

const { resetTagToUnused } = tagService;
const { isRecordAfterTagReset } = tagUnlockService;

const EXPECTED_CANONICAL_UNUSED_FIELDS = {
  owner: null,
  isActivated: false,
  isActive: true,
  subscriptionType: "free",
  activatedAt: null,
  personalMessage: null,
  assignedOrderId: null,
  assignedGiftId: null,
  defaultCategory: null,
  firstRevealCompleted: false,
  giftOpenedAt: null,
  lastRevealedAt: null,
  giftClaimedAt: null,
  giftBuyer: null,
};

function setupMockSession(t, { withTransactionImpl } = {}) {
  let ended = false;
  t.mock.method(mongoose, "startSession", async () => ({
    withTransaction: withTransactionImpl || (async (fn) => fn()),
    endSession: async () => {
      ended = true;
    },
  }));
  return () => ended;
}

test("rejects invalid ObjectId with 400", async () => {
  await assert.rejects(
    () => resetTagToUnused("not-a-valid-id"),
    (err) => err?.statusCode === 400 && /Invalid Tag ID/i.test(err.message)
  );
});

test("returns 404 when tag does not exist", async (t) => {
  const tagId = new mongoose.Types.ObjectId().toString();
  t.mock.method(Tag, "findById", async () => null);

  await assert.rejects(
    () => resetTagToUnused(tagId),
    (err) => err?.statusCode === 404 && /Tag not found/i.test(err.message)
  );
});

test("ordinary activated Tag reset clears owner, category, QuoteAssignment, sets resetAt, and preserves tagCode", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  const existingTag = {
    _id: tagId,
    tagCode: "TAG-ACT-001",
    batchId: "BATCH-2026-01",
    owner: new mongoose.Types.ObjectId(),
    isActivated: true,
    isActive: true,
    subscriptionType: "subscriber",
    assignedOrderId: new mongoose.Types.ObjectId(),
    assignedGiftId: null,
    defaultCategory: "strength",
    personalMessage: null,
  };

  let deleteFilter = null;
  let pendingFilter = null;
  let pendingUpdate = null;
  let tagUpdate = null;

  t.mock.method(Tag, "findById", async () => existingTag);
  const wasEnded = setupMockSession(t);
  t.mock.method(QuoteAssignment, "deleteMany", async (filter) => {
    deleteFilter = filter;
    return { deletedCount: 1 };
  });
  t.mock.method(PendingQuote, "updateMany", async (filter, update) => {
    pendingFilter = filter;
    pendingUpdate = update;
    return { modifiedCount: 0 };
  });
  t.mock.method(Tag, "findByIdAndUpdate", async (_id, update) => {
    tagUpdate = update;
    return { _id: tagId, tagCode: existingTag.tagCode, batchId: existingTag.batchId, ...update.$set };
  });

  const result = await resetTagToUnused(tagId.toString());

  assert.equal(wasEnded(), true);
  assert.equal(result.tagCode, "TAG-ACT-001");
  assert.equal(result.batchId, "BATCH-2026-01");
  assert.equal(result.owner, null);
  assert.equal(result.isActivated, false);
  assert.equal(result.isActive, true);
  assert.equal(result.defaultCategory, null);
  assert.ok(result.resetAt instanceof Date);
  assert.deepEqual(deleteFilter, { tag: tagId });
  assert.deepEqual(pendingFilter, { assignedTag: tagId });
  assert.deepEqual(pendingUpdate, {
    $set: {
      assignedTag: null,
      assignmentStatus: "unassigned",
      assignedAt: null,
      assignedBy: null,
    },
  });
  for (const [k, v] of Object.entries(EXPECTED_CANONICAL_UNUSED_FIELDS)) {
    assert.equal(tagUpdate.$set[k], v);
  }
});

test("disabled Tag reset re-enables tag in canonical unused state", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  const disabledTag = {
    _id: tagId,
    tagCode: "TAG-DIS-002",
    batchId: "BATCH-2026-02",
    owner: new mongoose.Types.ObjectId(),
    isActivated: true,
    isActive: false,
    assignedGiftId: null,
  };

  t.mock.method(Tag, "findById", async () => disabledTag);
  setupMockSession(t);
  t.mock.method(QuoteAssignment, "deleteMany", async () => ({ deletedCount: 0 }));
  t.mock.method(PendingQuote, "updateMany", async () => ({ modifiedCount: 0 }));
  t.mock.method(Tag, "findByIdAndUpdate", async (_id, update) => ({
    _id: tagId,
    tagCode: disabledTag.tagCode,
    ...update.$set,
  }));

  const result = await resetTagToUnused(tagId.toString());
  assert.equal(result.isActive, true);
  assert.equal(result.isActivated, false);
  assert.equal(result.owner, null);
});

test("approved, pending, rejected, and already-claimed gift Tag reset unlinks PendingQuote by _id OR assignedTag without mutating status or auditHistory", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  const giftId = new mongoose.Types.ObjectId();
  const claimedGiftTag = {
    _id: tagId,
    tagCode: "TAG-GIFT-003",
    batchId: "BATCH-2026-03",
    owner: new mongoose.Types.ObjectId(),
    giftBuyer: new mongoose.Types.ObjectId(),
    giftClaimedAt: new Date(),
    giftOpenedAt: new Date(),
    personalMessage: "Happy Anniversary!",
    isActivated: true,
    isActive: true,
    assignedGiftId: giftId,
    assignedOrderId: new mongoose.Types.ObjectId(),
  };

  let pendingFilter = null;
  let pendingUpdate = null;

  t.mock.method(Tag, "findById", async () => claimedGiftTag);
  setupMockSession(t);
  t.mock.method(QuoteAssignment, "deleteMany", async () => ({ deletedCount: 1 }));
  t.mock.method(PendingQuote, "updateMany", async (filter, update) => {
    pendingFilter = filter;
    pendingUpdate = update;
    return { modifiedCount: 1 };
  });
  t.mock.method(Tag, "findByIdAndUpdate", async (_id, update) => ({
    _id: tagId,
    tagCode: claimedGiftTag.tagCode,
    ...update.$set,
  }));

  const result = await resetTagToUnused(tagId.toString());

  assert.deepEqual(pendingFilter, {
    $or: [{ _id: giftId }, { assignedTag: tagId }],
  });
  assert.deepEqual(pendingUpdate, {
    $set: {
      assignedTag: null,
      assignmentStatus: "unassigned",
      assignedAt: null,
      assignedBy: null,
    },
  });
  // Must NOT touch status, auditHistory, text, approvedAt, rejectedAt
  assert.equal("status" in pendingUpdate.$set, false);
  assert.equal("auditHistory" in pendingUpdate.$set, false);
  assert.equal(result.assignedGiftId, null);
  assert.equal(result.giftBuyer, null);
  assert.equal(result.giftClaimedAt, null);
  assert.equal(result.giftOpenedAt, null);
  assert.equal(result.personalMessage, null);
});

test("PendingQuote out-of-sync (Tag.assignedGiftId is null) still unlinks via assignedTag", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  const outOfSyncTag = {
    _id: tagId,
    tagCode: "TAG-SYNC-004",
    assignedGiftId: null,
  };

  let pendingFilter = null;
  t.mock.method(Tag, "findById", async () => outOfSyncTag);
  setupMockSession(t);
  t.mock.method(QuoteAssignment, "deleteMany", async () => ({ deletedCount: 0 }));
  t.mock.method(PendingQuote, "updateMany", async (filter) => {
    pendingFilter = filter;
    return { modifiedCount: 1 };
  });
  t.mock.method(Tag, "findByIdAndUpdate", async (_id, update) => ({
    _id: tagId,
    tagCode: outOfSyncTag.tagCode,
    ...update.$set,
  }));

  await resetTagToUnused(tagId.toString());
  assert.deepEqual(pendingFilter, { assignedTag: tagId });
});

test("fails safely with 503 TRANSACTION_UNSUPPORTED when MongoDB transactions are unavailable (no partial writes)", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  t.mock.method(Tag, "findById", async () => ({ _id: tagId, tagCode: "TAG-TXN-005" }));

  let tagUpdateCalled = false;
  setupMockSession(t, {
    withTransactionImpl: async () => {
      const err = new Error("Transaction numbers are only allowed on a replica set member or mongos");
      err.code = 20;
      throw err;
    },
  });
  t.mock.method(Tag, "findByIdAndUpdate", async () => {
    tagUpdateCalled = true;
    return null;
  });

  await assert.rejects(
    () => resetTagToUnused(tagId.toString()),
    (err) => err?.statusCode === 503 && /transaction support/i.test(err.message)
  );
  assert.equal(tagUpdateCalled, false);
});

test("old Order references do not block a reset/resold Tag from appearing unassigned in inventory", async (t) => {
  const resetTagId = new mongoose.Types.ObjectId();
  const stillAssignedTagId = new mongoose.Types.ObjectId();

  const mockOrderModel = {
    aggregate: async () => [{ _id: null, tags: [resetTagId, stillAssignedTagId] }],
  };
  t.mock.method(mongoose, "model", (name) => {
    if (name === "Order") return mockOrderModel;
    return Tag;
  });
  t.mock.method(Tag, "find", () => ({
    select: () => Promise.resolve([{ _id: stillAssignedTagId }]),
  }));
  let countFilter = null;
  t.mock.method(Tag, "countDocuments", async (filter) => {
    countFilter = filter;
    return 1;
  });

  const count = await tagRepository.countUnassignedTags();
  assert.equal(count, 1);
  assert.equal(countFilter.assignedOrderId, null);
  assert.deepEqual(countFilter._id.$nin, [stillAssignedTagId.toString()]);
});

test("isRecordAfterTagReset isolates previous customer's cooldown and latestQuote after reset without deleting history", () => {
  const beforeReset = new Date("2026-12-20T08:00:00Z");
  const resetAt = new Date("2026-12-20T10:00:00Z");
  const afterReset = new Date("2026-12-20T10:05:00Z");

  // Never reset -> all records valid
  assert.equal(isRecordAfterTagReset(beforeReset, null), true);
  // Previous customer's scan before resetAt -> ignored
  assert.equal(isRecordAfterTagReset(beforeReset, resetAt), false);
  // Missing date when resetAt exists -> ignored
  assert.equal(isRecordAfterTagReset(null, resetAt), false);
  // New customer's scan on or after resetAt -> respected
  assert.equal(isRecordAfterTagReset(resetAt, resetAt), true);
  assert.equal(isRecordAfterTagReset(afterReset, resetAt), true);
});
