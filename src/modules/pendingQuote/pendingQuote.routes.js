import express from "express";
import pendingQuoteController from "./pendingQuote.controller.js";
import auth from "../../middlewares/auth.middleware.js";
import roleMiddleware from "../../middlewares/role.middleware.js";
import roles from "../../constants/roles.js";
import validateRequest from "../../middlewares/validate.middleware.js";
import sanitizeBody from "../../middlewares/sanitize.middleware.js";
import Joi from "joi";

const router = express.Router();

// Validation schemas
const PENDING_QUOTE_CATEGORIES = [
  "inspire", "love", "strength", "healing", "faith", "gratitude",
  "hope", "success", "leadership", "family", "friendship", "kindness",
  "happiness", "wisdom", "motivation", "self-growth", "positivity",
  "courage", "mindfulness", "dreams", "life", "peace", "discipline",
  "purpose", "other",
];

const submitQuoteValidation = Joi.object({
  text: Joi.string().required().min(3).max(500),
  category: Joi.string().trim().lowercase().max(50).optional().allow("", null),
  author: Joi.string().trim().max(100).optional().allow("", null),
  type: Joi.string().valid("community", "gift").optional(),
  orderId: Joi.string().optional(),
});

const myQuotesQueryValidation = Joi.object({
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  search: Joi.string().trim().max(100).optional().allow(""),
  category: Joi.string().trim().lowercase().max(50).optional().allow(""),
  status: Joi.string().valid("pending", "approved", "rejected", "all").optional().allow(""),
  sortBy: Joi.string().valid("newest", "oldest").optional(),
});

const approveRejectValidation = Joi.object({
  adminNote: Joi.string().trim().max(500).allow("").optional(),
});

const assignGiftTagValidation = Joi.object({
  tagId: Joi.string().trim().optional(),
  tagCode: Joi.string().trim().optional(),
}).or("tagId", "tagCode");

// User route - submit quote
router.post(
  "/submit",
  auth(),
  sanitizeBody,
  validateRequest(submitQuoteValidation),
  pendingQuoteController.submitQuote
);

// User route - current submission eligibility (cooldown status)
router.get(
  "/status",
  auth(),
  pendingQuoteController.getSubmissionStatus
);

// Admin & Moderator routes
router.get(
  "/",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  pendingQuoteController.getPendingQuotes
);

router.get(
  "/my-quotes",
  auth(),
  validateRequest({ query: myQuotesQueryValidation }),
  pendingQuoteController.getMyQuotes
);

router.patch(
  "/:id/approve",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  validateRequest(approveRejectValidation),
  pendingQuoteController.approveQuote
);

router.patch(
  "/:id/reject",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  validateRequest(approveRejectValidation),
  pendingQuoteController.rejectQuote
);

router.post(
  "/:id/assign-tag",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  validateRequest(assignGiftTagValidation),
  pendingQuoteController.assignGiftToTag
);

router.delete(
  "/:id",
  auth(),
  roleMiddleware(roles.ADMIN, roles.MODERATOR),
  pendingQuoteController.deletePendingQuote
);

export default router;
