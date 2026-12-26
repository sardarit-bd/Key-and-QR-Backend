import Joi from "joi";

export const createCheckoutValidation = Joi.object({
  tagCode: Joi.string().trim().optional().allow(null, ""),
  preferredCategory: Joi.string()
    .valid("love", "strength", "healing", "faith", "gratitude")
    .optional()
    .allow(null, ""),
});

export const cancelSubscriptionValidation = Joi.object({
  tagCode: Joi.string().trim().required().messages({
    "string.empty": "tagCode is required",
    "any.required": "tagCode is required",
  }),
});

export const verifyCheckoutSessionValidation = Joi.object({
  sessionId: Joi.string().trim().required().messages({
    "string.empty": "sessionId is required",
    "any.required": "sessionId is required",
  }),
});