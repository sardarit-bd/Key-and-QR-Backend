import mongoose from "mongoose";
import { DEFAULT_RETURN_POLICY } from "./returnPolicy.defaults.js";

const heroCtaSchema = new mongoose.Schema(
  {
    label: { type: String, default: "", trim: true },
    href: { type: String, default: "/shop", trim: true },
  },
  { _id: false }
);

const heroImageSchema = new mongoose.Schema(
  {
    url: { type: String, default: "", trim: true },
    publicId: { type: String, default: "", trim: true },
    alt: { type: String, default: "", trim: true },
  },
  { _id: false }
);

export const ALLOWED_OBJECT_POSITIONS = [
  "center",
  "top",
  "bottom",
  "left",
  "right",
  "top left",
  "top right",
  "bottom left",
  "bottom right",
  "75% center",
  "80% center",
  "85% center",
  "90% center",
];

const mediaAssetSchema = new mongoose.Schema(
  {
    url: { type: String, default: "", trim: true },
    publicId: { type: String, default: "", trim: true },
    posterUrl: { type: String, default: "", trim: true },
    alt: { type: String, default: "", trim: true },
    objectFit: { type: String, enum: ["cover", "contain"], default: "cover" },
    objectPosition: {
      type: String,
      enum: ALLOWED_OBJECT_POSITIONS,
      default: "80% center",
    },
  },
  { _id: false }
);

const typographySchema = new mongoose.Schema(
  {
    fontFamily: { type: String, enum: ["inter", "playfair", "cormorant"], default: "inter" },
    headline: {
      type: new mongoose.Schema(
        {
          sizeDesktop: { type: String, enum: ["md", "lg", "xl", "2xl"], default: "xl" },
          sizeMobile: { type: String, enum: ["sm", "md", "lg", "xl"], default: "lg" },
          weight: { type: String, enum: ["normal", "medium", "semibold", "bold"], default: "normal" },
          lineHeight: { type: String, enum: ["tight", "snug", "normal", "relaxed"], default: "tight" },
          letterSpacing: { type: String, enum: ["tight", "normal", "wide"], default: "tight" },
          transform: { type: String, enum: ["none", "uppercase", "capitalize"], default: "none" },
        },
        { _id: false }
      ),
      default: () => ({
        sizeDesktop: "xl",
        sizeMobile: "lg",
        weight: "normal",
        lineHeight: "tight",
        letterSpacing: "tight",
        transform: "none",
      }),
    },
    description: {
      type: new mongoose.Schema(
        {
          sizeDesktop: { type: String, enum: ["sm", "md", "lg"], default: "md" },
          sizeMobile: { type: String, enum: ["xs", "sm", "md"], default: "sm" },
          lineHeight: { type: String, enum: ["normal", "relaxed", "loose"], default: "relaxed" },
        },
        { _id: false }
      ),
      default: () => ({ sizeDesktop: "md", sizeMobile: "sm", lineHeight: "relaxed" }),
    },
    eyebrow: {
      type: new mongoose.Schema(
        {
          size: { type: String, enum: ["xs", "sm"], default: "xs" },
          letterSpacing: { type: String, enum: ["normal", "wide", "widest"], default: "widest" },
          transform: { type: String, enum: ["none", "uppercase", "capitalize"], default: "uppercase" },
        },
        { _id: false }
      ),
      default: () => ({ size: "xs", letterSpacing: "widest", transform: "uppercase" }),
    },
  },
  { _id: false }
);

const colorsSchema = new mongoose.Schema(
  {
    sectionBg: { type: String, default: "#FAF9F7", trim: true },
    eyebrow: { type: String, default: "#C8A06B", trim: true },
    headline: { type: String, default: "#111827", trim: true },
    description: { type: String, default: "#4B5563", trim: true },
    featureTitle: { type: String, default: "#111827", trim: true },
    featureIcon: { type: String, default: "#000000", trim: true },
  },
  { _id: false }
);

const buttonStyleSchema = new mongoose.Schema(
  {
    bg: { type: String, default: "", trim: true },
    text: { type: String, default: "", trim: true },
    border: { type: String, default: "", trim: true },
    borderWidth: { type: Number, default: 1, min: 0, max: 6 },
    borderStyle: { type: String, enum: ["none", "solid", "dashed", "dotted"], default: "solid" },
    hoverBg: { type: String, default: "", trim: true },
    hoverText: { type: String, default: "", trim: true },
  },
  { _id: false }
);

const buttonsSchema = new mongoose.Schema(
  {
    primary: {
      type: buttonStyleSchema,
      default: () => ({
        bg: "#111827",
        text: "#FFFFFF",
        border: "#111827",
        borderWidth: 1,
        borderStyle: "solid",
        hoverBg: "#1F2937",
        hoverText: "#FFFFFF",
      }),
    },
    secondary: {
      type: buttonStyleSchema,
      default: () => ({
        bg: "#FFFFFF00",
        text: "#1F2937",
        border: "#D1D5DB",
        borderWidth: 1,
        borderStyle: "solid",
        hoverBg: "#FFFFFF",
        hoverText: "#111827",
      }),
    },
    size: { type: String, enum: ["sm", "md", "lg"], default: "md" },
    radius: { type: String, enum: ["none", "sm", "md", "lg", "full"], default: "md" },
    gap: { type: Number, default: 16, min: 0, max: 48 },
  },
  { _id: false }
);

const spacingSchema = new mongoose.Schema(
  {
    minHeightDesktop: { type: Number, default: 80, min: 40, max: 100 },
    minHeightMobile: { type: Number, default: 80, min: 40, max: 100 },
    contentWidth: { type: Number, default: 100, min: 40, max: 100 },
    contentMaxWidth: { type: Number, default: 750, min: 320, max: 1200 },
    paddingYDesktop: { type: Number, default: 96, min: 16, max: 200 },
    paddingYMobile: { type: Number, default: 64, min: 16, max: 160 },
    paddingTopDesktop: { type: Number, default: 96, min: 0, max: 300 },
    paddingBottomDesktop: { type: Number, default: 96, min: 0, max: 300 },
    paddingTopTablet: { type: Number, default: 80, min: 0, max: 300 },
    paddingBottomTablet: { type: Number, default: 80, min: 0, max: 300 },
    paddingTopMobile: { type: Number, default: 64, min: 0, max: 300 },
    paddingBottomMobile: { type: Number, default: 64, min: 0, max: 300 },
    contentGap: { type: Number, default: 24, min: 8, max: 64 },
  },
  { _id: false }
);

const animationSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    preset: { type: String, enum: ["none", "fade", "slideUp", "zoom"], default: "slideUp" },
    durationMs: { type: Number, default: 650, min: 100, max: 1500 },
    staggerMs: { type: Number, default: 120, min: 0, max: 300 },
  },
  { _id: false }
);

const overlaySchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    opacity: { type: Number, default: 0.85, min: 0, max: 1 },
    color: { type: String, default: "#FAF9F7", trim: true },
  },
  { _id: false }
);

const positionViewportSchema = new mongoose.Schema(
  {
    horizontal: { type: String, enum: ["left", "center", "right", "custom"], default: "left" },
    vertical: { type: String, enum: ["top", "center", "bottom", "custom"], default: "center" },
    offsetX: { type: Number, default: 0, min: -35, max: 35 },
    offsetY: { type: Number, default: 0, min: -35, max: 35 },
    edgePaddingX: { type: Number, default: 0, min: 0, max: 160 },
  },
  { _id: false }
);

const layoutSchema = new mongoose.Schema(
  {
    textAlign: { type: String, enum: ["left", "center", "right"], default: "left" },
    verticalAlign: { type: String, enum: ["top", "center", "bottom"], default: "center" },
    position: {
      type: new mongoose.Schema(
        {
          desktop: {
            type: positionViewportSchema,
            default: () => ({
              horizontal: "left",
              vertical: "center",
              offsetX: 0,
              offsetY: 0,
              edgePaddingX: 0,
            }),
          },
          mobile: {
            type: positionViewportSchema,
            default: () => ({
              horizontal: "left",
              vertical: "center",
              offsetX: 0,
              offsetY: 0,
              edgePaddingX: 0,
            }),
          },
        },
        { _id: false }
      ),
      default: () => ({
        desktop: { horizontal: "left", vertical: "center", offsetX: 0, offsetY: 0, edgePaddingX: 0 },
        mobile: { horizontal: "left", vertical: "center", offsetX: 0, offsetY: 0, edgePaddingX: 0 },
      }),
    },
  },
  { _id: false }
);

const visibilitySchema = new mongoose.Schema(
  {
    showEyebrow: { type: Boolean, default: true },
    showSecondaryCta: { type: Boolean, default: true },
    showFeatures: { type: Boolean, default: true },
  },
  { _id: false }
);

const howItWorksStepSchema = new mongoose.Schema(
  {
    title: { type: String, default: "", trim: true },
    description: { type: String, default: "", trim: true },
    icon: { type: String, default: "Sparkles", trim: true },
    imageUrl: { type: String, default: "", trim: true },
    order: { type: Number, default: 0 },
    enabled: { type: Boolean, default: true },
  },
  { _id: false }
);

const howItWorksVideoSchema = new mongoose.Schema(
  {
    url: { type: String, default: "", trim: true },
    publicId: { type: String, default: "", trim: true },
    posterUrl: { type: String, default: "", trim: true },
    autoplay: { type: Boolean, default: false },
    muted: { type: Boolean, default: true },
    loop: { type: Boolean, default: true },
    controls: { type: Boolean, default: true },
  },
  { _id: false }
);

export const DEFAULT_HOW_IT_WORKS_STEPS = [
  {
    title: "Scan",
    description: "Use your phone to scan the tag inside the shell charm.",
    icon: "ScanLine",
    imageUrl: "",
    order: 1,
    enabled: true,
  },
  {
    title: "Discover",
    description: "Get a new quote, message, or daily inspiration.",
    icon: "SunMedium",
    imageUrl: "",
    order: 2,
    enabled: true,
  },
  {
    title: "Save",
    description: "Save your favorites and write reflections that matter.",
    icon: "Bookmark",
    imageUrl: "",
    order: 3,
    enabled: true,
  },
  {
    title: "Inspire",
    description: "Share inspiration or send a message to someone special.",
    icon: "Send",
    imageUrl: "",
    order: 4,
    enabled: true,
  },
];

const howItWorksSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    mode: { type: String, enum: ["steps", "video"], default: "steps" },
    heading: { type: String, default: "How It Works", trim: true },
    subheading: {
      type: String,
      default: "Four simple steps to daily inspiration.",
      trim: true,
    },
    steps: {
      type: [howItWorksStepSchema],
      default: () => DEFAULT_HOW_IT_WORKS_STEPS,
    },
    video: {
      type: howItWorksVideoSchema,
      default: () => ({
        url: "",
        publicId: "",
        posterUrl: "",
        autoplay: false,
        muted: true,
        loop: true,
        controls: true,
      }),
    },
  },
  { _id: false }
);

export const DEFAULT_HOW_IT_WORKS_PAGE_STEPS = [
  {
    title: "Choose Your Shell",
    description: "Pick the shell that feels most like you.",
    icon: "Sparkles",
    imageUrl: "/how-it-works/shell.webp",
    bgColor: "#F2EBDD",
    iconColor: "#182235",
    order: 1,
    enabled: true,
  },
  {
    title: "Make It Meaningful",
    description: "Add a personal message or enjoy daily inspiration.",
    icon: "Heart",
    imageUrl: "/how-it-works/message2.webp",
    bgColor: "#F2EBDD",
    iconColor: "#182235",
    order: 2,
    enabled: true,
  },
  {
    title: "Scan & Discover",
    description: "Reveal inspiration, save favorites, and reflect anytime you need it.",
    icon: "ScanLine",
    imageUrl: "/how-it-works/scan.webp",
    bgColor: "#F2EBDD",
    iconColor: "#182235",
    order: 3,
    enabled: true,
  },
];

const howItWorksPageStepSchema = new mongoose.Schema(
  {
    title: { type: String, default: "", trim: true },
    description: { type: String, default: "", trim: true },
    icon: { type: String, default: "Sparkles", trim: true },
    imageUrl: { type: String, default: "", trim: true },
    bgColor: { type: String, default: "#F2EBDD", trim: true },
    iconColor: { type: String, default: "#182235", trim: true },
    order: { type: Number, default: 0 },
    enabled: { type: Boolean, default: true },
  },
  { _id: false }
);

const howItWorksPageSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    eyebrow: { type: String, default: "", trim: true },
    heading: { type: String, default: "How It Works", trim: true },
    subheading: {
      type: String,
      default: "Three simple steps to carry inspiration with you, always.",
      trim: true,
    },
    cta: {
      type: new mongoose.Schema(
        {
          enabled: { type: Boolean, default: true },
          label: { type: String, default: "Explore Our Collection", trim: true },
          href: { type: String, default: "/shop", trim: true },
        },
        { _id: false }
      ),
      default: () => ({
        enabled: true,
        label: "Explore Our Collection",
        href: "/shop",
      }),
    },
    steps: {
      type: [howItWorksPageStepSchema],
      default: () => DEFAULT_HOW_IT_WORKS_PAGE_STEPS,
    },
    layout: {
      type: new mongoose.Schema(
        {
          maxWidth: { type: Number, default: 1600, min: 800, max: 1800 },
          paddingYDesktop: { type: Number, default: 48, min: 0, max: 200 },
          paddingYMobile: { type: Number, default: 48, min: 0, max: 160 },
          stepGap: { type: Number, default: 48, min: 12, max: 96 },
          showConnectors: { type: Boolean, default: true },
          showHeartDivider: { type: Boolean, default: true },
          imageSizeDesktop: { type: Number, default: 320, min: 140, max: 440 },
          imageSizeMobile: { type: Number, default: 240, min: 120, max: 340 },
        },
        { _id: false }
      ),
      default: () => ({
        maxWidth: 1600,
        paddingYDesktop: 48,
        paddingYMobile: 48,
        stepGap: 48,
        showConnectors: true,
        showHeartDivider: true,
        imageSizeDesktop: 320,
        imageSizeMobile: 240,
      }),
    },
    typography: {
      type: new mongoose.Schema(
        {
          fontFamily: { type: String, enum: ["inter", "playfair", "cormorant"], default: "inter" },
          headingSizeDesktop: { type: String, enum: ["md", "lg", "xl", "2xl"], default: "xl" },
          headingSizeMobile: { type: String, enum: ["sm", "md", "lg", "xl"], default: "lg" },
          headingWeight: { type: String, enum: ["normal", "medium", "semibold", "bold"], default: "normal" },
        },
        { _id: false }
      ),
      default: () => ({
        fontFamily: "inter",
        headingSizeDesktop: "xl",
        headingSizeMobile: "lg",
        headingWeight: "normal",
      }),
    },
    colors: {
      type: new mongoose.Schema(
        {
          pageBg: { type: String, default: "#F8F6F2", trim: true },
          heading: { type: String, default: "#182235", trim: true },
          subheading: { type: String, default: "#737373", trim: true },
          stepNumberBg: { type: String, default: "#F2EBDD", trim: true },
          stepNumberText: { type: String, default: "#1D2433", trim: true },
          stepTitle: { type: String, default: "#182235", trim: true },
          stepDescription: { type: String, default: "#6D6D6D", trim: true },
          divider: { type: String, default: "#ECE6DA", trim: true },
          accent: { type: String, default: "#C9A86A", trim: true },
          ctaBg: { type: String, default: "#0D1B33", trim: true },
          ctaText: { type: String, default: "#FFFFFF", trim: true },
        },
        { _id: false }
      ),
      default: () => ({
        pageBg: "#F8F6F2",
        heading: "#182235",
        subheading: "#737373",
        stepNumberBg: "#F2EBDD",
        stepNumberText: "#1D2433",
        stepTitle: "#182235",
        stepDescription: "#6D6D6D",
        divider: "#ECE6DA",
        accent: "#C9A86A",
        ctaBg: "#0D1B33",
        ctaText: "#FFFFFF",
      }),
    },
  },
  { _id: false }
);

const shopHeroSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: true },
    imageUrl: { type: String, default: "", trim: true },
    publicId: { type: String, default: "", trim: true },
    mediaType: { type: String, enum: ["image", "video"], default: "image" },
    desktopMedia: {
      type: mediaAssetSchema,
      default: () => ({ url: "", publicId: "", posterUrl: "", alt: "", objectFit: "cover", objectPosition: "center" }),
    },
    mobileMedia: {
      type: mediaAssetSchema,
      default: () => ({ url: "", publicId: "", posterUrl: "", alt: "", objectFit: "cover", objectPosition: "center" }),
    },
    videoUrl: { type: String, default: "", trim: true },
    posterUrl: { type: String, default: "", trim: true },
    videoPlayback: {
      type: new mongoose.Schema(
        {
          autoplay: { type: Boolean, default: false },
          muted: { type: Boolean, default: true },
          loop: { type: Boolean, default: true },
          controls: { type: Boolean, default: true },
        },
        { _id: false }
      ),
      default: () => ({ autoplay: false, muted: true, loop: true, controls: true }),
    },
    headline: { type: String, default: "", trim: true },
    description: { type: String, default: "", trim: true },
    cta: {
      type: new mongoose.Schema(
        {
          enabled: { type: Boolean, default: false },
          label: { type: String, default: "", trim: true },
          href: { type: String, default: "/shop", trim: true },
        },
        { _id: false }
      ),
      default: () => ({ enabled: false, label: "", href: "/shop" }),
    },
    overlay: {
      type: overlaySchema,
      default: () => ({ enabled: false, opacity: 0.4, color: "#000000" }),
    },
    contentAlign: {
      type: String,
      enum: ["left", "center", "right"],
      default: "left",
    },
    verticalAlign: {
      type: String,
      enum: ["top", "center", "bottom"],
      default: "center",
    },
    typography: {
      type: new mongoose.Schema(
        {
          fontFamily: { type: String, enum: ["inter", "playfair", "cormorant"], default: "inter" },
          headlineSizeDesktop: { type: String, enum: ["sm", "md", "lg", "xl"], default: "lg" },
          headlineSizeMobile: { type: String, enum: ["xs", "sm", "md", "lg"], default: "md" },
          headlineWeight: { type: String, enum: ["normal", "medium", "semibold", "bold"], default: "semibold" },
          headlineLineHeight: { type: String, enum: ["tight", "snug", "normal", "relaxed"], default: "tight" },
          descriptionSizeDesktop: { type: String, enum: ["xs", "sm", "md", "lg"], default: "sm" },
          descriptionSizeMobile: { type: String, enum: ["xs", "sm", "md"], default: "xs" },
          descriptionLineHeight: { type: String, enum: ["normal", "relaxed", "loose"], default: "relaxed" },
        },
        { _id: false }
      ),
      default: () => ({
        fontFamily: "inter",
        headlineSizeDesktop: "lg",
        headlineSizeMobile: "md",
        headlineWeight: "semibold",
        headlineLineHeight: "tight",
        descriptionSizeDesktop: "sm",
        descriptionSizeMobile: "xs",
        descriptionLineHeight: "relaxed",
      }),
    },
    colors: {
      type: new mongoose.Schema(
        {
          sectionBg: { type: String, default: "#2E2A24", trim: true },
          headline: { type: String, default: "#FFFFFF", trim: true },
          description: { type: String, default: "#F3F4F6", trim: true },
          ctaBg: { type: String, default: "#FFFFFF", trim: true },
          ctaText: { type: String, default: "#111827", trim: true },
          ctaBorder: { type: String, default: "#FFFFFF", trim: true },
        },
        { _id: false }
      ),
      default: () => ({
        sectionBg: "#2E2A24",
        headline: "#FFFFFF",
        description: "#F3F4F6",
        ctaBg: "#FFFFFF",
        ctaText: "#111827",
        ctaBorder: "#FFFFFF",
      }),
    },
    layout: {
      type: new mongoose.Schema(
        {
          heightDesktop: { type: Number, default: 240, min: 140, max: 600 },
          heightTablet: { type: Number, default: 224, min: 140, max: 520 },
          heightMobile: { type: Number, default: 208, min: 120, max: 480 },
          contentMaxWidth: { type: Number, default: 640, min: 280, max: 1200 },
          paddingYDesktop: { type: Number, default: 32, min: 0, max: 160 },
          paddingYMobile: { type: Number, default: 24, min: 0, max: 120 },
        },
        { _id: false }
      ),
      default: () => ({
        heightDesktop: 240,
        heightTablet: 224,
        heightMobile: 208,
        contentMaxWidth: 640,
        paddingYDesktop: 32,
        paddingYMobile: 24,
      }),
    },
  },
  { _id: false }
);

const heroFeatureSchema = new mongoose.Schema(
  {
    icon: { type: String, default: "Sparkles", trim: true },
    title: { type: String, default: "", trim: true },
    description: { type: String, default: "", trim: true },
    returnPolicy: {
      type: new mongoose.Schema(
        {
          title: { type: String, default: DEFAULT_RETURN_POLICY.title, trim: true },
          intro: { type: String, default: DEFAULT_RETURN_POLICY.intro, trim: true },
          sections: {
            type: [
              new mongoose.Schema(
                {
                  heading: { type: String, required: true, trim: true },
                  paragraphs: { type: [String], default: [] },
                },
                { _id: false }
              ),
            ],
            default: () => DEFAULT_RETURN_POLICY.sections,
          },
        },
        { _id: false }
      ),
      default: () => DEFAULT_RETURN_POLICY,
    },

    enabled: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
  },
  { _id: false }
);

const heroSectionSchema = new mongoose.Schema(
  {
    // Singleton key — ensures only ONE hero config exists.
    key: { type: String, default: "homepage-hero", unique: true, index: true },

    eyebrow: { type: String, default: "ONE SCAN. A BETTER YOU.", trim: true },
    title: { type: String, default: "Carry inspiration. Share what matters.", trim: true },
    description: {
      type: String,
      default:
        "A meaningful shell charm with a surprise inside. Scan to discover daily inspiration, heartfelt messages, and moments that stay with you.",
      trim: true,
    },

    primaryCta: { type: heroCtaSchema, default: () => ({ label: "Shop Collection", href: "/shop" }) },
    secondaryCta: { type: heroCtaSchema, default: () => ({ label: "How It Works", href: "/how-it-works" }) },

    heroImage: {
      type: heroImageSchema,
      default: () => ({ url: "/hero/hero-bg.png", publicId: "", alt: "" }),
    },

    mediaType: { type: String, enum: ["image", "video"], default: "image" },
    desktopMedia: {
      type: mediaAssetSchema,
      default: () => ({ url: "", publicId: "", posterUrl: "", alt: "" }),
    },
    mobileMedia: {
      type: mediaAssetSchema,
      default: () => ({ url: "", publicId: "", posterUrl: "", alt: "" }),
    },
    overlay: {
      type: overlaySchema,
      default: () => ({ enabled: true, opacity: 0.85, color: "#FAF9F7" }),
    },
    layout: {
      type: layoutSchema,
      default: () => ({ textAlign: "left", verticalAlign: "center" }),
    },
    visibility: {
      type: visibilitySchema,
      default: () => ({ showEyebrow: true, showSecondaryCta: true, showFeatures: true }),
    },
    typography: {
      type: typographySchema,
      default: () => ({}),
    },
    colors: {
      type: colorsSchema,
      default: () => ({}),
    },
    buttons: {
      type: buttonsSchema,
      default: () => ({}),
    },
    spacing: {
      type: spacingSchema,
      default: () => ({}),
    },
    animation: {
      type: animationSchema,
      default: () => ({}),
    },

    // Phase C3: Isolated draft & publishing metadata (never exposed by public GET /hero)
    draft: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    hasUnpublishedChanges: {
      type: Boolean,
      default: false,
    },
    draftUpdatedAt: {
      type: Date,
      default: null,
    },
    publishedAt: {
      type: Date,
      default: null,
    },
    version: {
      type: Number,
      default: 1,
    },

    howItWorks: {
      type: howItWorksSchema,
      default: () => ({
        enabled: true,
        mode: "steps",
        heading: "How It Works",
        subheading: "Four simple steps to daily inspiration.",
        steps: DEFAULT_HOW_IT_WORKS_STEPS,
        video: {
          url: "",
          publicId: "",
          posterUrl: "",
          autoplay: false,
          muted: true,
          loop: true,
          controls: true,
        },
      }),
    },

    features: {
      type: [heroFeatureSchema],
      default: () => [
        { icon: "Gift", title: "Gift a Personal Message", description: "", enabled: true, order: 1 },
        { icon: "Sun", title: "Discover Daily Inspiration", description: "", enabled: true, order: 2 },
        { icon: "Heart", title: "Keep What Matters", description: "", enabled: true, order: 3 },
      ],
    },

    shopHero: {
      type: shopHeroSchema,
      default: () => ({}),
    },

    // Phase 4B: Isolated Shop Banner Draft & Publish workflow
    shopHeroDraft: { type: shopHeroSchema, default: null },
    shopHeroHasUnpublishedChanges: { type: Boolean, default: false },
    shopHeroDraftUpdatedAt: { type: Date, default: null },
    shopHeroPublishedAt: { type: Date, default: null },
    shopHeroVersion: { type: Number, default: 1 },

    announcementBanner: {
      type: new mongoose.Schema(
        {
          isEnabled: { type: Boolean, default: true },
          backgroundColor: { type: String, default: "#000000", trim: true },
          textColor: { type: String, default: "#ffffff", trim: true },
          isDismissible: { type: Boolean, default: true },
          rotationSpeed: { type: Number, default: 5, min: 2, max: 30 },
          messages: {
            type: [
              new mongoose.Schema(
                {
                  text: { type: String, required: true, trim: true },
                  icon: { type: String, default: "Sparkles", trim: true },
                  linkUrl: { type: String, default: "", trim: true },
                  returnPolicy: {
      type: new mongoose.Schema(
        {
          title: { type: String, default: DEFAULT_RETURN_POLICY.title, trim: true },
          intro: { type: String, default: DEFAULT_RETURN_POLICY.intro, trim: true },
          sections: {
            type: [
              new mongoose.Schema(
                {
                  heading: { type: String, required: true, trim: true },
                  paragraphs: { type: [String], default: [] },
                },
                { _id: false }
              ),
            ],
            default: () => DEFAULT_RETURN_POLICY.sections,
          },
        },
        { _id: false }
      ),
      default: () => DEFAULT_RETURN_POLICY,
    },

    enabled: { type: Boolean, default: true },
                },
                { _id: true }
              ),
            ],
            default: () => [
              { text: "FREE SHIPPING ON ORDERS OVER $50", icon: "Truck", linkUrl: "/shop", enabled: true },
              { text: "GET 10% OFF YOUR FIRST ORDER", icon: "Gift", linkUrl: "/shop", enabled: true },
              { text: "24/7 CUSTOMER SUPPORT", icon: "Clock", linkUrl: "/how-it-works", enabled: true },
            ],
          },
          // Legacy fields for backward compatibility
          text: { type: String, default: "FREE SHIPPING ON ORDERS OVER $50", trim: true },
          linkUrl: { type: String, default: "", trim: true },
        },
        { _id: false }
      ),
      default: () => ({
        isEnabled: true,
        backgroundColor: "#000000",
        textColor: "#ffffff",
        isDismissible: true,
        rotationSpeed: 5,
        messages: [
          { text: "FREE SHIPPING ON ORDERS OVER $50", icon: "Truck", linkUrl: "/shop", enabled: true },
          { text: "GET 10% OFF YOUR FIRST ORDER", icon: "Gift", linkUrl: "/shop", enabled: true },
          { text: "24/7 CUSTOMER SUPPORT", icon: "Clock", linkUrl: "/how-it-works", enabled: true },
        ],
        text: "FREE SHIPPING ON ORDERS OVER $50",
        linkUrl: "",
      }),
    },

    returnPolicy: {
      type: new mongoose.Schema(
        {
          title: { type: String, default: DEFAULT_RETURN_POLICY.title, trim: true },
          intro: { type: String, default: DEFAULT_RETURN_POLICY.intro, trim: true },
          sections: {
            type: [
              new mongoose.Schema(
                {
                  heading: { type: String, required: true, trim: true },
                  paragraphs: { type: [String], default: [] },
                },
                { _id: false }
              ),
            ],
            default: () => DEFAULT_RETURN_POLICY.sections,
          },
        },
        { _id: false }
      ),
      default: () => DEFAULT_RETURN_POLICY,
    },

    enabled: { type: Boolean, default: true },

    // Legacy fields retained for the frozen legacy admin page
    subtitle: { type: String, default: "" },
    buttonText: { type: String, default: "" },
    secondaryButtonText: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    isActive: { type: Boolean, default: true },
    steps: {
      type: [
        {
          title: { type: String, default: "" },
          description: { type: String, default: "" },
          icon: { type: String, default: "Sparkles" },
          bgColor: { type: String, default: "bg-blue-100" },
          iconColor: { type: String, default: "text-blue-600" },
        },
      ],
      default: [],
    },

    // Phase 3A: Isolated How It Works Draft & Publish workflow
    howItWorksDraft: { type: howItWorksSchema, default: null },
    howItWorksHasUnpublishedChanges: { type: Boolean, default: false },
    howItWorksDraftUpdatedAt: { type: Date, default: null },
    howItWorksPublishedAt: { type: Date, default: null },
    howItWorksVersion: { type: Number, default: 1 },

    // Independent Dedicated /how-it-works Page CMS (completely isolated from Homepage howItWorks)
    howItWorksPage: { type: howItWorksPageSchema, default: () => ({}) },
    howItWorksPageDraft: { type: howItWorksPageSchema, default: null },
    howItWorksPageHasUnpublishedChanges: { type: Boolean, default: false },
    howItWorksPageDraftUpdatedAt: { type: Date, default: null },
    howItWorksPagePublishedAt: { type: Date, default: null },
    howItWorksPageVersion: { type: Number, default: 1 },

    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

const Hero = mongoose.model("Hero", heroSectionSchema);
export default Hero;
