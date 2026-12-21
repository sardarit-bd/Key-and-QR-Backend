import express from "express";
import Joi from "joi";
import giftController from "./gift.controller.js";
import auth from "../../middlewares/auth.middleware.js";
import roleMiddleware from "../../middlewares/role.middleware.js";
import roles from "../../constants/roles.js";
import validateRequest from "../../middlewares/validate.middleware.js";
import sanitizeBody from "../../middlewares/sanitize.middleware.js";

const router = express.Router();

const createManualGiftSchema = Joi.object({
  text: Joi.string().trim().min(1).max(500).required(),
  giftSenderName: Joi.string().trim().min(1).max(100).required(),
  senderEmail: Joi.string().trim().email().max(200).allow("", null).optional(),
  recipientName: Joi.string().trim().min(1).max(100).required(),
  recipientEmail: Joi.string().trim().email().max(200).allow("", null).optional(),
  userId: Joi.string().trim().hex().length(24).allow("", null).optional(),
  category: Joi.string().trim().max(100).allow("", null).optional(),
  adminNote: Joi.string().trim().max(500).allow("", null).optional(),
});

const bulkApproveSchema = Joi.object({
  giftIds: Joi.array().items(Joi.string().trim().required()).min(1).max(50).required(),
  adminNote: Joi.string().trim().max(500).allow("", null).optional(),
});

const bulkAssignSchema = Joi.object({
  assignments: Joi.array()
    .items(
      Joi.object({
        giftId: Joi.string().trim().required(),
        tagId: Joi.string().trim().optional(),
        tagCode: Joi.string().trim().optional(),
      }).or("tagId", "tagCode")
    )
    .min(1)
    .max(50)
    .required(),
  dryRun: Joi.boolean().optional().default(false),
});

const reviseGiftSchema = Joi.object({
  text: Joi.string().trim().min(1).max(500).required(),
  recipientName: Joi.string().trim().max(100).allow("", null).optional(),
  giftSenderName: Joi.string().trim().max(100).allow("", null).optional(),
  note: Joi.string().trim().max(500).allow("", null).optional(),
});

const cancelGiftSchema = Joi.object({
  cancellationReason: Joi.string().trim().max(500).allow("", null).optional(),
  refundStatus: Joi.string().valid("none", "pending_manual", "refunded").optional(),
  refundReference: Joi.string().trim().max(200).allow("", null).optional(),
});

router.get(
  "/grouped",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  giftController.getGroupedGifts
);

router.post(
  "/manual",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  sanitizeBody,
  validateRequest(createManualGiftSchema),
  giftController.createManualGift
);

router.post(
  "/bulk-approve",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  sanitizeBody,
  validateRequest(bulkApproveSchema),
  giftController.bulkApproveGifts
);

router.post(
  "/bulk-assign-tags",
  auth(),
  roleMiddleware(roles.ADMIN),
  sanitizeBody,
  validateRequest(bulkAssignSchema),
  giftController.bulkAssignTags
);

router.patch(
  "/:id/revise",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  sanitizeBody,
  validateRequest(reviseGiftSchema),
  giftController.reviseRejectedGift
);

router.post(
  "/:id/cancel",
  auth(),
  roleMiddleware(roles.ADMIN),
  sanitizeBody,
  validateRequest(cancelGiftSchema),
  giftController.cancelRejectedGift
);

export default router;
