import test from "node:test";
import assert from "node:assert/strict";
import Tag from "./tag.model.js";
import TagBatch from "./tagBatch.model.js";
import tagRepository from "./tag.repository.js";
import tagService from "./tag.service.js";

test("tagService.deleteBatch permanently deletes an empty batch", async () => {
  const origFindOne = TagBatch.findOne;
  const origBatchDeleteOne = TagBatch.deleteOne;
  const origTagFind = Tag.find;

  let deletedBatchQuery = null;

  TagBatch.findOne = async ({ batchId }) =>
    batchId === "BATCH-EMPTY-01" ? { _id: "batch_empty_1", batchId: "BATCH-EMPTY-01" } : null;
  Tag.find = async () => [];
  TagBatch.deleteOne = async (query) => {
    deletedBatchQuery = query;
    return { deletedCount: 1 };
  };

  try {
    const result = await tagService.deleteBatch("BATCH-EMPTY-01");
    assert.equal(result.batchId, "BATCH-EMPTY-01");
    assert.equal(result.batchDeleted, true);
    assert.equal(result.deleted, 0);
    assert.equal(result.remainingCount, 0);
    assert.deepEqual(deletedBatchQuery, { _id: "batch_empty_1" });
  } finally {
    TagBatch.findOne = origFindOne;
    TagBatch.deleteOne = origBatchDeleteOne;
    Tag.find = origTagFind;
  }
});

test("tagService.deleteBatch permanently deletes a batch and all its unused tags", async () => {
  const origFindOne = TagBatch.findOne;
  const origBatchDeleteOne = TagBatch.deleteOne;
  const origTagFind = Tag.find;
  const origTagDeleteMany = Tag.deleteMany;
  const origGetAssigned = tagRepository.getAssignedTagIdsFromActiveOrders;

  let deletedTagIds = [];
  let deletedBatchQuery = null;

  TagBatch.findOne = async () => ({ _id: "batch_unused_1", batchId: "BATCH-UNUSED-01" });
  Tag.find = async () => [
    { _id: "t1", tagCode: "TAG-001", isActivated: false, owner: null, assignedOrderId: null },
    { _id: "t2", tagCode: "TAG-002", isActivated: false, owner: null, assignedOrderId: null },
  ];
  tagRepository.getAssignedTagIdsFromActiveOrders = async () => [];
  Tag.deleteMany = async ({ _id }) => {
    deletedTagIds.push(..._id.$in);
    return { deletedCount: _id.$in.length };
  };
  TagBatch.deleteOne = async (query) => {
    deletedBatchQuery = query;
    return { deletedCount: 1 };
  };

  try {
    const result = await tagService.deleteBatch("BATCH-UNUSED-01");
    assert.equal(result.batchDeleted, true);
    assert.equal(result.total, 2);
    assert.equal(result.deleted, 2);
    assert.equal(result.remainingCount, 0);
    assert.deepEqual(deletedTagIds, ["t1", "t2"]);
    assert.deepEqual(deletedBatchQuery, { _id: "batch_unused_1" });
  } finally {
    TagBatch.findOne = origFindOne;
    TagBatch.deleteOne = origBatchDeleteOne;
    Tag.find = origTagFind;
    Tag.deleteMany = origTagDeleteMany;
    tagRepository.getAssignedTagIdsFromActiveOrders = origGetAssigned;
  }
});

test("tagService.deleteBatch blocks deletion with 409 when batch has activated, claimed, or order-linked tags", async () => {
  const origFindOne = TagBatch.findOne;
  const origBatchDeleteOne = TagBatch.deleteOne;
  const origTagFind = Tag.find;
  const origTagDeleteMany = Tag.deleteMany;
  const origGetAssigned = tagRepository.getAssignedTagIdsFromActiveOrders;

  let tagDeleteCalled = false;
  let batchDeleteCalled = false;

  TagBatch.findOne = async () => ({ _id: "batch_used_1", batchId: "BATCH-USED-01" });
  Tag.find = async () => [
    { _id: "t1", tagCode: "TAG-101", isActivated: true, owner: null, assignedOrderId: null },
    { _id: "t2", tagCode: "TAG-102", isActivated: false, owner: "user_1", assignedOrderId: null },
    { _id: "t3", tagCode: "TAG-103", isActivated: false, owner: null, assignedOrderId: "order_1" },
    { _id: "t4", tagCode: "TAG-104", isActivated: false, owner: null, assignedOrderId: null },
  ];
  tagRepository.getAssignedTagIdsFromActiveOrders = async () => [];
  Tag.deleteMany = async () => {
    tagDeleteCalled = true;
    return { deletedCount: 0 };
  };
  TagBatch.deleteOne = async () => {
    batchDeleteCalled = true;
    return { deletedCount: 0 };
  };

  try {
    await assert.rejects(
      () => tagService.deleteBatch("BATCH-USED-01"),
      (err) => {
        assert.equal(err.statusCode, 409);
        assert.match(err.message, /3 tag\(s\) have active dependencies/);
        assert.match(err.message, /1 activated/);
        assert.match(err.message, /1 claimed by user/);
        assert.match(err.message, /1 linked to active order/);
        return true;
      }
    );
    assert.equal(tagDeleteCalled, false);
    assert.equal(batchDeleteCalled, false);
  } finally {
    TagBatch.findOne = origFindOne;
    TagBatch.deleteOne = origBatchDeleteOne;
    Tag.find = origTagFind;
    Tag.deleteMany = origTagDeleteMany;
    tagRepository.getAssignedTagIdsFromActiveOrders = origGetAssigned;
  }
});

test("tagService.deleteBatch throws 404 when batch does not exist", async () => {
  const origFindOne = TagBatch.findOne;
  TagBatch.findOne = async () => null;

  try {
    await assert.rejects(
      () => tagService.deleteBatch("BATCH-MISSING"),
      (err) => {
        assert.equal(err.statusCode, 404);
        assert.match(err.message, /Batch not found/);
        return true;
      }
    );
  } finally {
    TagBatch.findOne = origFindOne;
  }
});
