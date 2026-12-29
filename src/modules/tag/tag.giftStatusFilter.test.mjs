import test from "node:test";
import assert from "node:assert/strict";
import tagRepository from "./tag.repository.js";
import Tag from "./tag.model.js";
import Order from "../order/order.model.js";

// Mirrors the shared frontend status priority used in TagsTable.jsx & TagMobileCards.jsx
function resolveTagStatus(tag) {
  if (!tag.isActive) return "disabled";
  if (tag.owner || tag.isActivated) return "activated";
  if (tag.assignedOrderId || tag.assignedGiftId) return "assigned";
  return "unused";
}

function isTagAssignedOrProtected(tag) {
  return !!(tag.owner || tag.assignedOrderId || tag.assignedGiftId || tag.isActivated);
}

const withMockedTagFind = async (fn) => {
  const origFind = Tag.find;
  const origCount = Tag.countDocuments;
  const origOrderFind = Order.find;
  const origOrderAggregate = Order.aggregate;

  let capturedFilter = null;

  Order.find = () => ({
    select: () => ({
      lean: async () => [],
    }),
  });
  Order.aggregate = async () => [];

  Tag.find = (filter) => {
    capturedFilter = filter;
    return {
      populate: () => ({
        populate: () => ({
          sort: () => ({
            skip: () => ({
              limit: () => ({
                lean: async () => [],
              }),
            }),
          }),
        }),
      }),
    };
  };

  Tag.countDocuments = async () => 0;

  try {
    return await fn(() => capturedFilter);
  } finally {
    Tag.find = origFind;
    Tag.countDocuments = origCount;
    Order.find = origOrderFind;
    Order.aggregate = origOrderAggregate;
  }
};

test("1-5 & 9: Status priority & delete protection across gift-assigned, order-assigned, activated, disabled, and unused tags", () => {
  const giftAssignedUnclaimed = {
    isActive: true,
    isActivated: false,
    owner: null,
    assignedOrderId: null,
    assignedGiftId: "gift-123",
  };
  assert.equal(resolveTagStatus(giftAssignedUnclaimed), "assigned");
  assert.equal(isTagAssignedOrProtected(giftAssignedUnclaimed), true);

  const orderAssigned = {
    isActive: true,
    isActivated: false,
    owner: null,
    assignedOrderId: "order-123",
    assignedGiftId: null,
  };
  assert.equal(resolveTagStatus(orderAssigned), "assigned");
  assert.equal(isTagAssignedOrProtected(orderAssigned), true);

  const activated = {
    isActive: true,
    isActivated: true,
    owner: "user-1",
    assignedOrderId: "order-123",
    assignedGiftId: "gift-123",
  };
  assert.equal(resolveTagStatus(activated), "activated");

  const disabled = {
    isActive: false,
    isActivated: true,
    owner: "user-1",
    assignedOrderId: "order-123",
    assignedGiftId: "gift-123",
  };
  assert.equal(resolveTagStatus(disabled), "disabled");

  const unused = {
    isActive: true,
    isActivated: false,
    owner: null,
    assignedOrderId: null,
    assignedGiftId: null,
  };
  assert.equal(resolveTagStatus(unused), "unused");
  assert.equal(isTagAssignedOrProtected(unused), false);
});

test("6: Unused filter (status=unused & unused=true) excludes tags with assignedGiftId", async () => {
  await withMockedTagFind(async (getFilter) => {
    await tagRepository.getAllTags({ status: "unused" });
    const f1 = getFilter();
    assert.equal(f1.assignedOrderId, null);
    assert.equal(f1.assignedGiftId, null);
    assert.equal(f1.owner, null);
    assert.equal(f1.isActivated, false);
    assert.equal(f1.isActive, true);

    await tagRepository.getAllTags({ unused: "true" });
    const f2 = getFilter();
    assert.equal(f2.assignedOrderId, null);
    assert.equal(f2.assignedGiftId, null);
  });
});

test("7: Assigned filter includes tags with either assignedOrderId or assignedGiftId", async () => {
  await withMockedTagFind(async (getFilter) => {
    await tagRepository.getAllTags({ status: "assigned" });
    const filter = getFilter();
    assert.equal(filter.isActive, true);
    assert.ok(Array.isArray(filter.$and));
    assert.deepEqual(filter.$and[0], {
      $or: [
        { assignedOrderId: { $ne: null } },
        { assignedGiftId: { $ne: null } },
      ],
    });
  });
});

test("8: Search combined with Assigned filter preserves both tagCode regex and $and/$or without conflict", async () => {
  await withMockedTagFind(async (getFilter) => {
    await tagRepository.getAllTags({ status: "assigned", search: "TAG-GIFT" });
    const filter = getFilter();
    assert.equal(filter.isActive, true);
    assert.deepEqual(filter.tagCode, { $regex: "TAG-GIFT", $options: "i" });
    assert.ok(Array.isArray(filter.$and));
    assert.deepEqual(filter.$and[0], {
      $or: [
        { assignedOrderId: { $ne: null } },
        { assignedGiftId: { $ne: null } },
      ],
    });
  });
});
