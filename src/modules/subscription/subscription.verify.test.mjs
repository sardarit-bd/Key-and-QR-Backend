import test from "node:test";
import assert from "node:assert/strict";
import stripe from "../../config/stripe.js";
import authRepository from "../auth/auth.repository.js";
import subscriptionRepository from "./subscription.repository.js";
import subscriptionService from "./subscription.service.js";
import mongoose from "mongoose";
import User from "../../models/user.model.js";
import Tag from "../tag/tag.model.js";

test("verifyCheckoutSession rejects unauthorized request without userId", async () => {
  await assert.rejects(
    () => subscriptionService.verifyCheckoutSession(null, "cs_test_123"),
    (err) => err.statusCode === 401
  );
});

test("verifyCheckoutSession rejects invalid sessionId format", async () => {
  await assert.rejects(
    () => subscriptionService.verifyCheckoutSession("user-1", "invalid_id"),
    (err) => err.statusCode === 400
  );
});

test("verifyCheckoutSession rejects non-subscription mode session", async (t) => {
  t.mock.method(stripe.checkout.sessions, "retrieve", async () => ({
    id: "cs_test_pay",
    mode: "payment",
    payment_status: "paid",
  }));

  await assert.rejects(
    () => subscriptionService.verifyCheckoutSession("user-1", "cs_test_pay"),
    (err) => err.statusCode === 400
  );
});

test("verifyCheckoutSession rejects session belonging to another user", async (t) => {
  t.mock.method(stripe.checkout.sessions, "retrieve", async () => ({
    id: "cs_test_other",
    mode: "subscription",
    payment_status: "paid",
    customer: "cus_other",
    metadata: { userId: "user-other" },
  }));
  t.mock.method(authRepository, "findUserById", async () => ({
    _id: "user-1",
    stripeCustomerId: "cus_1",
  }));

  await assert.rejects(
    () => subscriptionService.verifyCheckoutSession("user-1", "cs_test_other"),
    (err) => err.statusCode === 403
  );
});

test("verifyCheckoutSession does NOT activate an unpaid checkout session", async (t) => {
  t.mock.method(stripe.checkout.sessions, "retrieve", async () => ({
    id: "cs_test_unpaid",
    mode: "subscription",
    payment_status: "unpaid",
    customer: "cus_1",
    metadata: { userId: "user-1" },
  }));
  t.mock.method(authRepository, "findUserById", async () => ({
    _id: "user-1",
    stripeCustomerId: "cus_1",
  }));

  const res = await subscriptionService.verifyCheckoutSession("user-1", "cs_test_unpaid");
  assert.equal(res.activated, false);
  assert.equal(res.status, "pending");
  assert.equal(res.paymentStatus, "unpaid");
});

test("verifyCheckoutSession activates paid subscription and is idempotent on repeat calls", async (t) => {
  const storedSubs = [];
  const paidSession = {
    id: "cs_test_paid_1",
    mode: "subscription",
    payment_status: "paid",
    customer: { id: "cus_1", email: "user1@example.com" },
    customer_details: { email: "user1@example.com" },
    metadata: { userId: "user-1", tagId: "", tagCode: "" },
    subscription: {
      id: "sub_test_1",
      customer: "cus_1",
      status: "active",
      current_period_start: Math.floor(Date.now() / 1000),
      current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400,
      items: { data: [{ price: { id: "price_test_1" } }] },
    },
  };

  t.mock.method(stripe.checkout.sessions, "retrieve", async () => paidSession);
  t.mock.method(authRepository, "findUserById", async () => ({
    _id: "user-1",
    stripeCustomerId: "cus_1",
    email: "user1@example.com",
  }));
  t.mock.method(User, "findById", async () => ({
    _id: "user-1",
    stripeCustomerId: "cus_1",
    email: "user1@example.com",
  }));
  t.mock.method(User, "findByIdAndUpdate", async () => ({ _id: "user-1", isPremium: true }));
  t.mock.method(Tag, "updateMany", async () => ({ modifiedCount: 0 }));
  if (mongoose.models.OutboxEvent) {
    t.mock.method(mongoose.models.OutboxEvent, "create", async () => [{ _id: "outbox-1" }]);
  }
  t.mock.method(subscriptionRepository, "findByStripeSubscriptionId", async (id) =>
    storedSubs.find((s) => s.stripeSubscriptionId === id) || null
  );
  t.mock.method(subscriptionRepository, "findByCheckoutSessionId", async (id) =>
    storedSubs.find((s) => s.stripeCheckoutSessionId === id) || null
  );
  t.mock.method(subscriptionRepository, "findActiveSubscriptionsByUser", async () =>
    storedSubs.filter((s) => s.status === "active")
  );
  t.mock.method(subscriptionRepository, "findUserSubscriptions", async () => [...storedSubs]);
  t.mock.method(subscriptionRepository, "createSubscription", async (doc) => {
    const created = { _id: "subdoc-1", ...doc };
    storedSubs.push(created);
    return created;
  });
  t.mock.method(subscriptionRepository, "upsertSubscriptionByUserAndTag", async (uid, tid, doc) => {
    const existingIdx = storedSubs.findIndex((s) => s.stripeSubscriptionId === doc.stripeSubscriptionId);
    if (existingIdx >= 0) {
      storedSubs[existingIdx] = { ...storedSubs[existingIdx], ...doc };
      return storedSubs[existingIdx];
    }
    const created = { _id: "subdoc-1", user: uid, tag: tid || null, ...doc };
    storedSubs.push(created);
    return created;
  });
  t.mock.method(subscriptionRepository, "updateById", async (id, patch) => {
    const idx = storedSubs.findIndex((s) => s._id === id);
    if (idx >= 0) {
      storedSubs[idx] = { ...storedSubs[idx], ...patch };
      return storedSubs[idx];
    }
    return null;
  });

  // First call (e.g. success page verify-session while webhook is delayed)
  const first = await subscriptionService.verifyCheckoutSession("user-1", "cs_test_paid_1");
  assert.equal(first.activated, true);
  assert.equal(first.status, "active");
  assert.equal(storedSubs.length, 1);

  // Second call (e.g. duplicate verify or simultaneous webhook) — must remain idempotent
  const second = await subscriptionService.verifyCheckoutSession("user-1", "cs_test_paid_1");
  assert.equal(second.activated, true);
  assert.equal(storedSubs.length, 1);
});
