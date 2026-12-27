import test from "node:test";
import assert from "node:assert/strict";
import {
  GIFT_PERSONALIZATION_FEE,
  hasQualifyingGiftPersonalization,
  calculateGiftFee,
  calculateOrderTotals,
  buildOrderStripeLineItems,
} from "./orderPricing.utils.js";

test("normal self order has $0 gift fee", () => {
  const fee = calculateGiftFee({
    isGiftOrder: false,
    giftMessage: null,
    giftMessages: [],
    items: [{ purchaseType: "self", giftMessage: null }],
  });
  assert.equal(fee, 0);
});

test("gift order without personalized message has $0 gift fee", () => {
  const fee = calculateGiftFee({
    isGiftOrder: true,
    giftMessage: "   ",
    giftMessages: [],
    items: [{ purchaseType: "gift", giftMessage: "" }],
  });
  assert.equal(fee, 0);
  assert.equal(
    hasQualifyingGiftPersonalization({ isGiftOrder: true, giftMessage: "" }),
    false
  );
});

test("gift order with personalized message adds exactly $5", () => {
  const fee = calculateGiftFee({
    isGiftOrder: true,
    giftMessage: "Happy Birthday!",
    giftMessages: [],
    items: [{ purchaseType: "gift", giftMessage: "Happy Birthday!" }],
  });
  assert.equal(fee, GIFT_PERSONALIZATION_FEE);
  assert.equal(fee, 5);
});

test("gift order with multi-unit giftMessages adds exactly $5 (not charged per unit)", () => {
  const fee = calculateGiftFee({
    isGiftOrder: true,
    giftMessage: null,
    giftMessages: [
      { tagIndex: 1, message: "For Alice" },
      { tagIndex: 2, message: "For Bob" },
    ],
  });
  assert.equal(fee, 5);
});

test("calculateOrderTotals includes giftFee in grandTotal", () => {
  const totals = calculateOrderTotals(29.99, 0, 0, 5);
  assert.equal(totals.subtotal, 29.99);
  assert.equal(totals.giftFee, 5);
  assert.equal(totals.grandTotal, 34.99);
});

test("buildOrderStripeLineItems includes Gift Personalization line item once and matches grandTotal", () => {
  const order = {
    items: [
      {
        product: { name: "Shell Charm", image: { url: "https://example.com/img.png" } },
        unitPrice: 25,
        quantity: 1,
      },
    ],
    giftFee: 5,
    shippingCost: 0,
    grandTotal: 30,
  };

  const lineItems = buildOrderStripeLineItems(order, "usd");
  assert.equal(lineItems.length, 2);
  assert.equal(lineItems[1].price_data.product_data.name, "Gift Personalization");
  assert.equal(lineItems[1].price_data.unit_amount, 500);
  assert.equal(lineItems[1].quantity, 1);

  const stripeTotalCents = lineItems.reduce(
    (sum, li) => sum + li.price_data.unit_amount * li.quantity,
    0
  );
  assert.equal(stripeTotalCents, Math.round(order.grandTotal * 100));

  // Repeated invocation does not double-charge
  const lineItemsAgain = buildOrderStripeLineItems(order, "usd");
  assert.equal(lineItemsAgain.length, 2);
});
