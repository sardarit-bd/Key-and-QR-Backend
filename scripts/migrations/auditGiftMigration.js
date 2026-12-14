/**
 * Read-Only Pre-Migration Audit for Gift Approval Workflow.
 *
 * Detects:
 * 1. Duplicate Gift-to-Tag references.
 * 2. Ambiguous legacy mappings (e.g. giftOption === "different" with mismatched tag/message counts).
 * 3. Already claimed Tags (owner !== null) — logged for verification, never mutated.
 * 4. Existing approved Gifts with multiple Tags (legacy giftOption === "same" with qty > 1).
 *
 * Usage:
 *   node scripts/migrations/auditGiftMigration.js [--out=migration_reconciliation_report.json]
 *
 * STRICTLY READ-ONLY: Never writes to MongoDB.
 */
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import mongoose from "mongoose";
import Order from "../../src/modules/order/order.model.js";
import PendingQuote from "../../src/models/pendingQuote.model.js";
import Tag from "../../src/modules/tag/tag.model.js";

dotenv.config();

export async function runGiftMigrationAudit() {
  const report = {
    generatedAt: new Date().toISOString(),
    summary: {
      paidGiftOrders: 0,
      duplicateTagReferences: 0,
      ambiguousMappings: 0,
      claimedGiftTags: 0,
      multiTagSinglePendingQuote: 0,
      safeForUniqueIndexes: true,
    },
    duplicateTagReferences: [],
    ambiguousMappings: [],
    claimedGiftTags: [],
    multiTagSinglePendingQuote: [],
  };

  const paidGiftOrders = await Order.find({
    paymentStatus: "paid",
    $or: [{ purchaseType: "gift" }, { "items.purchaseType": "gift" }],
  }).lean();

  report.summary.paidGiftOrders = paidGiftOrders.length;

  const tagToOrders = new Map();

  for (const order of paidGiftOrders) {
    const orderId = String(order._id);
    const pqs = await PendingQuote.find({ order: order._id, type: "gift" }).lean();
    const assignedTagIds = (order.assignedTags || []).map((t) => String(t.tag || t));
    if (order.assignedTag && !assignedTagIds.includes(String(order.assignedTag))) {
      assignedTagIds.push(String(order.assignedTag));
    }

    // 1. Check duplicate tag references across orders
    for (const tagId of assignedTagIds) {
      if (!tagToOrders.has(tagId)) tagToOrders.set(tagId, []);
      tagToOrders.get(tagId).push(orderId);
    }

    // 2. Check claimed tags
    if (assignedTagIds.length > 0) {
      const tags = await Tag.find({ _id: { $in: assignedTagIds } })
        .select("tagCode owner giftClaimedAt giftOpenedAt assignedGiftId")
        .lean();
      for (const tag of tags) {
        if (tag.owner) {
          report.claimedGiftTags.push({
            orderId,
            orderNumber: order.orderNumber || null,
            tagId: String(tag._id),
            tagCode: tag.tagCode,
            owner: String(tag.owner),
            giftClaimedAt: tag.giftClaimedAt,
          });
        }
      }
    }

    // 3. Check legacy "same" with 1 PendingQuote and multiple tags
    const giftQty = (order.items || []).reduce((sum, item) => {
      const isGift = (item.purchaseType || order.purchaseType) === "gift";
      return sum + (isGift ? Number(item.quantity || 1) : 0);
    }, 0) || Number(order.quantity || 1);

    if (pqs.length === 1 && giftQty > 1) {
      report.multiTagSinglePendingQuote.push({
        orderId,
        orderNumber: order.orderNumber || null,
        giftOption: order.giftOption || "same",
        giftQty,
        assignedTagCount: assignedTagIds.length,
        pendingQuoteId: String(pqs[0]._id),
        status: pqs[0].status,
      });
    }

    // 4. Detect ambiguous mappings
    if (
      order.giftOption === "different" &&
      assignedTagIds.length > 0 &&
      assignedTagIds.length !== pqs.length
    ) {
      report.ambiguousMappings.push({
        orderId,
        orderNumber: order.orderNumber || null,
        reason: "DIFFERENT_MESSAGE_TAG_COUNT_MISMATCH",
        pendingQuoteCount: pqs.length,
        assignedTagCount: assignedTagIds.length,
      });
    } else if (
      order.giftOption === "different" &&
      pqs.some((pq) => pq.tagIndex == null) &&
      assignedTagIds.length > 1
    ) {
      report.ambiguousMappings.push({
        orderId,
        orderNumber: order.orderNumber || null,
        reason: "MISSING_TAG_INDEX_ON_MULTI_MESSAGE_ORDER",
        pendingQuoteCount: pqs.length,
        assignedTagCount: assignedTagIds.length,
      });
    }
  }

  for (const [tagId, orderIds] of tagToOrders.entries()) {
    if (orderIds.length > 1) {
      report.duplicateTagReferences.push({ tagId, orderIds });
    }
  }

  // Also check existing PendingQuote.assignedTag duplicates
  const dupAssignedTags = await PendingQuote.aggregate([
    { $match: { assignedTag: { $type: "objectId" } } },
    { $group: { _id: "$assignedTag", count: { $sum: 1 }, ids: { $push: "$_id" } } },
    { $match: { count: { $gt: 1 } } },
  ]);
  for (const dup of dupAssignedTags) {
    report.duplicateTagReferences.push({
      tagId: String(dup._id),
      pendingQuoteIds: dup.ids.map(String),
    });
  }

  report.summary.duplicateTagReferences = report.duplicateTagReferences.length;
  report.summary.ambiguousMappings = report.ambiguousMappings.length;
  report.summary.claimedGiftTags = report.claimedGiftTags.length;
  report.summary.multiTagSinglePendingQuote = report.multiTagSinglePendingQuote.length;
  report.summary.safeForUniqueIndexes = report.duplicateTagReferences.length === 0;

  return report;
}

if (process.argv[1] && process.argv[1].endsWith("auditGiftMigration.js")) {
  const outArg = process.argv.find((a) => a.startsWith("--out="));
  const outPath = outArg
    ? outArg.slice("--out=".length)
    : path.resolve(process.cwd(), "migration_reconciliation_report.json");

  mongoose
    .connect(process.env.MONGO_URI)
    .then(async () => {
      const report = await runGiftMigrationAudit();
      fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
      console.log("Audit complete. Summary:", JSON.stringify(report.summary, null, 2));
      console.log(`Report written to: ${outPath}`);
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch((err) => {
      console.error("Audit failed:", err);
      process.exit(1);
    });
}
