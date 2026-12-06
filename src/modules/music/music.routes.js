import express from "express";
import auth from "../../middlewares/auth.middleware.js";
import roleMiddleware from "../../middlewares/role.middleware.js";
import validateRequest from "../../middlewares/validate.middleware.js";
import { uploadSingleAudio } from "../../middlewares/upload.middleware.js";
import roles from "../../constants/roles.js";
import musicController from "./music.controller.js";
import {
  uploadMusicValidation,
  updateMusicValidation,
  archiveMusicValidation,
} from "./music.validation.js";

const router = express.Router();

// All Music Library routes are strictly Admin-only
router.use(auth(roles.ADMIN), roleMiddleware(roles.ADMIN));

router.post(
  "/upload",
  uploadSingleAudio,
  validateRequest(uploadMusicValidation),
  musicController.uploadMusic
);

router.get("/", musicController.getAllMusic);
router.get("/:id/usage", musicController.getMusicUsage);
router.get("/:id", musicController.getMusicById);

router.patch(
  "/:id",
  validateRequest(updateMusicValidation),
  musicController.updateMusic
);

router.patch(
  "/:id/archive",
  validateRequest(archiveMusicValidation),
  musicController.toggleArchiveMusic
);

router.delete("/:id", musicController.deleteMusic);

export default router;
