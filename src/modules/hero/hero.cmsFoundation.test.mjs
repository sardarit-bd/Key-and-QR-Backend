import test from "node:test";
import assert from "node:assert/strict";
import Hero, { DEFAULT_HOW_IT_WORKS_STEPS } from "./hero.model.js";
import heroRepository from "./hero.repository.js";
import {
  updateHeroValidation,
  updateShopHeroValidation,
  updateHowItWorksValidation,
} from "./hero.validation.js";
import { generateHeroUploadSignature } from "./heroUpload.controller.js";
import cloudinary from "../../config/cloudinary.js";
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

test("Validation: Hero accepts new mediaType, desktop/mobile media, overlay, layout, and visibility", () => {
  const { error, value } = updateHeroValidation.validate({
    title: "Carry inspiration",
    mediaType: "video",
    desktopMedia: { url: "https://res.cloudinary.com/demo/video/upload/hero.mp4", posterUrl: "/hero/poster.jpg" },
    mobileMedia: { url: "https://res.cloudinary.com/demo/video/upload/hero-mobile.mp4" },
    overlay: { enabled: true, opacity: 0.7, color: "#FAF9F7" },
    layout: { textAlign: "center", verticalAlign: "bottom" },
    visibility: { showEyebrow: false, showSecondaryCta: true, showFeatures: true },
  });
  assert.equal(error, undefined);
  assert.equal(value.mediaType, "video");
  assert.equal(value.overlay.opacity, 0.7);
});

test("Validation: Rejects invalid Hero mediaType, overlay opacity > 1, and malformed URL", () => {
  assert.ok(updateHeroValidation.validate({ mediaType: "audio" }).error);
  assert.ok(updateHeroValidation.validate({ overlay: { opacity: 1.5 } }).error);
  assert.ok(updateHeroValidation.validate({ desktopMedia: { url: "javascript:alert(1)" } }).error);
});

test("Validation: How It Works accepts steps mode & video mode and rejects invalid mode", () => {
  const stepsRes = updateHowItWorksValidation.validate({
    enabled: true,
    mode: "steps",
    heading: "How It Works",
    steps: [{ title: "Scan", description: "Scan tag", icon: "ScanLine", order: 1, enabled: true }],
  });
  assert.equal(stepsRes.error, undefined);

  const videoRes = updateHowItWorksValidation.validate({
    enabled: true,
    mode: "video",
    video: { url: "https://res.cloudinary.com/demo/video/upload/demo.mp4", posterUrl: "/poster.jpg" },
  });
  assert.equal(videoRes.error, undefined);

  const badRes = updateHowItWorksValidation.validate({ mode: "carousel" });
  assert.ok(badRes.error);
});

test("Validation: Shop Banner accepts partial updates and rejects invalid alignment", () => {
  const ok = updateShopHeroValidation.validate({
    headline: "Spring Collection",
    cta: { enabled: true, label: "Explore", href: "/shop" },
    overlay: { enabled: true, opacity: 0.5 },
    contentAlign: "center",
  });
  assert.equal(ok.error, undefined);

  const bad = updateShopHeroValidation.validate({ contentAlign: "diagonal" });
  assert.ok(bad.error);
});

test("Repository: Legacy Hero doc returns default How It Works 4 steps and Shop Banner defaults", async () => {
  const legacyHeroDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    title: "Legacy Title",
    heroImage: { url: "/hero/hero-bg.png", publicId: "", alt: "" },
    shopHero: { imageUrl: "https://cdn.example.com/shop.png", publicId: "shop_1" },
  };

  await withPatched(
    [[Hero, "findOne", () => ({ select: () => ({ populate: async () => legacyHeroDoc }), populate: async () => legacyHeroDoc })]],
    async () => {
      const hiw = await heroRepository.getHowItWorks();
      assert.equal(hiw.mode, "steps");
      assert.equal(hiw.steps.length, DEFAULT_HOW_IT_WORKS_STEPS.length);
      assert.equal(hiw.steps[0].title, "Scan");

      const shop = await heroRepository.getShopHero();
      assert.equal(shop.imageUrl, "https://cdn.example.com/shop.png");
      assert.equal(shop.mediaType, "image");
    }
  );
});

test("Repository: Updating How It Works preserves Hero & Shop Banner and partial Shop update preserves imageUrl", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    title: "Original Hero",
    shopHero: { imageUrl: "https://cdn.example.com/shop.png", publicId: "shop_1", headline: "" },
    howItWorks: { mode: "steps", heading: "How It Works", steps: DEFAULT_HOW_IT_WORKS_STEPS, video: {} },
  };
  let lastUpdateDoc = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ select: () => ({ populate: async () => existingDoc }), populate: async () => existingDoc })],
      [
        Hero,
        "findByIdAndUpdate",
        (_id, doc) => {
          lastUpdateDoc = doc;
          return { populate: async () => ({ ...existingDoc, ...doc }) };
        },
      ],
    ],
    async () => {
      await heroRepository.updateHowItWorks({ mode: "video", video: { url: "https://cdn.example.com/v.mp4" } }, "admin-1");
      assert.equal("title" in lastUpdateDoc, false);
      assert.equal("shopHero" in lastUpdateDoc, false);
      assert.equal(lastUpdateDoc.howItWorks.mode, "video");
      assert.equal(lastUpdateDoc.howItWorks.video.url, "https://cdn.example.com/v.mp4");

      await heroRepository.updateShopHero({ headline: "New Headline" }, "admin-1");
      assert.equal(lastUpdateDoc.shopHero.imageUrl, "https://cdn.example.com/shop.png");
      assert.equal(lastUpdateDoc.shopHero.headline, "New Headline");
    }
  );
});

test("Upload Signature: Rejects arbitrary client-supplied folder with 400", async () => {
  await withPatched(
    [
      [env, "cloudinaryCloudName", "test-cloud"],
      [env, "cloudinaryApiKey", "test-key"],
      [env, "cloudinaryApiSecret", "super-secret-value"],
    ],
    async () => {
      const req = { body: { folder: "../../evil-folder" } };
      const res = { status: () => res, json: () => res };
      let caughtErr = null;
      await new Promise((resolve) => {
        generateHeroUploadSignature(req, res, (err) => {
          caughtErr = err;
          resolve();
        });
      });
      assert.ok(caughtErr);
      assert.equal(caughtErr.statusCode, 400);
    }
  );
});

test("Upload Signature: Signs overwrite=false, unique_filename=true, allowed_formats, ignores client overrides, reports missing preset honestly, and never exposes apiSecret", async () => {
  let signedParams = null;
  let sentPayload = null;

  await withPatched(
    [
      [env, "cloudinaryCloudName", "test-cloud"],
      [env, "cloudinaryApiKey", "test-key"],
      [env, "cloudinaryApiSecret", "super-secret-value"],
      [env, "cloudinaryVideoUploadPreset", ""],
      [
        cloudinary.utils,
        "api_sign_request",
        (params) => {
          signedParams = params;
          return "mocked_signature_123";
        },
      ],
    ],
    async () => {
      const req = {
        body: {
          folder: "hero/how-it-works",
          allowed_formats: "exe,sh",
          overwrite: true,
          unique_filename: false,
          resourceType: "raw",
        },
      };
      const res = {
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(body) {
          sentPayload = body;
          return this;
        },
      };

      await new Promise((resolve, reject) => {
        generateHeroUploadSignature(req, res, (err) => (err ? reject(err) : resolve()));
        setImmediate(resolve);
      });

      assert.equal(sentPayload.success, true);
      assert.equal(sentPayload.data.signature, "mocked_signature_123");
      assert.equal(sentPayload.data.folder, "hero/how-it-works");
      assert.equal(sentPayload.data.resourceType, "video");
      assert.deepEqual(sentPayload.data.allowedFormats, ["mp4", "webm"]);
      assert.equal(sentPayload.data.overwrite, false);
      assert.equal(sentPayload.data.uniqueFilename, true);
      assert.equal(sentPayload.data.uploadPreset, null);
      assert.equal(sentPayload.data.serverSizeEnforcement, false);
      assert.equal("apiSecret" in sentPayload.data, false);
      assert.equal(JSON.stringify(sentPayload).includes("super-secret-value"), false);

      assert.equal(signedParams.folder, "hero/how-it-works");
      assert.equal(signedParams.allowed_formats, "mp4,webm");
      assert.equal(signedParams.overwrite, "false");
      assert.equal(signedParams.unique_filename, "true");
      assert.equal("upload_preset" in signedParams, false);
    }
  );
});

test("Upload Signature: Includes configured CLOUDINARY_VIDEO_UPLOAD_PRESET in signed params and reports serverSizeEnforcement=true", async () => {
  let signedParams = null;
  let sentPayload = null;

  await withPatched(
    [
      [env, "cloudinaryCloudName", "test-cloud"],
      [env, "cloudinaryApiKey", "test-key"],
      [env, "cloudinaryApiSecret", "super-secret-value"],
      [env, "cloudinaryVideoUploadPreset", "myinspiretag_hero_videos_signed"],
      [
        cloudinary.utils,
        "api_sign_request",
        (params) => {
          signedParams = params;
          return "mocked_preset_sig";
        },
      ],
    ],
    async () => {
      const req = { body: {} };
      const res = {
        status() {
          return this;
        },
        json(body) {
          sentPayload = body;
          return this;
        },
      };

      await new Promise((resolve, reject) => {
        generateHeroUploadSignature(req, res, (err) => (err ? reject(err) : resolve()));
        setImmediate(resolve);
      });

      assert.equal(signedParams.upload_preset, "myinspiretag_hero_videos_signed");
      assert.equal(sentPayload.data.uploadPreset, "myinspiretag_hero_videos_signed");
      assert.equal(sentPayload.data.serverSizeEnforcement, true);
    }
  );
});

test("Upload Signature: Returns 503 error when Cloudinary credentials are missing", async () => {
  await withPatched(
    [
      [env, "cloudinaryCloudName", ""],
      [env, "cloudinaryApiKey", ""],
      [env, "cloudinaryApiSecret", ""],
    ],
    async () => {
      const req = { body: {} };
      const res = { status: () => res, json: () => res };
      let caughtErr = null;
      await new Promise((resolve) => {
        generateHeroUploadSignature(req, res, (err) => {
          caughtErr = err;
          resolve();
        });
      });
      assert.ok(caughtErr);
      assert.equal(caughtErr.statusCode, 503);
    }
  );
});


// ============================================================================
// Phase C1 Visual CMS Schema & Validation Tests
// ============================================================================

test("Phase C1 Validation: Accepts valid typography, colors, buttons, spacing, animation, and media focal-point", () => {
  const { error } = updateHeroValidation.validate({
    typography: {
      fontFamily: "playfair",
      headline: { sizeDesktop: "2xl", sizeMobile: "lg", weight: "bold", lineHeight: "tight", letterSpacing: "normal", transform: "capitalize" },
      description: { sizeDesktop: "lg", sizeMobile: "sm", lineHeight: "relaxed" },
      eyebrow: { size: "sm", letterSpacing: "wide", transform: "uppercase" },
    },
    colors: {
      sectionBg: "#FAF9F7",
      eyebrow: "#C8A06B",
      headline: "#111827",
      description: "#4B5563",
      featureTitle: "#111827",
      featureIcon: "#000000FF",
    },
    buttons: {
      primary: { bg: "#111827", text: "#FFFFFF", border: "#111827", hoverBg: "#1F2937", hoverText: "#FFFFFF" },
      secondary: { bg: "#FFFFFF00", text: "#1F2937", border: "#D1D5DB" },
      size: "lg",
      radius: "full",
      gap: 20,
    },
    spacing: {
      minHeightDesktop: 85,
      minHeightMobile: 75,
      contentMaxWidth: 800,
      paddingYDesktop: 100,
      paddingYMobile: 64,
      contentGap: 24,
    },
    animation: {
      enabled: true,
      preset: "fade",
      durationMs: 500,
      staggerMs: 100,
    },
    desktopMedia: {
      objectFit: "cover",
      objectPosition: "75% center",
    },
  });
  assert.equal(error, undefined);
});

test("Phase C1 Validation: Rejects invalid font, non-hex color, out-of-bounds animation/spacing, and arbitrary objectPosition", () => {
  assert.ok(updateHeroValidation.validate({ typography: { fontFamily: "comic-sans" } }).error);
  assert.ok(updateHeroValidation.validate({ colors: { headline: "rgb(0,0,0)" } }).error);
  assert.ok(updateHeroValidation.validate({ buttons: { size: "xl" } }).error);
  assert.ok(updateHeroValidation.validate({ spacing: { minHeightDesktop: 150 } }).error);
  assert.ok(updateHeroValidation.validate({ animation: { preset: "spin" } }).error);
  assert.ok(updateHeroValidation.validate({ animation: { durationMs: 5000 } }).error);
  assert.ok(updateHeroValidation.validate({ desktopMedia: { objectFit: "fill" } }).error);
  assert.ok(updateHeroValidation.validate({ desktopMedia: { objectPosition: "123px 456px" } }).error);
});

test("Phase C1 Repository: Partial update preserves nested typography & buttons fields", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    typography: {
      fontFamily: "playfair",
      headline: { sizeDesktop: "2xl", weight: "bold" },
    },
    buttons: {
      size: "lg",
      primary: { bg: "#111827", text: "#FFFFFF" },
    },
  };
  let capturedDoc = null;

  await withPatched(
    [
      [Hero, "findOne", async () => existingDoc],
      [
        Hero,
        "findByIdAndUpdate",
        (_id, doc) => {
          capturedDoc = doc;
          return { populate: async () => ({ ...existingDoc, ...doc }) };
        },
      ],
    ],
    async () => {
      await heroRepository.updateHero(
        {
          typography: { headline: { weight: "semibold" } },
          buttons: { primary: { bg: "#000000" } },
        },
        "admin-1"
      );

      assert.equal(capturedDoc.typography.fontFamily, "playfair");
      assert.equal(capturedDoc.typography.headline.sizeDesktop, "2xl");
      assert.equal(capturedDoc.typography.headline.weight, "semibold");
      assert.equal(capturedDoc.buttons.size, "lg");
      assert.equal(capturedDoc.buttons.primary.bg, "#000000");
      assert.equal(capturedDoc.buttons.primary.text, "#FFFFFF");
    }
  );
});


// ============================================================================
// Phase C3 Draft, Publish, Reset & Optimistic Concurrency Tests
// ============================================================================

test("Phase C3: Saving draft does NOT overwrite published top-level fields and rejects stale version with 409", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    title: "Live Published Title",
    draft: null,
    hasUnpublishedChanges: false,
    version: 3,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ select: () => ({ populate: async () => existingDoc }), populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_q, update) => {
          capturedUpdate = update;
          return { populate: async () => ({ ...existingDoc, ...update.$set, version: 4 }) };
        },
      ],
    ],
    async () => {
      // Stale version rejected with 409
      await assert.rejects(
        () => heroRepository.saveHeroDraft({ title: "Draft Title" }, "admin-1", 2),
        (err) => err.statusCode === 409
      );

      // Valid version saves draft without touching published title
      const res = await heroRepository.saveHeroDraft({ title: "Draft Title" }, "admin-1", 3);
      assert.equal("title" in capturedUpdate.$set, false);
      assert.equal(capturedUpdate.$set.draft.title, "Draft Title");
      assert.equal(capturedUpdate.$set.hasUnpublishedChanges, true);
      assert.equal(res.published.title, "Live Published Title");
      assert.equal(res.draft.title, "Draft Title");
    }
  );
});

test("Phase C3: Publishing promotes draft to published, clears draft, and sets publishedAt", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    title: "Old Live Title",
    draft: { title: "New Draft Title" },
    hasUnpublishedChanges: true,
    version: 4,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ select: () => ({ populate: async () => existingDoc }), populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_q, update) => {
          capturedUpdate = update;
          return { populate: async () => ({ ...existingDoc, ...update.$set, version: 5 }) };
        },
      ],
    ],
    async () => {
      const res = await heroRepository.publishHeroDraft("admin-1");
      assert.equal(capturedUpdate.$set.title, "New Draft Title");
      assert.equal(capturedUpdate.$set.draft, null);
      assert.equal(capturedUpdate.$set.hasUnpublishedChanges, false);
      assert.ok(capturedUpdate.$set.publishedAt instanceof Date);
      assert.equal(res.published.title, "New Draft Title");
      assert.equal(res.hasUnpublishedChanges, false);
    }
  );
});

test("Phase C3: Reset Draft restores published without modifying live; Reset Defaults writes defaults to draft only", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    title: "Live Published Title",
    draft: { title: "Modified Draft" },
    hasUnpublishedChanges: true,
    version: 5,
  };
  let lastUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ select: () => ({ populate: async () => existingDoc }), populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_q, update) => {
          lastUpdate = update;
          return { populate: async () => ({ ...existingDoc, ...update.$set, version: 6 }) };
        },
      ],
    ],
    async () => {
      const resetRes = await heroRepository.resetHeroDraftToPublished("admin-1");
      assert.equal(lastUpdate.$set.draft, null);
      assert.equal(lastUpdate.$set.hasUnpublishedChanges, false);
      assert.equal(resetRes.draft.title, "Live Published Title");

      const defaultsRes = await heroRepository.resetHeroDraftToSystemDefaults("admin-1");
      assert.equal("title" in lastUpdate.$set, false);
      assert.equal(lastUpdate.$set.hasUnpublishedChanges, true);
      assert.equal(defaultsRes.published.title, "Live Published Title");
      assert.equal(defaultsRes.draft.title, "Carry inspiration. Share what matters.");
    }
  );
});


// ============================================================================
// Phase C3.2: Button Borders & Hero Content Position Tests
// ============================================================================

test("Phase C3.2 Validation: Accepts independent primary/secondary button borderWidth & borderStyle and rejects invalid values", () => {
  const { error } = updateHeroValidation.validate({
    buttons: {
      primary: { bg: "#111827", text: "#FFFFFF", border: "#C8A06B", borderWidth: 2, borderStyle: "dashed" },
      secondary: { bg: "#FFFFFF00", text: "#111827", border: "#111827", borderWidth: 0, borderStyle: "none" },
    },
  });
  assert.equal(error, undefined);

  assert.ok(updateHeroValidation.validate({ buttons: { primary: { borderWidth: 10 } } }).error);
  assert.ok(updateHeroValidation.validate({ buttons: { primary: { borderWidth: -1 } } }).error);
  assert.ok(updateHeroValidation.validate({ buttons: { secondary: { borderStyle: "double" } } }).error);
});

test("Phase C3.2 Validation: Accepts desktop/mobile Hero content position & custom X/Y offsets and rejects out-of-bounds values", () => {
  const { error } = updateHeroValidation.validate({
    layout: {
      textAlign: "center",
      verticalAlign: "center",
      position: {
        desktop: { horizontal: "custom", vertical: "custom", offsetX: 12, offsetY: -8, edgePaddingX: 48 },
        mobile: { horizontal: "center", vertical: "bottom", offsetX: 0, offsetY: 0, edgePaddingX: 16 },
      },
    },
    spacing: { contentWidth: 80 },
  });
  assert.equal(error, undefined);

  assert.ok(
    updateHeroValidation.validate({ layout: { position: { desktop: { horizontal: "floating" } } } }).error
  );
  assert.ok(
    updateHeroValidation.validate({ layout: { position: { desktop: { offsetX: 80 } } } }).error
  );
  assert.ok(
    updateHeroValidation.validate({ layout: { position: { mobile: { offsetY: -50 } } } }).error
  );
  assert.ok(
    updateHeroValidation.validate({ spacing: { contentWidth: 20 } }).error
  );
});

test("Phase C3.2 Repository: Partial draft save preserves desktop position when updating mobile position, and publishes cleanly", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    layout: {
      textAlign: "left",
      verticalAlign: "center",
      position: {
        desktop: { horizontal: "right", vertical: "top", offsetX: 0, offsetY: 0, edgePaddingX: 32 },
        mobile: { horizontal: "left", vertical: "center", offsetX: 0, offsetY: 0, edgePaddingX: 0 },
      },
    },
    buttons: {
      primary: { bg: "#111827", text: "#FFFFFF", border: "#111827", borderWidth: 2, borderStyle: "solid" },
      secondary: { bg: "#FFFFFF00", text: "#1F2937", border: "#D1D5DB", borderWidth: 1, borderStyle: "dashed" },
    },
    draft: null,
    hasUnpublishedChanges: false,
    version: 1,
  };
  let capturedDraftUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedDraftUpdate = update;
          return { populate: async () => ({ ...existingDoc, ...update.$set, version: 2 }) };
        },
      ],
    ],
    async () => {
      const res = await heroRepository.saveHeroDraft(
        {
          layout: {
            position: {
              mobile: { horizontal: "custom", offsetX: -10 },
            },
          },
          buttons: {
            secondary: { borderStyle: "dotted", borderWidth: 3 },
          },
        },
        "admin-1",
        1
      );

      assert.equal(res.hasUnpublishedChanges, true);
      assert.equal(capturedDraftUpdate.$set.draft.layout.position.desktop.horizontal, "right");
      assert.equal(capturedDraftUpdate.$set.draft.layout.position.desktop.edgePaddingX, 32);
      assert.equal(capturedDraftUpdate.$set.draft.layout.position.mobile.horizontal, "custom");
      assert.equal(capturedDraftUpdate.$set.draft.layout.position.mobile.offsetX, -10);
      assert.equal(capturedDraftUpdate.$set.draft.buttons.primary.borderWidth, 2);
      assert.equal(capturedDraftUpdate.$set.draft.buttons.secondary.borderStyle, "dotted");
      assert.equal(capturedDraftUpdate.$set.draft.buttons.secondary.borderWidth, 3);
    }
  );
});


// ============================================================================
// Phase C3.4: Responsive Top & Bottom Spacing Controls Tests
// ============================================================================

test("Phase C3.4 Validation: Accepts independent desktop/tablet/mobile top & bottom spacing (0–300px) and rejects out-of-bounds", () => {
  const { error } = updateHeroValidation.validate({
    spacing: {
      paddingTopDesktop: 120,
      paddingBottomDesktop: 48,
      paddingTopTablet: 96,
      paddingBottomTablet: 64,
      paddingTopMobile: 32,
      paddingBottomMobile: 24,
    },
  });
  assert.equal(error, undefined);

  assert.ok(updateHeroValidation.validate({ spacing: { paddingTopDesktop: 350 } }).error);
  assert.ok(updateHeroValidation.validate({ spacing: { paddingBottomTablet: -5 } }).error);
  assert.ok(updateHeroValidation.validate({ spacing: { paddingTopMobile: 400 } }).error);
});

test("Phase C3.4 Repository: Partial spacing draft update preserves untouched viewports", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    spacing: {
      paddingTopDesktop: 120,
      paddingBottomDesktop: 80,
      paddingTopTablet: 80,
      paddingBottomTablet: 80,
      paddingTopMobile: 64,
      paddingBottomMobile: 64,
    },
    draft: null,
    hasUnpublishedChanges: false,
    version: 1,
  };
  let capturedDraftUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedDraftUpdate = update;
          return { populate: async () => ({ ...existingDoc, ...update.$set, version: 2 }) };
        },
      ],
    ],
    async () => {
      await heroRepository.saveHeroDraft(
        { spacing: { paddingTopMobile: 24, paddingBottomMobile: 40 } },
        "admin-1",
        1
      );
      assert.equal(capturedDraftUpdate.$set.draft.spacing.paddingTopDesktop, 120);
      assert.equal(capturedDraftUpdate.$set.draft.spacing.paddingBottomDesktop, 80);
      assert.equal(capturedDraftUpdate.$set.draft.spacing.paddingTopTablet, 80);
      assert.equal(capturedDraftUpdate.$set.draft.spacing.paddingTopMobile, 24);
      assert.equal(capturedDraftUpdate.$set.draft.spacing.paddingBottomMobile, 40);
    }
  );
});


// ============================================================================
// Phase 3A: How It Works CMS Draft, Publish, Reset & Isolation Tests
// ============================================================================

test("Phase 3A: Saving How It Works draft does NOT modify published howItWorks or Hero draft, and rejects stale version with 409", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    title: "Live Hero Title",
    draft: { title: "Unpublished Hero Draft" },
    howItWorks: {
      enabled: true,
      mode: "steps",
      heading: "Live How It Works",
      subheading: "Live subheading",
      steps: [{ title: "Scan", description: "Desc", icon: "ScanLine", imageUrl: "", order: 1, enabled: true }],
      video: { url: "", publicId: "", posterUrl: "", autoplay: false, muted: true, loop: true, controls: true },
    },
    howItWorksDraft: null,
    howItWorksHasUnpublishedChanges: false,
    howItWorksVersion: 4,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedUpdate = update;
          return {
            populate: async () => ({
              ...existingDoc,
              ...update.$set,
              howItWorksVersion: 5,
            }),
          };
        },
      ],
    ],
    async () => {
      // Stale version must throw 409
      await assert.rejects(
        () => heroRepository.saveHowItWorksDraft({ heading: "Stale" }, "admin-1", 2),
        (err) => err.statusCode === 409
      );

      // Valid version saves draft without touching live howItWorks or Hero draft
      const res = await heroRepository.saveHowItWorksDraft(
        { mode: "video", heading: "Draft Video Heading", video: { url: "https://res.cloudinary.com/demo/video/upload/v1/demo.mp4" } },
        "admin-1",
        4
      );
      assert.equal(capturedUpdate.$set.howItWorks, undefined);
      assert.equal(capturedUpdate.$set.draft, undefined);
      assert.equal(capturedUpdate.$set.howItWorksDraft.mode, "video");
      assert.equal(capturedUpdate.$set.howItWorksDraft.heading, "Draft Video Heading");
      assert.equal(capturedUpdate.$set.howItWorksDraft.video.muted, true);
      assert.equal(capturedUpdate.$set.howItWorksHasUnpublishedChanges, true);
      assert.equal(res.published.heading, "Live How It Works");
      assert.equal(res.draft.heading, "Draft Video Heading");
      assert.equal(res.version, 5);
    }
  );
});

test("Phase 3A: Publishing How It Works draft promotes draft to live howItWorks, clears draft, and sets publishedAt", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    howItWorks: {
      enabled: true,
      mode: "steps",
      heading: "Old Live Heading",
      subheading: "Sub",
      steps: [{ title: "Scan", description: "Desc", icon: "ScanLine", imageUrl: "", order: 1, enabled: true }],
      video: { url: "", publicId: "", posterUrl: "", autoplay: false, muted: true, loop: true, controls: true },
    },
    howItWorksDraft: {
      enabled: true,
      mode: "video",
      heading: "New Published Video Heading",
      subheading: "Watch demo",
      steps: [{ title: "Scan", description: "Desc", icon: "ScanLine", imageUrl: "", order: 1, enabled: true }],
      video: { url: "https://res.cloudinary.com/demo/video/upload/v1/demo.mp4", publicId: "hero/how-it-works/demo", posterUrl: "", autoplay: false, muted: true, loop: true, controls: true },
    },
    howItWorksHasUnpublishedChanges: true,
    howItWorksVersion: 5,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedUpdate = update;
          return {
            populate: async () => ({
              ...existingDoc,
              ...update.$set,
              howItWorksVersion: 6,
            }),
          };
        },
      ],
    ],
    async () => {
      const res = await heroRepository.publishHowItWorksDraft("admin-1");
      assert.equal(capturedUpdate.$set.howItWorks.heading, "New Published Video Heading");
      assert.equal(capturedUpdate.$set.howItWorks.mode, "video");
      assert.equal(capturedUpdate.$set.howItWorksDraft, null);
      assert.equal(capturedUpdate.$set.howItWorksHasUnpublishedChanges, false);
      assert.ok(capturedUpdate.$set.howItWorksPublishedAt instanceof Date);
      assert.equal(res.published.heading, "New Published Video Heading");
      assert.equal(res.hasUnpublishedChanges, false);
      assert.equal(res.version, 6);
    }
  );
});

test("Phase 3A: Reset Draft restores published without changing live; Reset Defaults writes defaults to draft only", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    howItWorks: {
      enabled: true,
      mode: "video",
      heading: "Live Custom Video",
      subheading: "Sub",
      steps: [{ title: "Custom", description: "Desc", icon: "Star", imageUrl: "", order: 1, enabled: true }],
      video: { url: "https://res.cloudinary.com/demo/video/upload/v1/live.mp4", publicId: "", posterUrl: "", autoplay: false, muted: true, loop: true, controls: true },
    },
    howItWorksDraft: { heading: "Dirty Draft" },
    howItWorksHasUnpublishedChanges: true,
    howItWorksVersion: 2,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedUpdate = update;
          return {
            populate: async () => ({
              ...existingDoc,
              ...update.$set,
              howItWorksVersion: 3,
            }),
          };
        },
      ],
    ],
    async () => {
      const resetRes = await heroRepository.resetHowItWorksDraftToPublished("admin-1");
      assert.equal(capturedUpdate.$set.howItWorksDraft, null);
      assert.equal(capturedUpdate.$set.howItWorksHasUnpublishedChanges, false);
      assert.equal(resetRes.draft.heading, "Live Custom Video");

      const defaultsRes = await heroRepository.resetHowItWorksDraftToSystemDefaults("admin-1");
      assert.equal(capturedUpdate.$set.howItWorks, undefined);
      assert.equal(capturedUpdate.$set.howItWorksDraft.mode, "steps");
      assert.equal(capturedUpdate.$set.howItWorksDraft.steps.length, 4);
      assert.equal(defaultsRes.published.heading, "Live Custom Video");
      assert.equal(defaultsRes.hasUnpublishedChanges, true);
    }
  );
});

test("Phase 3A: Public getHero excludes both draft and howItWorksDraft", async () => {
  let capturedSelect = null;
  await withPatched(
    [
      [
        Hero,
        "findOne",
        () => ({
          select: (sel) => {
            capturedSelect = sel;
            return { populate: async () => ({ key: "homepage-hero" }) };
          },
        }),
      ],
    ],
    async () => {
      await heroRepository.getHero();
      assert.match(capturedSelect, /-draft/);
      assert.match(capturedSelect, /-howItWorksDraft/);
    }
  );
});


// ============================================================================
// Independent Dedicated /how-it-works Page CMS Isolation Tests
// ============================================================================

test("Dedicated How It Works Page: Saving & publishing draft does NOT modify Homepage howItWorks, and rejects stale version with 409", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    howItWorks: {
      enabled: true,
      mode: "steps",
      heading: "Homepage How It Works",
      subheading: "Home sub",
      steps: [{ title: "Scan", description: "D", icon: "ScanLine", imageUrl: "", order: 1, enabled: true }],
    },
    howItWorksPage: {
      enabled: true,
      heading: "Dedicated Page Live",
      subheading: "Original 3 steps",
      steps: [{ title: "Choose Your Shell", description: "Pick", icon: "Sparkles", imageUrl: "/how-it-works/shell.webp", order: 1, enabled: true }],
    },
    howItWorksPageDraft: null,
    howItWorksPageHasUnpublishedChanges: false,
    howItWorksPageVersion: 2,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedUpdate = update;
          return {
            populate: async () => ({
              ...existingDoc,
              ...update.$set,
              howItWorksPageVersion: 3,
            }),
          };
        },
      ],
    ],
    async () => {
      await assert.rejects(
        () => heroRepository.saveHowItWorksPageDraft({ heading: "Stale" }, "admin-1", 1),
        (err) => err.statusCode === 409
      );

      const saved = await heroRepository.saveHowItWorksPageDraft(
        { heading: "Dedicated Draft Title", colors: { pageBg: "#FFFFFF" } },
        "admin-1",
        2
      );
      assert.equal(capturedUpdate.$set.howItWorks, undefined);
      assert.equal(capturedUpdate.$set.howItWorksDraft, undefined);
      assert.equal(capturedUpdate.$set.howItWorksPageDraft.heading, "Dedicated Draft Title");
      assert.equal(capturedUpdate.$set.howItWorksPageDraft.colors.pageBg, "#FFFFFF");
      assert.equal(saved.published.heading, "Dedicated Page Live");

      existingDoc.howItWorksPageDraft = capturedUpdate.$set.howItWorksPageDraft;
      const published = await heroRepository.publishHowItWorksPageDraft("admin-1");
      assert.equal(capturedUpdate.$set.howItWorks, undefined);
      assert.equal(capturedUpdate.$set.howItWorksPage.heading, "Dedicated Draft Title");
      assert.equal(capturedUpdate.$set.howItWorksPageDraft, null);
      assert.equal(published.hasUnpublishedChanges, false);
    }
  );
});

test("Dedicated How It Works Page: Public getHero excludes draft, howItWorksDraft, and howItWorksPageDraft", async () => {
  let capturedSelect = null;
  await withPatched(
    [
      [
        Hero,
        "findOne",
        () => ({
          select: (sel) => {
            capturedSelect = sel;
            return { populate: async () => ({ key: "homepage-hero" }) };
          },
        }),
      ],
    ],
    async () => {
      await heroRepository.getHero();
      assert.match(capturedSelect, /-draft/);
      assert.match(capturedSelect, /-howItWorksDraft/);
      assert.match(capturedSelect, /-howItWorksPageDraft/);
    }
  );
});


// ============================================================================
// Phase 4B: Shop Banner CMS Backend Foundation Tests
// ============================================================================

test("Phase 4B Validation: Accepts Shop Banner visual config (typography, colors, layout, videoPlayback) and rejects invalid values", () => {
  const { error } = updateShopHeroValidation.validate({
    enabled: true,
    mediaType: "video",
    videoUrl: "https://res.cloudinary.com/demo/video/upload/v1/shop.mp4",
    posterUrl: "https://res.cloudinary.com/demo/image/upload/v1/poster.jpg",
    videoPlayback: { autoplay: true, muted: true, loop: true, controls: false },
    headline: "Spring Collection",
    description: "Limited edition charms",
    cta: { enabled: true, label: "Shop Now", href: "/shop" },
    overlay: { enabled: true, opacity: 0.5, color: "#000000" },
    typography: { fontFamily: "playfair", headlineSizeDesktop: "xl", headlineWeight: "bold" },
    colors: { sectionBg: "#2E2A24", headline: "#FFFFFF", ctaBg: "#C8A06B", ctaText: "#111827" },
    layout: { heightDesktop: 280, heightTablet: 240, heightMobile: 200, contentMaxWidth: 700 },
  });
  assert.equal(error, undefined);

  assert.ok(updateShopHeroValidation.validate({ colors: { headline: "not-hex" } }).error);
  assert.ok(updateShopHeroValidation.validate({ layout: { heightDesktop: 999 } }).error);
  assert.ok(updateShopHeroValidation.validate({ typography: { fontFamily: "comic-sans" } }).error);
});

test("Phase 4B Repository: Shop Banner draft isolation, legacy image fallback, 409 conflict, publish, reset draft & reset defaults", async () => {
  const existingDoc = {
    _id: "hero-1",
    key: "homepage-hero",
    imageUrl: "https://res.cloudinary.com/demo/image/upload/v1/legacy-shop.jpg",
    shopHero: {
      imageUrl: "https://res.cloudinary.com/demo/image/upload/v1/legacy-shop.jpg",
      headline: "Live Shop Headline",
    },
    shopHeroDraft: null,
    shopHeroHasUnpublishedChanges: false,
    shopHeroVersion: 3,
  };
  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => existingDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedUpdate = update;
          return {
            populate: async () => ({
              ...existingDoc,
              ...update.$set,
              shopHeroVersion: 4,
            }),
          };
        },
      ],
    ],
    async () => {
      // Legacy imageUrl normalizes into desktopMedia.url
      const initial = await heroRepository.getShopHeroDraft();
      assert.equal(initial.published.desktopMedia.url, "https://res.cloudinary.com/demo/image/upload/v1/legacy-shop.jpg");

      // Stale version returns 409
      await assert.rejects(
        () => heroRepository.saveShopHeroDraft({ headline: "Stale" }, "admin-1", 1),
        (err) => err.statusCode === 409
      );

      // Save draft does not overwrite live shopHero or other Hero CMS configs
      const saved = await heroRepository.saveShopHeroDraft(
        { headline: "Draft Shop Headline", colors: { ctaBg: "#C8A06B" } },
        "admin-1",
        3
      );
      assert.equal(capturedUpdate.$set.shopHero, undefined);
      assert.equal(capturedUpdate.$set.draft, undefined);
      assert.equal(capturedUpdate.$set.howItWorksDraft, undefined);
      assert.equal(capturedUpdate.$set.shopHeroDraft.headline, "Draft Shop Headline");
      assert.equal(capturedUpdate.$set.shopHeroDraft.colors.ctaBg, "#C8A06B");
      assert.equal(saved.published.headline, "Live Shop Headline");

      // Publish promotes draft to live shopHero and clears shopHeroDraft
      existingDoc.shopHeroDraft = capturedUpdate.$set.shopHeroDraft;
      const published = await heroRepository.publishShopHeroDraft("admin-1");
      assert.equal(capturedUpdate.$set.shopHero.headline, "Draft Shop Headline");
      assert.equal(capturedUpdate.$set.shopHeroDraft, null);
      assert.equal(capturedUpdate.$set.shopHeroHasUnpublishedChanges, false);
      assert.ok(capturedUpdate.$set.shopHeroPublishedAt instanceof Date);
      assert.equal(published.hasUnpublishedChanges, false);

      // Reset defaults writes factory defaults to draft only
      const defaultsRes = await heroRepository.resetShopHeroDraftToSystemDefaults("admin-1");
      assert.equal(capturedUpdate.$set.shopHero, undefined);
      assert.equal(capturedUpdate.$set.shopHeroDraft.headline, "");
      assert.equal(defaultsRes.hasUnpublishedChanges, true);
    }
  );
});

test("Phase 4B: Public getHero excludes shopHeroDraft alongside all other drafts", async () => {
  let capturedSelect = null;
  await withPatched(
    [
      [
        Hero,
        "findOne",
        () => ({
          select: (sel) => {
            capturedSelect = sel;
            return { populate: async () => ({ key: "homepage-hero" }) };
          },
        }),
      ],
    ],
    async () => {
      await heroRepository.getHero();
      assert.match(capturedSelect, /-shopHeroDraft/);
    }
  );
});


test("Shop Banner Bug Fix: Public getShopHero returns complete published config including colors, typography, layout, videoPlayback, and enabled", async () => {
  const doc = {
    key: "homepage-hero",
    shopHero: {
      enabled: true,
      imageUrl: "https://res.cloudinary.com/demo/image/upload/v1/banner.jpg",
      headline: "Spring Sale",
      description: "Save 20% on all charms",
      cta: { enabled: true, label: "Shop Now", href: "/shop" },
      colors: { sectionBg: "#FAF9F7", headline: "#111827", description: "#374151", ctaBg: "#111827", ctaText: "#FFFFFF", ctaBorder: "#111827" },
      typography: { fontFamily: "playfair", headlineSizeDesktop: "xl", headlineWeight: "bold" },
      layout: { heightDesktop: 300, heightTablet: 260, heightMobile: 220, contentMaxWidth: 720 },
      videoPlayback: { autoplay: true, muted: true, loop: true, controls: false },
    },
  };

  await withPatched(
    [
      [
        Hero,
        "findOne",
        () => ({
          select: () => ({ populate: async () => doc }),
        }),
      ],
    ],
    async () => {
      const pub = await heroRepository.getShopHero();
      assert.equal(pub.enabled, true);
      assert.equal(pub.headline, "Spring Sale");
      assert.equal(pub.description, "Save 20% on all charms");
      assert.equal(pub.colors.headline, "#111827");
      assert.equal(pub.colors.description, "#374151");
      assert.equal(pub.typography.fontFamily, "playfair");
      assert.equal(pub.layout.heightDesktop, 300);
      assert.equal(pub.videoPlayback.autoplay, true);
    }
  );
});


test("Critical Bug Fix: Publishing real Mongoose subdocument shopHeroDraft preserves headline, description, cta, colors, typography, and layout", async () => {
  const realMongooseDoc = new Hero({
    key: "homepage-hero",
    shopHero: {
      imageUrl: "https://res.cloudinary.com/demo/image/upload/v1/banner.jpg",
      headline: "",
      description: "",
      cta: { enabled: false, label: "", href: "/shop" },
    },
    shopHeroDraft: {
      enabled: true,
      imageUrl: "https://res.cloudinary.com/demo/image/upload/v1/banner.jpg",
      headline: "Spring Collection",
      description: "Handcrafted shell charms",
      cta: { enabled: true, label: "Shop Now", href: "/shop" },
      colors: { sectionBg: "#FAF9F7", headline: "#111827", description: "#374151", ctaBg: "#111827", ctaText: "#FFFFFF", ctaBorder: "#111827" },
      typography: { fontFamily: "playfair", headlineSizeDesktop: "xl", headlineWeight: "bold" },
      layout: { heightDesktop: 280, heightTablet: 240, heightMobile: 208, contentMaxWidth: 680 },
    },
    shopHeroHasUnpublishedChanges: true,
    shopHeroVersion: 2,
  });

  let capturedUpdate = null;

  await withPatched(
    [
      [Hero, "findOne", () => ({ populate: async () => realMongooseDoc })],
      [
        Hero,
        "findOneAndUpdate",
        (_filter, update) => {
          capturedUpdate = update;
          return {
            populate: async () => ({
              ...realMongooseDoc.toObject(),
              ...update.$set,
              shopHeroVersion: 3,
            }),
          };
        },
      ],
    ],
    async () => {
      const res = await heroRepository.publishShopHeroDraft("admin-1");
      assert.equal(capturedUpdate.$set.shopHero.headline, "Spring Collection");
      assert.equal(capturedUpdate.$set.shopHero.description, "Handcrafted shell charms");
      assert.equal(capturedUpdate.$set.shopHero.cta.label, "Shop Now");
      assert.equal(capturedUpdate.$set.shopHero.colors.headline, "#111827");
      assert.equal(capturedUpdate.$set.shopHero.typography.fontFamily, "playfair");
      assert.equal(capturedUpdate.$set.shopHero.layout.heightDesktop, 280);
      assert.equal(res.published.headline, "Spring Collection");
      assert.equal(res.published.description, "Handcrafted shell charms");
    }
  );
});
