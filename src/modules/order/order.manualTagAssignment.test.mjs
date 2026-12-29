import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import orderService from "./order.service.js";
import orderRepository from "./order.repository.js";
import Order from "./order.model.js";
import tagRepository from "../tag/tag.repository.js";
import Tag from "../tag/tag.model.js";
import User from "../../models/user.model.js";
import PendingQuote from "../../models/pendingQuote.model.js";
import OutboxEvent from "../outbox/outboxEvent.model.js";
import stripe from "../../config/stripe.js";
import PAYMENT_STATUS from "../../config/paymentStatus.js";

const mockSession = {
  withTransaction: async (fn) => fn(),
  endSession: async () => {},
};

const createOrderDoc = (overrides = {}) => ({
  _id: new mongoose.Types.ObjectId(),
  user: new mongoose.Types.ObjectId(),
  purchaseType: "self",
  quantity: 1,
  items: [
    {
      _id: new mongoose.Types.ObjectId(),
      product: new mongoose.Types.ObjectId(),
      quantity: 1,
      purchaseType: "self",
      assignedTags: [],
    },
  ],
  grandTotal: 25,
  paymentStatus: PAYMENT_STATUS.PENDING,
  fulfillmentStatus: "pending",
  tagAssignmentStatus: "pending_assignment",
  assignedTag: null,
  assignedTags: [],
  isStockDeducted: true, // skip inventory DB call in unit test
  shippingAddress: { fullName: "Digital Buyer", email: "buyer@example.com" },
  ...overrides,
});

const withPatched = async (patches, fn) => {
  const defaultPatches = [
    [OutboxEvent, "create", async (doc) => doc],
    [Order, "findOneAndUpdate", async () => null],
  ];
  const allPatches = [...defaultPatches, ...patches];
  const originals = [];
  for (const [obj, key, impl] of allPatches) {
    originals.push([obj, key, obj[key]]);
    obj[key] = impl;
  }
  try {
    return await fn();
  } finally {
    for (const [obj, key, orig] of originals.reverse()) {
      obj[key] = orig;
    }
  }
};

test("1 & 4 & 5: Free Digital User purchasing 1 physical Keychain succeeds without auto-assigning a Tag", async () => {
  const order = createOrderDoc();
  let autoAssignCalled = false;
  let capturedUpdate = null;

  await withPatched(
    [
      [mongoose, "startSession", async () => mockSession],
      [Order, "findById", () => ({ session: async () => order })],
      [
        stripe.paymentIntents,
        "retrieve",
        async () => ({ id: "pi_free_1", status: "succeeded", amount: 2500, currency: "usd" }),
      ],
      [
        tagRepository,
        "findAndAssignMultipleTags",
        async () => {
          autoAssignCalled = true;
          return [];
        },
      ],
      [
        orderRepository,
        "updateOrder",
        async (_id, data) => {
          capturedUpdate = data;
          return { ...order, ...data };
        },
      ],
      [orderRepository, "findById", async () => ({ ...order, ...capturedUpdate })],
    ],
    async () => {
      const updated = await orderService.confirmPaymentAndAssignTag(
        order._id,
        "pi_free_1",
        "buyer@example.com",
        { amountTotalCents: 2500, currency: "usd", source: "webhook" }
      );

      assert.equal(autoAssignCalled, false, "must NOT auto-assign physical tags");
      assert.equal(capturedUpdate.paymentStatus, PAYMENT_STATUS.SUCCEEDED);
      assert.equal(capturedUpdate.tagAssignmentStatus, "pending_assignment");
      assert.equal(capturedUpdate.fulfillmentStatus, "pending");
      assert.equal(capturedUpdate.assignedTag, undefined);
      assert.equal(capturedUpdate.assignedTags, undefined);
      assert.equal(updated.assignedTag, null);
      assert.deepEqual(updated.assignedTags, []);
    }
  );
});

test("2 & 6: Premium Digital User purchasing 1 physical Keychain preserves digital access and stays pending_assignment", async () => {
  const premiumUser = {
    _id: new mongoose.Types.ObjectId(),
    isPremium: true,
    subscriptionTier: "subscriber",
  };
  const order = createOrderDoc({ user: premiumUser._id });
  let capturedUpdate = null;

  await withPatched(
    [
      [mongoose, "startSession", async () => mockSession],
      [Order, "findById", () => ({ session: async () => order })],
      [
        stripe.paymentIntents,
        "retrieve",
        async () => ({ id: "pi_prem_1", status: "succeeded", amount: 2500, currency: "usd" }),
      ],
      [
        orderRepository,
        "updateOrder",
        async (_id, data) => {
          capturedUpdate = data;
          return { ...order, ...data };
        },
      ],
      [orderRepository, "findById", async () => ({ ...order, ...capturedUpdate })],
    ],
    async () => {
      await orderService.confirmPaymentAndAssignTag(
        order._id,
        "pi_prem_1",
        "premium@example.com",
        { amountTotalCents: 2500, currency: "usd", source: "webhook" }
      );

      assert.equal(capturedUpdate.paymentStatus, PAYMENT_STATUS.SUCCEEDED);
      assert.equal(capturedUpdate.tagAssignmentStatus, "pending_assignment");
      assert.equal(capturedUpdate.fulfillmentStatus, "pending");
      // Digital subscription status on user is untouched
      assert.equal(premiumUser.isPremium, true);
      assert.equal(premiumUser.subscriptionTier, "subscriber");
    }
  );
});

test("3: User purchasing multiple physical Keychains leaves all units pending manual packing assignment", async () => {
  const order = createOrderDoc({
    quantity: 3,
    items: [
      {
        _id: new mongoose.Types.ObjectId(),
        product: new mongoose.Types.ObjectId(),
        quantity: 2,
        purchaseType: "self",
        assignedTags: [],
      },
      {
        _id: new mongoose.Types.ObjectId(),
        product: new mongoose.Types.ObjectId(),
        quantity: 1,
        purchaseType: "self",
        assignedTags: [],
      },
    ],
    grandTotal: 75,
  });
  let autoAssignCalled = false;
  let capturedUpdate = null;

  await withPatched(
    [
      [mongoose, "startSession", async () => mockSession],
      [Order, "findById", () => ({ session: async () => order })],
      [
        stripe.paymentIntents,
        "retrieve",
        async () => ({ id: "pi_multi_3", status: "succeeded", amount: 7500, currency: "usd" }),
      ],
      [
        tagRepository,
        "findAndAssignMultipleTags",
        async () => {
          autoAssignCalled = true;
          return [];
        },
      ],
      [
        orderRepository,
        "updateOrder",
        async (_id, data) => {
          capturedUpdate = data;
          return { ...order, ...data };
        },
      ],
      [orderRepository, "findById", async () => ({ ...order, ...capturedUpdate })],
    ],
    async () => {
      await orderService.confirmPaymentAndAssignTag(
        order._id,
        "pi_multi_3",
        "buyer@example.com",
        { amountTotalCents: 7500, currency: "usd", source: "webhook" }
      );

      assert.equal(autoAssignCalled, false);
      assert.equal(capturedUpdate.tagAssignmentStatus, "pending_assignment");
      assert.equal(capturedUpdate.fulfillmentStatus, "pending");
    }
  );
});

test("7: Admin manual assignment (addTagToOrder) links tag to order & user and elevates Premium subscriber tag", async () => {
  const userId = new mongoose.Types.ObjectId();
  const tagId = new mongoose.Types.ObjectId();
  const order = createOrderDoc({
    user: userId,
    paymentStatus: PAYMENT_STATUS.SUCCEEDED,
  });

  let tagElevated = false;
  let assignedArgs = null;
  let updatedOrderPayload = null;

  await withPatched(
    [
      [orderRepository, "findById", async () => order],
      [
        tagRepository,
        "findById",
        async () => ({
          _id: tagId,
          isActive: true,
          assignedOrderId: null,
          owner: null,
        }),
      ],
      [Order, "findOne", async () => null],
      [
        tagRepository,
        "assignTagAtomically",
        async (tId, oId, owner) => {
          assignedArgs = { tId, oId, owner };
          return { _id: tagId, tagCode: "TAG-PACK-01", owner };
        },
      ],
      [
        User,
        "findById",
        () => ({
          lean: async () => ({
            _id: userId,
            isPremium: true,
            subscriptionTier: "subscriber",
          }),
        }),
      ],
      [
        Tag,
        "updateOne",
        async (_q, update) => {
          if (update?.$set?.subscriptionType === "subscriber") {
            tagElevated = true;
          }
          return { modifiedCount: 1 };
        },
      ],
      [Order, "updateOne", async () => ({ modifiedCount: 1 })],
      [
        orderRepository,
        "updateOrder",
        async (_id, payload) => {
          updatedOrderPayload = payload;
          return { ...order, ...payload };
        },
      ],
      [Tag, "find", () => ({ select: async () => [{ _id: tagId }] })],
    ],
    async () => {
      await orderService.addTagToOrder(order._id, tagId);

      assert.equal(String(assignedArgs.tId), String(tagId));
      assert.equal(String(assignedArgs.oId), String(order._id));
      assert.equal(String(assignedArgs.owner), String(userId));
      assert.equal(tagElevated, true);
      assert.equal(updatedOrderPayload.assignedTags.length, 1);
      assert.equal(updatedOrderPayload.assignedTags[0].assignedBy, "admin");
    }
  );
});

test("8: Duplicate tag assignment to another order is rejected", async () => {
  const otherOrderId = new mongoose.Types.ObjectId();
  const tagId = new mongoose.Types.ObjectId();
  const order = createOrderDoc({ paymentStatus: PAYMENT_STATUS.SUCCEEDED });

  await withPatched(
    [
      [orderRepository, "findById", async () => order],
      [
        tagRepository,
        "findById",
        async () => ({
          _id: tagId,
          isActive: true,
          assignedOrderId: otherOrderId,
          owner: null,
        }),
      ],
    ],
    async () => {
      await assert.rejects(
        () => orderService.addTagToOrder(order._id, tagId),
        /already assigned to another order/i
      );
    }
  );
});

test("9: Gift orders retain existing workflow (PendingQuote creation, no auto-assignment)", async () => {
  const order = createOrderDoc({
    purchaseType: "gift",
    giftMessage: "Happy Birthday!",
    items: [
      {
        _id: new mongoose.Types.ObjectId(),
        product: new mongoose.Types.ObjectId(),
        quantity: 1,
        purchaseType: "gift",
        giftMessage: "Happy Birthday!",
        assignedTags: [],
      },
    ],
  });
  let pendingQuoteCreated = false;
  let capturedUpdate = null;

  await withPatched(
    [
      [mongoose, "startSession", async () => mockSession],
      [Order, "findById", () => ({ session: async () => order })],
      [
        stripe.paymentIntents,
        "retrieve",
        async () => ({ id: "pi_gift_1", status: "succeeded", amount: 2500, currency: "usd" }),
      ],
      [
        orderRepository,
        "updateOrder",
        async (_id, data) => {
          capturedUpdate = data;
          return { ...order, ...data };
        },
      ],
      [PendingQuote, "findOne", () => ({ session: async () => null })],
      [
        User,
        "findById",
        () => ({ select: () => ({ session: async () => ({ name: "Sender" }) }) }),
      ],
      [
        PendingQuote,
        "create",
        async (docs) => {
          pendingQuoteCreated = docs.length === 1;
          return docs;
        },
      ],
      [orderRepository, "findById", async () => ({ ...order, ...capturedUpdate })],
    ],
    async () => {
      await orderService.confirmPaymentAndAssignTag(
        order._id,
        "pi_gift_1",
        "sender@example.com",
        { amountTotalCents: 2500, currency: "usd", source: "webhook" }
      );

      assert.equal(capturedUpdate.paymentStatus, PAYMENT_STATUS.SUCCEEDED);
      assert.equal(capturedUpdate.giftStatus, "pending_claim");
      assert.equal(capturedUpdate.tagAssignmentStatus, "pending_assignment");
      assert.equal(pendingQuoteCreated, true);
    }
  );
});

test("10 & 11: Repeated payment confirmation on already-paid / already-assigned order is idempotent and allocates zero tags", async () => {
  const existingTagId = new mongoose.Types.ObjectId();
  const alreadyPaidOrder = createOrderDoc({
    paymentStatus: PAYMENT_STATUS.SUCCEEDED,
    fulfillmentStatus: "assigned",
    tagAssignmentStatus: "complete",
    assignedTag: existingTagId,
    assignedTags: [{ tag: existingTagId, assignedAt: new Date(), assignedBy: "admin" }],
  });
  let autoAssignCalled = false;
  let updateOrderCalled = false;

  await withPatched(
    [
      [mongoose, "startSession", async () => mockSession],
      [Order, "findById", () => ({ session: async () => alreadyPaidOrder })],
      [
        tagRepository,
        "findAndAssignMultipleTags",
        async () => {
          autoAssignCalled = true;
          return [];
        },
      ],
      [
        orderRepository,
        "updateOrder",
        async () => {
          updateOrderCalled = true;
          return alreadyPaidOrder;
        },
      ],
    ],
    async () => {
      const result = await orderService.confirmPaymentAndAssignTag(
        alreadyPaidOrder._id,
        "pi_repeat_1",
        "buyer@example.com",
        { amountTotalCents: 2500, currency: "usd", source: "webhook" }
      );

      assert.equal(autoAssignCalled, false);
      assert.equal(updateOrderCalled, false);
      assert.equal(String(result.assignedTag), String(existingTagId));
    }
  );
});

test("12: Failed or cancelled payment does not confirm order or allocate physical tags", async () => {
  const order = createOrderDoc({ paymentStatus: PAYMENT_STATUS.PENDING });
  let autoAssignCalled = false;

  await withPatched(
    [
      [mongoose, "startSession", async () => mockSession],
      [Order, "findById", () => ({ session: async () => order })],
      [
        stripe.paymentIntents,
        "retrieve",
        async () => ({ id: "pi_failed_1", status: "canceled" }),
      ],
      [
        tagRepository,
        "findAndAssignMultipleTags",
        async () => {
          autoAssignCalled = true;
          return [];
        },
      ],
    ],
    async () => {
      await assert.rejects(
        () =>
          orderService.confirmPaymentAndAssignTag(
            order._id,
            "pi_failed_1",
            "buyer@example.com",
            { amountTotalCents: 2500, currency: "usd", source: "webhook" }
          ),
        /Payment not completed/i
      );
      assert.equal(autoAssignCalled, false);
    }
  );
});
