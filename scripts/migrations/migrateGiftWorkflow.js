/**
 * Safe, Non-Destructive Gift Workflow Backfill & Post-Audit Unique Index Script.
 *
 * Defaults to DRY-RUN mode (no DB writes).
 * Pass --apply to execute safe backfill for unambiguous records only.
 * Pass --create-indexes ONLY after audit confirms 0 duplicate conflicts.
 *
 * STRICT SAFETY GUARANTEES:
 * - Never overwrites Tag.owner, Tag.personalMessage, Tag.giftOpenedAt,
 *   Tag.giftClaimedAt, ReceivedQuote, or QuoteAssignment.
 * - Never automatically assigns or reassigns a Tag when mapping is ambiguous.
 * - Skips ambiguous records and logs them for manual reconciliation.
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import Order from "../../src/modules/order/order.model.js";
import PendingQuote from "../../src/models/pendingQuote.model.js";
import Tag from "../../src/modules/tag/tag.model.js";
import giftWorkflowService, {
  computeMessageGroupHash,
} from "../../src/modules/gift/giftWorkflow.service.js";
import { runGiftMigrationAudit } from "./auditGiftMigration.js";

dotenv.config();

async function runMigration({ apply = false, createIndexes = false } = {}) {
  const audit = await runGiftMigrationAudit();
  console.log("Pre-migration audit summary:", JSON.stringify(audit.summary, null, 2));

  const ambiguousOrderIds = new Set(audit.ambiguousMappings.map((m) => m.orderId));
  const paidGiftOrders = await Order.find({
    paymentStatus: "paid",
    $or: [{ purchaseType: "gift" }, { "items.purchaseType": "gift" }],
  });

  const stats = {
    mode: apply ? "APPLY" : "DRY_RUN",
    ordersScanned: paidGiftOrders.length,
    ordersSkippedAmbiguous: 0,
    siblingPendingQuotesPlanned: 0,
    tagLinksPlanned: 0,
    ordersRecalculated: 0,
  };

  for (const order of paidGiftOrders) {
    const orderId = String(order._id);
    if (ambiguousOrderIds.has(orderId)) {
      stats.ordersSkippedAmbiguous += 1;
      continue;
    }

    let pqs = await PendingQuote.find({ order: order._id, type: "gift" }).sort({ tagIndex: 1, createdAt: 1 });
    const giftQty = (order.items || []).reduce((sum, item) => {
      const isGift = (item.purchaseType || order.purchaseType) === "gift";
      return sum + (isGift ? Number(item.quantity || 1) : 0);
    }, 0) || Number(order.quantity || 1);

    // 1. Expand legacy giftOption: "same" with 1 PendingQuote and qty > 1
    if (pqs.length === 1 && giftQty > 1 && (order.giftOption || "same") === "same") {
      const base = pqs[0];
      const hash = computeMessageGroupHash(order._id, base.text);
      stats.siblingPendingQuotesPlanned += giftQty - 1;

      if (apply) {
        if (base.tagIndex == null) base.tagIndex = 1;
        if (!base.messageGroupHash) base.messageGroupHash = hash;
        await base.save();

        const siblings = [];
        for (let i = 2; i <= giftQty; i++) {
          siblings.push({
            user: base.user,
            order: base.order,
            text: base.text,
            category: base.category,
            type: "gift",
            author: base.author,
            recipientName: base.recipientName,
            giftSenderName: base.giftSenderName || order.giftSenderName || null,
            tagIndex: i,
            messageGroupHash: hash,
            quote: base.quote || order.quote || null,
            status: base.status,
            adminNote: base.adminNote,
            approvedAt: base.approvedAt,
            rejectedAt: base.rejectedAt,
            assignmentStatus: "unassigned",
          });
        }
        await PendingQuote.create(siblings);
        pqs = await PendingQuote.find({ order: order._id, type: "gift" }).sort({ tagIndex: 1, createdAt: 1 });
      }
    }

    // 2. Backfill unambiguous 1:1 assignedTag <-> assignedGiftId links (never overwrite Tag fields)
    const assignedTagIds = (order.assignedTags || []).map((t) => String(t.tag || t));
    if (order.assignedTag && !assignedTagIds.includes(String(order.assignedTag))) {
      assignedTagIds.push(String(order.assignedTag));
    }

    if (pqs.length > 0 && assignedTagIds.length === pqs.length) {
      for (let idx = 0; idx < pqs.length; idx++) {
        const pq = pqs[idx];
        const tagId = assignedTagIds[idx];
        if (!pq.assignedTag) {
          stats.tagLinksPlanned += 1;
          if (apply) {
            const tagDoc = await Tag.findById(tagId);
            if (tagDoc && (!tagDoc.assignedGiftId || String(tagDoc.assignedGiftId) === String(pq._id))) {
              await PendingQuote.updateOne(
                { _id: pq._id, assignedTag: null },
                { $set: { assignedTag: tagDoc._id, assignmentStatus: "assigned" } }
              );
              await Tag.updateOne(
                { _id: tagDoc._id, assignedGiftId: null },
                { $set: { assignedGiftId: pq._id } }
              );
            }
          }
        }
      }
    }

    if (apply) {
      await giftWorkflowService.recalculateOrderGiftAndFulfillmentState(order._id);
      stats.ordersRecalculated += 1;
    }
  }

  console.log("Migration result:", JSON.stringify(stats, null, 2));

  if (createIndexes) {
    const postAudit = await runGiftMigrationAudit();
    if (!postAudit.summary.safeForUniqueIndexes) {
      throw new Error(
        `ABORTED unique index creation: ${postAudit.summary.duplicateTagReferences} duplicate tag reference(s) detected. Resolve manually first.`
      );
    }
    if (apply) {
      await PendingQuote.collection.createIndex(
        { assignedTag: 1 },
        { unique: true, partialFilterExpression: { assignedTag: { $type: "objectId" } } }
      );
      await Tag.collection.createIndex(
        { assignedGiftId: 1 },
        { unique: true, partialFilterExpression: { assignedGiftId: { $type: "objectId" } } }
      );
      console.log("Unique partial indexes created on PendingQuote.assignedTag and Tag.assignedGiftId.");
    } else {
      console.log("[DRY_RUN] Audit passed; unique partial indexes are safe to create with --apply --create-indexes.");
    }
  }
}

if (process.argv[1] && process.argv[1].endsWith("migrateGiftWorkflow.js")) {
  const apply = process.argv.includes("--apply");
  const createIndexes = process.argv.includes("--create-indexes");

  mongoose
    .connect(process.env.MONGO_URI)
    .then(async () => {
      await runMigration({ apply, createIndexes });
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}
