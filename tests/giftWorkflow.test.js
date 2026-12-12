import test from "node:test";
import assert from "node:assert/strict";
import giftWorkflowService, {
  computeMessageGroupHash,
  computeOrderGiftAndFulfillmentState,
} from "../src/modules/gift/giftWorkflow.service.js";

test("computeMessageGroupHash is deterministic and trims whitespace", () => {
  const h1 = computeMessageGroupHash("order123", "Happy Birthday!");
  const h2 = computeMessageGroupHash("order123", "  Happy Birthday!  ");
  const h3 = computeMessageGroupHash("order456", "Happy Birthday!");
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1.length, 16);
});

test("Single gift: approved alone NEVER makes order fulfillment-ready until assigned", () => {
  const order = {
    purchaseType: "gift",
    fulfillmentStatus: "pending",
    items: [{ purchaseType: "gift", quantity: 1, assignedTags: [] }],
  };
  const pendingGifts = [{ status: "pending", assignmentStatus: "unassigned", assignedTag: null }];
  const s1 = computeOrderGiftAndFulfillmentState(order, pendingGifts);
  assert.equal(s1.giftMessageStatus, "pending");
  assert.equal(s1.tagAssignmentStatus, "pending_assignment");
  assert.equal(s1.fulfillmentStatus, "pending");
  assert.equal(s1.readyForFulfillment, false);

  const approvedUnassigned = [{ status: "approved", assignmentStatus: "unassigned", assignedTag: null }];
  const s2 = computeOrderGiftAndFulfillmentState(order, approvedUnassigned);
  assert.equal(s2.giftMessageStatus, "approved");
  assert.equal(s2.tagAssignmentStatus, "pending_assignment");
  assert.equal(s2.fulfillmentStatus, "pending");
  assert.equal(s2.readyForFulfillment, false);

  const approvedAssigned = [{ status: "approved", assignmentStatus: "assigned", assignedTag: "tag1" }];
  const s3 = computeOrderGiftAndFulfillmentState(order, approvedAssigned);
  assert.equal(s3.giftMessageStatus, "approved");
  assert.equal(s3.tagAssignmentStatus, "complete");
  assert.equal(s3.fulfillmentStatus, "assigned");
  assert.equal(s3.readyForFulfillment, true);
});

test("Mixed order (1 Self + 2 Gifts): derives per-unit status accurately", () => {
  const order = {
    purchaseType: "gift",
    fulfillmentStatus: "pending",
    items: [
      { purchaseType: "self", quantity: 1, assignedTags: ["selfTag1"] },
      { purchaseType: "gift", quantity: 2, assignedTags: [] },
    ],
  };

  // After payment: self auto-assigned, 2 gifts pending
  const r1 = computeOrderGiftAndFulfillmentState(order, [
    { status: "pending", assignmentStatus: "unassigned", assignedTag: null },
    { status: "pending", assignmentStatus: "unassigned", assignedTag: null },
  ]);
  assert.equal(r1.giftMessageStatus, "pending");
  assert.equal(r1.tagAssignmentStatus, "partial");
  assert.equal(r1.fulfillmentStatus, "partially_assigned");
  assert.equal(r1.readyForFulfillment, false);

  // 1 gift approved & assigned, 1 still pending
  const r2 = computeOrderGiftAndFulfillmentState(order, [
    { status: "approved", assignmentStatus: "assigned", assignedTag: "giftTag1" },
    { status: "pending", assignmentStatus: "unassigned", assignedTag: null },
  ]);
  assert.equal(r2.giftMessageStatus, "partially_approved");
  assert.equal(r2.tagAssignmentStatus, "partial");
  assert.equal(r2.fulfillmentStatus, "partially_assigned");
  assert.equal(r2.readyForFulfillment, false);

  // Both gifts approved & assigned
  const r3 = computeOrderGiftAndFulfillmentState(order, [
    { status: "approved", assignmentStatus: "assigned", assignedTag: "giftTag1" },
    { status: "approved", assignmentStatus: "assigned", assignedTag: "giftTag2" },
  ]);
  assert.equal(r3.giftMessageStatus, "approved");
  assert.equal(r3.tagAssignmentStatus, "complete");
  assert.equal(r3.fulfillmentStatus, "assigned");
  assert.equal(r3.readyForFulfillment, true);
});

test("Unresolved rejected gift blocks fulfillment; explicit cancellation unblocks remaining units", () => {
  const order = {
    purchaseType: "gift",
    fulfillmentStatus: "partially_assigned",
    items: [{ purchaseType: "gift", quantity: 3, assignedTags: ["t1", "t2"] }],
  };

  // 2 approved+assigned, 1 rejected (unresolved)
  const blocked = computeOrderGiftAndFulfillmentState(order, [
    { status: "approved", assignmentStatus: "assigned", assignedTag: "t1" },
    { status: "approved", assignmentStatus: "assigned", assignedTag: "t2" },
    { status: "rejected", assignmentStatus: "unassigned", assignedTag: null },
  ]);
  assert.equal(blocked.giftMessageStatus, "partially_rejected");
  assert.equal(blocked.tagAssignmentStatus, "partial");
  assert.equal(blocked.fulfillmentStatus, "partially_assigned");
  assert.equal(blocked.readyForFulfillment, false);

  // Rejected gift explicitly cancelled -> remaining 2 active units are approved+assigned
  const resolved = computeOrderGiftAndFulfillmentState(order, [
    { status: "approved", assignmentStatus: "assigned", assignedTag: "t1" },
    { status: "approved", assignmentStatus: "assigned", assignedTag: "t2" },
    { status: "cancelled", assignmentStatus: "unassigned", assignedTag: null },
  ]);
  assert.equal(resolved.giftMessageStatus, "approved");
  assert.equal(resolved.tagAssignmentStatus, "complete");
  assert.equal(resolved.fulfillmentStatus, "assigned");
  assert.equal(resolved.readyForFulfillment, true);
});

test("Terminal fulfillment statuses (shipped, delivered, cancelled, returned) are never overwritten", () => {
  for (const terminal of ["shipped", "delivered", "cancelled", "returned"]) {
    const order = {
      purchaseType: "gift",
      fulfillmentStatus: terminal,
      items: [{ purchaseType: "gift", quantity: 1, assignedTags: [] }],
    };
    const res = computeOrderGiftAndFulfillmentState(order, [
      { status: "pending", assignmentStatus: "unassigned", assignedTag: null },
    ]);
    assert.equal(res.fulfillmentStatus, terminal);
  }
});

test("assignTagsBulk rejects duplicate giftIds and duplicate tags before any DB writes", async () => {
  await assert.rejects(
    () =>
      giftWorkflowService.assignTagsBulk({
        assignments: [
          { giftId: "g1", tagCode: "TAG-1" },
          { giftId: "g1", tagCode: "TAG-2" },
        ],
      }),
    /DUPLICATE_SELECTION/
  );

  await assert.rejects(
    () =>
      giftWorkflowService.assignTagsBulk({
        assignments: [
          { giftId: "g1", tagCode: "TAG-1" },
          { giftId: "g2", tagCode: "tag-1" },
        ],
      }),
    /DUPLICATE_SELECTION/
  );
});

test("bulkApproveGifts rejects empty arrays and batches > 50", async () => {
  await assert.rejects(
    () => giftWorkflowService.bulkApproveGifts({ giftIds: [] }),
    /non-empty/
  );
  await assert.rejects(
    () =>
      giftWorkflowService.bulkApproveGifts({
        giftIds: Array.from({ length: 51 }, (_, i) => `g${i}`),
      }),
    /Maximum 50/
  );
});
