import Joi from "joi";
import { ALLOWED_OBJECT_POSITIONS } from "./hero.model.js";

const hexColorSchema = Joi.string()
  .trim()
  .pattern(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/)
  .messages({
    "string.pattern.base": "Color must be a valid hex value (#RRGGBB or #RRGGBBAA)",
  });

// ---------------------------------------------------------------------------
// Hero Section CMS validation
// The DB stores only stable strings (icon NAMES, URLs). No raw markup.
// ---------------------------------------------------------------------------

const hrefSchema = Joi.string()
  .max(500)
  .allow("")
  .pattern(/^(\/|https?:\/\/)/)
  .messages({
    "string.pattern.base": "CTA link must be an internal route (e.g. /shop) or a valid http(s) URL",
    "string.max": "CTA link cannot exceed 500 characters",
  });

const mediaUrlSchema = Joi.string()
  .max(1000)
  .allow("")
  .pattern(/^(\/|https?:\/\/)/)
  .messages({
    "string.pattern.base": "Media URL must be a relative path (e.g. /hero/...) or a valid http(s) URL",
    "string.max": "Media URL cannot exceed 1000 characters",
  });

const mediaAssetValidation = Joi.object({
  url: mediaUrlSchema.optional(),
  publicId: Joi.string().max(500).allow("").optional(),
  posterUrl: mediaUrlSchema.optional(),
  alt: Joi.string().max(300).allow("").optional(),
  objectFit: Joi.string().valid("cover", "contain").optional(),
  objectPosition: Joi.string().valid(...ALLOWED_OBJECT_POSITIONS).optional(),
});

const typographyValidation = Joi.object({
  fontFamily: Joi.string().valid("inter", "playfair", "cormorant").optional(),
  headline: Joi.object({
    sizeDesktop: Joi.string().valid("md", "lg", "xl", "2xl").optional(),
    sizeMobile: Joi.string().valid("sm", "md", "lg", "xl").optional(),
    weight: Joi.string().valid("normal", "medium", "semibold", "bold").optional(),
    lineHeight: Joi.string().valid("tight", "snug", "normal", "relaxed").optional(),
    letterSpacing: Joi.string().valid("tight", "normal", "wide").optional(),
    transform: Joi.string().valid("none", "uppercase", "capitalize").optional(),
  }).optional(),
  description: Joi.object({
    sizeDesktop: Joi.string().valid("sm", "md", "lg").optional(),
    sizeMobile: Joi.string().valid("xs", "sm", "md").optional(),
    lineHeight: Joi.string().valid("normal", "relaxed", "loose").optional(),
  }).optional(),
  eyebrow: Joi.object({
    size: Joi.string().valid("xs", "sm").optional(),
    letterSpacing: Joi.string().valid("normal", "wide", "widest").optional(),
    transform: Joi.string().valid("none", "uppercase", "capitalize").optional(),
  }).optional(),
});

const colorsValidation = Joi.object({
  sectionBg: hexColorSchema.optional(),
  eyebrow: hexColorSchema.optional(),
  headline: hexColorSchema.optional(),
  description: hexColorSchema.optional(),
  featureTitle: hexColorSchema.optional(),
  featureIcon: hexColorSchema.optional(),
});

const buttonStyleValidation = Joi.object({
  bg: hexColorSchema.allow("").optional(),
  text: hexColorSchema.allow("").optional(),
  border: hexColorSchema.allow("").optional(),
  borderWidth: Joi.number().min(0).max(6).optional(),
  borderStyle: Joi.string().valid("none", "solid", "dashed", "dotted").optional(),
  hoverBg: hexColorSchema.allow("").optional(),
  hoverText: hexColorSchema.allow("").optional(),
});

const buttonsValidation = Joi.object({
  primary: buttonStyleValidation.optional(),
  secondary: buttonStyleValidation.optional(),
  size: Joi.string().valid("sm", "md", "lg").optional(),
  radius: Joi.string().valid("none", "sm", "md", "lg", "full").optional(),
  gap: Joi.number().min(0).max(48).optional(),
});

const spacingValidation = Joi.object({
  minHeightDesktop: Joi.number().min(40).max(100).optional(),
  minHeightMobile: Joi.number().min(40).max(100).optional(),
  contentWidth: Joi.number().min(40).max(100).optional(),
  contentMaxWidth: Joi.number().min(320).max(1200).optional(),
  paddingYDesktop: Joi.number().min(16).max(200).optional(),
  paddingYMobile: Joi.number().min(16).max(160).optional(),
  paddingTopDesktop: Joi.number().min(0).max(300).optional(),
  paddingBottomDesktop: Joi.number().min(0).max(300).optional(),
  paddingTopTablet: Joi.number().min(0).max(300).optional(),
  paddingBottomTablet: Joi.number().min(0).max(300).optional(),
  paddingTopMobile: Joi.number().min(0).max(300).optional(),
  paddingBottomMobile: Joi.number().min(0).max(300).optional(),
  contentGap: Joi.number().min(8).max(64).optional(),
});

const animationValidation = Joi.object({
  enabled: Joi.boolean().optional(),
  preset: Joi.string().valid("none", "fade", "slideUp", "zoom").optional(),
  durationMs: Joi.number().min(100).max(1500).optional(),
  staggerMs: Joi.number().min(0).max(300).optional(),
});

const overlayValidation = Joi.object({
  enabled: Joi.boolean().optional(),
  opacity: Joi.number().min(0).max(1).optional().messages({
    "number.min": "Overlay opacity must be between 0 and 1",
    "number.max": "Overlay opacity must be between 0 and 1",
  }),
  color: Joi.string().max(50).allow("").optional(),
});

const positionViewportValidation = Joi.object({
  horizontal: Joi.string().valid("left", "center", "right", "custom").optional(),
  vertical: Joi.string().valid("top", "center", "bottom", "custom").optional(),
  offsetX: Joi.number().min(-35).max(35).optional(),
  offsetY: Joi.number().min(-35).max(35).optional(),
  edgePaddingX: Joi.number().min(0).max(160).optional(),
});

const layoutValidation = Joi.object({
  textAlign: Joi.string().valid("left", "center", "right").optional(),
  verticalAlign: Joi.string().valid("top", "center", "bottom").optional(),
  position: Joi.object({
    desktop: positionViewportValidation.optional(),
    mobile: positionViewportValidation.optional(),
  }).optional(),
});

const visibilityValidation = Joi.object({
  showEyebrow: Joi.boolean().optional(),
  showSecondaryCta: Joi.boolean().optional(),
  showFeatures: Joi.boolean().optional(),
});

const heroImageValidation = Joi.object({
  url: Joi.string().max(500).allow("").messages({
    "string.max": "Image URL cannot exceed 500 characters",
  }),
  publicId: Joi.string().max(500).allow("").messages({
    "string.max": "Image public ID cannot exceed 500 characters",
  }),
  alt: Joi.string().max(300).allow("").messages({
    "string.max": "Image alt text cannot exceed 300 characters",
  }),
});

const featureValidation = Joi.object({
  icon: Joi.string().max(100).allow("").messages({
    "string.max": "Feature icon name cannot exceed 100 characters",
  }),
  title: Joi.string().max(150).required().messages({
    "string.empty": "Feature title is required",
    "string.max": "Feature title cannot exceed 150 characters",
    "any.required": "Feature title is required",
  }),
  description: Joi.string().max(500).allow("").messages({
    "string.max": "Feature description cannot exceed 500 characters",
  }),
  enabled: Joi.boolean().default(true),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),
  order: Joi.number().integer().min(0).default(0),
});

export const updateHeroValidation = Joi.object({
  eyebrow: Joi.string().max(200).allow("").messages({
    "string.max": "Eyebrow text cannot exceed 200 characters",
  }),

  title: Joi.string().max(300).allow("").messages({
    "string.max": "Heading cannot exceed 300 characters",
  }),

  description: Joi.string().max(1000).allow("").messages({
    "string.max": "Description cannot exceed 1000 characters",
  }),

  primaryCta: Joi.object({
    label: Joi.string().max(100).allow("").messages({
      "string.max": "Primary CTA label cannot exceed 100 characters",
    }),
    href: hrefSchema,
  }).default(),

  secondaryCta: Joi.object({
    label: Joi.string().max(100).allow("").messages({
      "string.max": "Secondary CTA label cannot exceed 100 characters",
    }),
    href: hrefSchema,
  }).default(),

  heroImage: heroImageValidation.optional(),

  mediaType: Joi.string().valid("image", "video").optional(),
  desktopMedia: mediaAssetValidation.optional(),
  mobileMedia: mediaAssetValidation.optional(),
  overlay: overlayValidation.optional(),
  layout: layoutValidation.optional(),
  visibility: visibilityValidation.optional(),
  typography: typographyValidation.optional(),
  colors: colorsValidation.optional(),
  buttons: buttonsValidation.optional(),
  spacing: spacingValidation.optional(),
  animation: animationValidation.optional(),

  features: Joi.array().items(featureValidation).max(10).messages({
    "array.max": "A maximum of 10 features is allowed",
  }),

  enabled: Joi.boolean().default(true),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),

  // Legacy fields — accepted so the frozen legacy admin page still works.
  subtitle: Joi.string().max(1000).allow("").optional(),
  buttonText: Joi.string().max(200).allow("").optional(),
  secondaryButtonText: Joi.string().max(200).allow("").optional(),
  imageUrl: Joi.string().max(500).allow("").optional(),
  isActive: Joi.boolean().optional(),
  steps: Joi.array().max(10).optional(),
});

export const updateShopHeroValidation = Joi.object({
  enabled: Joi.boolean().optional(),
  imageUrl: mediaUrlSchema.optional(),
  publicId: Joi.string().max(500).allow("").optional(),
  mediaType: Joi.string().valid("image", "video").optional(),
  desktopMedia: mediaAssetValidation.optional(),
  mobileMedia: mediaAssetValidation.optional(),
  videoUrl: mediaUrlSchema.optional(),
  posterUrl: mediaUrlSchema.optional(),
  videoPlayback: Joi.object({
    autoplay: Joi.boolean().optional(),
    muted: Joi.boolean().optional(),
    loop: Joi.boolean().optional(),
    controls: Joi.boolean().optional(),
  }).optional(),
  headline: Joi.string().max(200).allow("").optional(),
  description: Joi.string().max(1000).allow("").optional(),
  cta: Joi.object({
    enabled: Joi.boolean().optional(),
    label: Joi.string().max(100).allow("").optional(),
    href: hrefSchema.optional(),
  }).optional(),
  overlay: overlayValidation.optional(),
  contentAlign: Joi.string().valid("left", "center", "right").optional(),
  verticalAlign: Joi.string().valid("top", "center", "bottom").optional(),
  typography: Joi.object({
    fontFamily: Joi.string().valid("inter", "playfair", "cormorant").optional(),
    headlineSizeDesktop: Joi.string().valid("sm", "md", "lg", "xl").optional(),
    headlineSizeMobile: Joi.string().valid("xs", "sm", "md", "lg").optional(),
    headlineWeight: Joi.string().valid("normal", "medium", "semibold", "bold").optional(),
    headlineLineHeight: Joi.string().valid("tight", "snug", "normal", "relaxed").optional(),
    descriptionSizeDesktop: Joi.string().valid("xs", "sm", "md", "lg").optional(),
    descriptionSizeMobile: Joi.string().valid("xs", "sm", "md").optional(),
    descriptionLineHeight: Joi.string().valid("normal", "relaxed", "loose").optional(),
  }).optional(),
  colors: Joi.object({
    sectionBg: hexColorSchema.optional(),
    headline: hexColorSchema.optional(),
    description: hexColorSchema.optional(),
    ctaBg: hexColorSchema.optional(),
    ctaText: hexColorSchema.optional(),
    ctaBorder: hexColorSchema.optional(),
  }).optional(),
  layout: Joi.object({
    heightDesktop: Joi.number().min(140).max(600).optional(),
    heightTablet: Joi.number().min(140).max(520).optional(),
    heightMobile: Joi.number().min(120).max(480).optional(),
    contentMaxWidth: Joi.number().min(280).max(1200).optional(),
    paddingYDesktop: Joi.number().min(0).max(160).optional(),
    paddingYMobile: Joi.number().min(0).max(120).optional(),
  }).optional(),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),
});

const howItWorksStepValidation = Joi.object({
  title: Joi.string().trim().min(1).max(120).required().messages({
    "string.empty": "Step title is required",
    "string.max": "Step title cannot exceed 120 characters",
    "any.required": "Step title is required",
  }),
  description: Joi.string().max(500).allow("").default(""),
  icon: Joi.string().max(100).allow("").default("Sparkles"),
  imageUrl: mediaUrlSchema.default(""),
  order: Joi.number().integer().min(0).default(0),
  enabled: Joi.boolean().default(true),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),
});

export const updateHowItWorksValidation = Joi.object({
  enabled: Joi.boolean().optional(),
  mode: Joi.string().valid("steps", "video").optional(),
  heading: Joi.string().max(200).allow("").optional(),
  subheading: Joi.string().max(500).allow("").optional(),
  steps: Joi.array().items(howItWorksStepValidation).min(1).max(8).optional(),
  video: Joi.object({
    url: mediaUrlSchema.optional(),
    publicId: Joi.string().max(500).allow("").optional(),
    posterUrl: mediaUrlSchema.optional(),
    autoplay: Joi.boolean().optional(),
    muted: Joi.boolean().optional(),
    loop: Joi.boolean().optional(),
    controls: Joi.boolean().optional(),
  }).optional(),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),
});

const howItWorksPageStepValidation = Joi.object({
  title: Joi.string().trim().min(1).max(120).required(),
  description: Joi.string().max(500).allow("").default(""),
  icon: Joi.string().max(100).allow("").default("Sparkles"),
  imageUrl: mediaUrlSchema.default(""),
  bgColor: hexColorSchema.optional(),
  iconColor: hexColorSchema.optional(),
  order: Joi.number().integer().min(0).default(0),
  enabled: Joi.boolean().default(true),
});

export const updateHowItWorksPageValidation = Joi.object({
  enabled: Joi.boolean().optional(),
  eyebrow: Joi.string().max(200).allow("").optional(),
  heading: Joi.string().max(200).allow("").optional(),
  subheading: Joi.string().max(500).allow("").optional(),
  cta: Joi.object({
    enabled: Joi.boolean().optional(),
    label: Joi.string().max(120).allow("").optional(),
    href: hrefSchema.optional(),
  }).optional(),
  steps: Joi.array().items(howItWorksPageStepValidation).min(1).max(8).optional(),
  layout: Joi.object({
    maxWidth: Joi.number().min(800).max(1800).optional(),
    paddingYDesktop: Joi.number().min(0).max(200).optional(),
    paddingYMobile: Joi.number().min(0).max(160).optional(),
    stepGap: Joi.number().min(12).max(96).optional(),
    showConnectors: Joi.boolean().optional(),
    showHeartDivider: Joi.boolean().optional(),
    imageSizeDesktop: Joi.number().min(140).max(440).optional(),
    imageSizeMobile: Joi.number().min(120).max(340).optional(),
  }).optional(),
  typography: Joi.object({
    fontFamily: Joi.string().valid("inter", "playfair", "cormorant").optional(),
    headingSizeDesktop: Joi.string().valid("md", "lg", "xl", "2xl").optional(),
    headingSizeMobile: Joi.string().valid("sm", "md", "lg", "xl").optional(),
    headingWeight: Joi.string().valid("normal", "medium", "semibold", "bold").optional(),
  }).optional(),
  colors: Joi.object({
    pageBg: hexColorSchema.optional(),
    heading: hexColorSchema.optional(),
    subheading: hexColorSchema.optional(),
    stepNumberBg: hexColorSchema.optional(),
    stepNumberText: hexColorSchema.optional(),
    stepTitle: hexColorSchema.optional(),
    stepDescription: hexColorSchema.optional(),
    divider: hexColorSchema.optional(),
    accent: hexColorSchema.optional(),
    ctaBg: hexColorSchema.optional(),
    ctaText: hexColorSchema.optional(),
  }).optional(),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),
});

const bannerMessageValidation = Joi.object({
  _id: Joi.string().allow("").optional(),
  id: Joi.string().allow("").optional(),
  text: Joi.string().max(300).required().messages({
    "string.empty": "Message text is required",
    "string.max": "Message text cannot exceed 300 characters",
    "any.required": "Message text is required",
  }),
  icon: Joi.string().max(100).allow("").default("Sparkles"),
  linkUrl: Joi.string().max(500).allow("").default(""),
  enabled: Joi.boolean().default(true),
  expectedVersion: Joi.number().integer().min(1).allow(null).optional(),
});

export const updateAnnouncementBannerValidation = Joi.object({
  isEnabled: Joi.boolean().default(true),
  backgroundColor: Joi.string().max(50).allow("").default("#000000"),
  textColor: Joi.string().max(50).allow("").default("#ffffff"),
  isDismissible: Joi.boolean().default(true),
  rotationSpeed: Joi.number().integer().min(2).max(30).default(5),
  messages: Joi.array().items(bannerMessageValidation).max(10).messages({
    "array.max": "A maximum of 10 messages is allowed",
  }),
  // Optional legacy single-text fields for backwards compatibility
  text: Joi.string().max(300).allow("").optional(),
  linkUrl: Joi.string().max(500).allow("").optional(),
});

const returnPolicySectionValidation = Joi.object({
  heading: Joi.string().trim().min(1).max(200).required().messages({
    "string.empty": "Section heading is required",
    "string.max": "Section heading cannot exceed 200 characters",
    "any.required": "Section heading is required",
  }),
  paragraphs: Joi.array()
    .items(
      Joi.string().trim().min(1).max(2000).messages({
        "string.empty": "Paragraph text cannot be empty",
        "string.max": "Paragraph text cannot exceed 2000 characters",
      })
    )
    .min(1)
    .max(20)
    .required(),
});

export const updateReturnPolicyValidation = Joi.object({
  title: Joi.string().trim().min(1).max(200).required().messages({
    "string.empty": "Policy title is required",
    "string.max": "Policy title cannot exceed 200 characters",
    "any.required": "Policy title is required",
  }),
  intro: Joi.string().trim().min(1).max(2000).required().messages({
    "string.empty": "Policy intro is required",
    "string.max": "Policy intro cannot exceed 2000 characters",
    "any.required": "Policy intro is required",
  }),
  sections: Joi.array()
    .items(returnPolicySectionValidation)
    .min(1)
    .max(20)
    .required(),
});


