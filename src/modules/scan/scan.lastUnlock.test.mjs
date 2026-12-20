import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import scanController from "./scan.controller.js";
import tagRepository from "../tag/tag.repository.js";
import scanRepository from "./scan.repository.js";

function invokeGetLastUnlock(tagCode) {
  return new Promise((resolve, reject) => {
    const req = { params: { tagCode } };
    let statusCode = null;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        resolve({ statusCode, body });
        return this;
      },
    };
    const next = (err) => {
      if (err) reject(err);
    };
    scanController.getLastUnlock(req, res, next);
  });
}

test("getLastUnlock returns null when latest scan was created before tag.resetAt", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  t.mock.method(tagRepository, "findByTagCode", async () => ({
    _id: tagId,
    tagCode: "TAG-RESET-1",
    resetAt: new Date("2026-12-20T10:00:00Z"),
  }));
  t.mock.method(scanRepository, "getLastScan", async () => ({
    quote: { text: "Old customer's quote" },
    category: "love",
    createdAt: new Date("2026-12-20T09:00:00Z"),
    scanDateKey: "2026-12-20",
  }));

  const { statusCode, body } = await invokeGetLastUnlock("TAG-RESET-1");
  assert.equal(statusCode, 200);
  assert.equal(body.success, true);
  assert.equal(body.data, null);
});

test("getLastUnlock returns scan normally when created after tag.resetAt", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  const scanTime = new Date("2026-12-20T11:00:00Z");
  t.mock.method(tagRepository, "findByTagCode", async () => ({
    _id: tagId,
    tagCode: "TAG-RESET-2",
    resetAt: new Date("2026-12-20T10:00:00Z"),
  }));
  t.mock.method(scanRepository, "getLastScan", async () => ({
    quote: { text: "New customer's quote" },
    category: "strength",
    createdAt: scanTime,
    scanDateKey: "2026-12-20",
  }));

  const { statusCode, body } = await invokeGetLastUnlock("TAG-RESET-2");
  assert.equal(statusCode, 200);
  assert.equal(body.data.quote, "New customer's quote");
  assert.equal(body.data.category, "strength");
  assert.equal(body.data.scannedAt, scanTime);
});

test("getLastUnlock preserves existing behavior for a never-reset tag (resetAt: null)", async (t) => {
  const tagId = new mongoose.Types.ObjectId();
  const scanTime = new Date("2026-12-19T15:00:00Z");
  t.mock.method(tagRepository, "findByTagCode", async () => ({
    _id: tagId,
    tagCode: "TAG-ORIG-3",
    resetAt: null,
  }));
  t.mock.method(scanRepository, "getLastScan", async () => ({
    quote: { text: "Original quote" },
    category: "faith",
    createdAt: scanTime,
    scanDateKey: "2026-12-19",
  }));

  const { statusCode, body } = await invokeGetLastUnlock("TAG-ORIG-3");
  assert.equal(statusCode, 200);
  assert.equal(body.data.quote, "Original quote");
  assert.equal(body.data.category, "faith");
  assert.equal(body.data.scannedAt, scanTime);
});
