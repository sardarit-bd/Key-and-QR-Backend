import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import authService from "./auth.service.js";
import authRepository from "./auth.repository.js";
import User from "../../models/user.model.js";
import env from "../../config/env.js";

const withPatched = async (patches, fn) => {
  const originals = [];
  for (const [obj, key, impl] of patches) {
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

test("updateProfile: changing email resets isEmailVerified to false and clears old OTP fields", async () => {
  const userId = new mongoose.Types.ObjectId();
  let capturedUpdate = null;

  await withPatched(
    [
      [
        authRepository,
        "findUserById",
        async () => ({
          _id: userId,
          name: "Admin User",
          email: "old-admin@example.com",
          role: "admin",
          provider: "local",
          isEmailVerified: true,
        }),
      ],
      [authRepository, "findUserByEmail", async () => null],
      [
        authRepository,
        "updateUser",
        async (_id, fields) => {
          capturedUpdate = fields;
          return {
            _id: userId,
            name: "Admin User",
            email: fields.email,
            role: "admin",
            provider: "local",
            isEmailVerified: fields.isEmailVerified,
          };
        },
      ],
    ],
    async () => {
      const updated = await authService.updateProfile(
        userId,
        { email: "new-admin@example.com" },
        { role: "admin" }
      );

      assert.equal(capturedUpdate.email, "new-admin@example.com");
      assert.equal(capturedUpdate.isEmailVerified, false);
      assert.equal(capturedUpdate.emailVerificationOtpHash, null);
      assert.equal(capturedUpdate.emailVerificationOtpExpires, null);
      assert.equal(capturedUpdate.emailVerificationOtpAttempts, 0);
      assert.equal(capturedUpdate.emailVerificationLastSentAt, null);
      assert.equal(updated.isEmailVerified, false);
    }
  );
});

test("updateProfile: saving the same email does NOT reset isEmailVerified", async () => {
  const userId = new mongoose.Types.ObjectId();
  let capturedUpdate = null;

  await withPatched(
    [
      [
        authRepository,
        "findUserById",
        async () => ({
          _id: userId,
          name: "Admin User",
          email: "same-admin@example.com",
          role: "admin",
          provider: "local",
          isEmailVerified: true,
        }),
      ],
      [
        authRepository,
        "updateUser",
        async (_id, fields) => {
          capturedUpdate = fields;
          return {
            _id: userId,
            name: fields.name || "Admin User",
            email: "same-admin@example.com",
            role: "admin",
            provider: "local",
            isEmailVerified: true,
          };
        },
      ],
    ],
    async () => {
      const updated = await authService.updateProfile(
        userId,
        { email: "same-admin@example.com", name: "Admin Updated" },
        { role: "admin" }
      );

      assert.equal("isEmailVerified" in capturedUpdate, false);
      assert.equal("emailVerificationOtpHash" in capturedUpdate, false);
      assert.equal(updated.isEmailVerified, true);
    }
  );
});

test("sendEmailVerificationOtp & resendEmailVerificationOtp: simulated delivery returns sent=false, simulated=true and does NOT set cooldown timestamp", async () => {
  const userId = new mongoose.Types.ObjectId();
  const updateCalls = [];

  await withPatched(
    [
      [env, "emailHost", ""],
      [env, "emailUser", ""],
      [env, "emailPass", ""],
      [env, "nodeEnv", "development"],
      [
        User,
        "findOne",
        () => ({
          select: async () => ({
            _id: userId,
            name: "Test User",
            email: "test@example.com",
            isEmailVerified: false,
            emailVerificationLastSentAt: null,
          }),
        }),
      ],
      [
        User,
        "findByIdAndUpdate",
        async (_id, update) => {
          updateCalls.push(update);
          return {};
        },
      ],
    ],
    async () => {
      const res = await authService.resendEmailVerificationOtp({ userId });

      assert.equal(res.sent, false, "simulated delivery must never report sent: true");
      assert.equal(res.simulated, true);
      assert.equal(res.alreadyVerified, false);
      // Only 1 update call (saving OTP hash/expiry), NO emailVerificationLastSentAt set!
      assert.equal(updateCalls.length, 1);
      assert.equal("emailVerificationLastSentAt" in updateCalls[0], false);
    }
  );
});
