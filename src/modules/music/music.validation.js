import Joi from "joi";

export const uploadMusicValidation = Joi.object({
  title: Joi.string().trim().min(1).max(150).optional().allow("", null),
  category: Joi.string().trim().max(100).optional().allow("", null),
}).options({ stripUnknown: true });

export const updateMusicValidation = Joi.object({
  title: Joi.string().trim().min(1).max(150).optional(),
  category: Joi.string().trim().max(100).optional().allow("", null),
})
  .or("title", "category")
  .options({ stripUnknown: true });

export const archiveMusicValidation = Joi.object({
  archived: Joi.boolean().optional(),
}).options({ stripUnknown: true });
