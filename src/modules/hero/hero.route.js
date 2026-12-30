import express from "express";
import roles from "../../constants/roles.js";
import auth from "../../middlewares/auth.middleware.js";
import roleMiddleware from "../../middlewares/role.middleware.js";
import validateRequest from "../../middlewares/validate.middleware.js";
import { uploadSingleImage } from "../../middlewares/upload.middleware.js";
import heroController from "./hero.controller.js";
import { uploadHeroImage, generateHeroUploadSignature } from "./heroUpload.controller.js";
import {
  updateHeroValidation,
  updateShopHeroValidation,
  updateHowItWorksValidation,
  updateHowItWorksPageValidation,
  updateAnnouncementBannerValidation,
  updateReturnPolicyValidation,
} from "./hero.validation.js";

const router = express.Router();

// Public routes — get hero content (singleton)
router.get("/", heroController.getHeroContent);
router.get("/homepage-hero", heroController.getHeroContent);

// Public route — get shop hero image content
router.get("/shop-hero", heroController.getShopHeroContent);

// Public route — get How It Works content (Homepage section)
router.get("/how-it-works", heroController.getHowItWorks);

// Public route — get Dedicated /how-it-works page content (independent)
router.get("/how-it-works-page", heroController.getHowItWorksPage);

// Public route — get announcement banner content
router.get("/announcement-banner", heroController.getAnnouncementBanner);
router.get("/announcement", heroController.getAnnouncementBanner);

// Public route — get return & refund policy content
router.get("/return-policy", heroController.getReturnPolicy);

// Admin only — upload a new hero / shop-hero image to Cloudinary ----
router.post(
  "/upload-image",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  uploadSingleImage,
  uploadHeroImage
);

// Admin only — generate short-lived Cloudinary signed upload payload for direct video uploads
router.post(
  "/upload-signature",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  generateHeroUploadSignature
);

// Admin only — How It Works Draft, Publish & Reset workflow (Phase 3A)
router.get(
  "/how-it-works/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.getHowItWorksDraft
);

router.put(
  "/how-it-works/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHowItWorksValidation),
  heroController.saveHowItWorksDraft
);

router.post(
  "/how-it-works/publish",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.publishHowItWorksDraft
);

router.post(
  "/how-it-works/draft/reset",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetHowItWorksDraftToPublished
);

router.post(
  "/how-it-works/draft/reset-defaults",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetHowItWorksDraftToSystemDefaults
);

// Admin only — Dedicated /how-it-works Page Draft, Publish & Reset workflow (Independent)
router.get(
  "/how-it-works-page/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.getHowItWorksPageDraft
);

router.put(
  "/how-it-works-page/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHowItWorksPageValidation),
  heroController.saveHowItWorksPageDraft
);

router.post(
  "/how-it-works-page/publish",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.publishHowItWorksPageDraft
);

router.post(
  "/how-it-works-page/draft/reset",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetHowItWorksPageDraftToPublished
);

router.post(
  "/how-it-works-page/draft/reset-defaults",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetHowItWorksPageDraftToSystemDefaults
);

// Admin only — update How It Works content
router.put(
  "/how-it-works",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHowItWorksValidation),
  heroController.updateHowItWorks
);

// Admin only — Hero Draft, Publish & Reset workflow (Phase C3)
router.get(
  "/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.getHeroDraft
);

router.put(
  "/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHeroValidation),
  heroController.saveHeroDraft
);

router.post(
  "/publish",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.publishHeroDraft
);

router.post(
  "/draft/reset",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetHeroDraftToPublished
);

router.post(
  "/draft/reset-defaults",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetHeroDraftToSystemDefaults
);

// Admin only — update homepage hero content
router.put(
  "/",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHeroValidation),
  heroController.updateHeroContent
);

router.put(
  "/homepage-hero",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHeroValidation),
  heroController.updateHeroContent
);

// Admin only — Shop Banner Draft, Publish & Reset workflow (Phase 4B)
router.get(
  "/shop-hero/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.getShopHeroDraft
);

router.put(
  "/shop-hero/draft",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateShopHeroValidation),
  heroController.saveShopHeroDraft
);

router.post(
  "/shop-hero/publish",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.publishShopHeroDraft
);

router.post(
  "/shop-hero/draft/reset",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetShopHeroDraftToPublished
);

router.post(
  "/shop-hero/draft/reset-defaults",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  heroController.resetShopHeroDraftToSystemDefaults
);

// Admin only — update shop hero image
router.put(
  "/shop-hero",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateShopHeroValidation),
  heroController.updateShopHeroContent
);

// Admin only — update announcement banner
router.put(
  "/announcement-banner",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateAnnouncementBannerValidation),
  heroController.updateAnnouncementBanner
);

router.put(
  "/announcement",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateAnnouncementBannerValidation),
  heroController.updateAnnouncementBanner
);

// Admin only — update return & refund policy content
router.put(
  "/return-policy",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateReturnPolicyValidation),
  heroController.updateReturnPolicy
);

// Backward-compatible legacy route (used by the frozen legacy admin page):
// PUT /hero/:id → same singleton update, id is ignored.
router.put(
  "/:id",
  auth(roles.ADMIN),
  roleMiddleware(roles.ADMIN),
  validateRequest(updateHeroValidation),
  heroController.updateHeroContent
);

export default router;

