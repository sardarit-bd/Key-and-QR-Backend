import Hero, {
  DEFAULT_HOW_IT_WORKS_STEPS,
  DEFAULT_HOW_IT_WORKS_PAGE_STEPS,
} from "./hero.model.js";
import { normalizeReturnPolicy } from "./returnPolicy.defaults.js";

const HERO_KEY = "homepage-hero";

const toPlain = (val) => (val && typeof val.toObject === "function" ? val.toObject() : val || {});

const DEFAULT_HOW_IT_WORKS = {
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
};

/**
 * Get the singleton hero document, creating it (with defaults) on first access.
 * The DB is the source of truth; defaults only seed the very first document.
 */
const HERO_CONFIG_FIELDS = [
  "eyebrow",
  "title",
  "description",
  "primaryCta",
  "secondaryCta",
  "heroImage",
  "mediaType",
  "desktopMedia",
  "mobileMedia",
  "overlay",
  "layout",
  "visibility",
  "typography",
  "colors",
  "buttons",
  "spacing",
  "animation",
  "features",
  "enabled",
];

const extractHeroSnapshot = (doc) => {
  const plain = toPlain(doc);
  const snap = {};
  for (const key of HERO_CONFIG_FIELDS) {
    if (plain[key] !== undefined) {
      snap[key] = plain[key];
    }
  }
  return snap;
};

const mergeHeroConfig = (base, patch) => {
  const merged = { ...toPlain(base), ...patch };
  const nestedKeys = [
    "primaryCta",
    "secondaryCta",
    "heroImage",
    "desktopMedia",
    "mobileMedia",
    "overlay",
    "layout",
    "visibility",
    "colors",
    "spacing",
    "animation",
  ];
  for (const k of nestedKeys) {
    if (patch[k] && typeof patch[k] === "object") {
      merged[k] = { ...toPlain(base?.[k]), ...patch[k] };
    }
  }
  if (patch.typography && typeof patch.typography === "object") {
    const prevTypo = toPlain(base?.typography);
    merged.typography = {
      ...prevTypo,
      ...patch.typography,
      ...(patch.typography.headline
        ? { headline: { ...toPlain(prevTypo.headline), ...patch.typography.headline } }
        : {}),
      ...(patch.typography.description
        ? { description: { ...toPlain(prevTypo.description), ...patch.typography.description } }
        : {}),
      ...(patch.typography.eyebrow
        ? { eyebrow: { ...toPlain(prevTypo.eyebrow), ...patch.typography.eyebrow } }
        : {}),
    };
  }
  if (patch.layout && typeof patch.layout === "object") {
    const prevLayout = toPlain(base?.layout);
    const prevPos = toPlain(prevLayout.position);
    const patchPos = patch.layout.position;
    merged.layout = {
      ...prevLayout,
      ...patch.layout,
      ...(patchPos && typeof patchPos === "object"
        ? {
            position: {
              ...prevPos,
              ...patchPos,
              ...(patchPos.desktop
                ? { desktop: { ...toPlain(prevPos.desktop), ...patchPos.desktop } }
                : {}),
              ...(patchPos.mobile
                ? { mobile: { ...toPlain(prevPos.mobile), ...patchPos.mobile } }
                : {}),
            },
          }
        : {}),
    };
  }
  if (patch.buttons && typeof patch.buttons === "object") {
    const prevBtns = toPlain(base?.buttons);
    merged.buttons = {
      ...prevBtns,
      ...patch.buttons,
      ...(patch.buttons.primary
        ? { primary: { ...toPlain(prevBtns.primary), ...patch.buttons.primary } }
        : {}),
      ...(patch.buttons.secondary
        ? { secondary: { ...toPlain(prevBtns.secondary), ...patch.buttons.secondary } }
        : {}),
    };
  }
  return merged;
};

const getHero = async () => {
  let hero = await Hero.findOne({ key: HERO_KEY })
    .select("-draft -howItWorksDraft -howItWorksPageDraft -shopHeroDraft")
    .populate("updatedBy", "name email");
  if (!hero) {
    hero = await Hero.create({ key: HERO_KEY });
  }
  return hero;
};

const getHeroFull = async () => {
  let hero = await Hero.findOne({ key: HERO_KEY }).populate("updatedBy", "name email");
  if (!hero) {
    hero = await Hero.create({ key: HERO_KEY });
  }
  return hero;
};

const getHeroDraft = async () => {
  const hero = await getHeroFull();
  const published = extractHeroSnapshot(hero);
  const draft = hero.draft && typeof hero.draft === "object" ? { ...published, ...hero.draft } : published;
  return {
    draft,
    published,
    hasUnpublishedChanges: Boolean(hero.hasUnpublishedChanges && hero.draft),
    draftUpdatedAt: hero.draftUpdatedAt || null,
    publishedAt: hero.publishedAt || hero.updatedAt || null,
    version: hero.version || 1,
  };
};

const saveHeroDraft = async (payload, userId, expectedVersion = null) => {
  const existing = await getHeroFull();
  const currentVersion = existing.version || 1;
  if (expectedVersion !== null && expectedVersion !== undefined && Number(expectedVersion) !== currentVersion) {
    const err = new Error("Draft has been modified by another session. Please reload.");
    err.statusCode = 409;
    throw err;
  }

  const base = existing.draft && typeof existing.draft === "object"
    ? { ...extractHeroSnapshot(existing), ...existing.draft }
    : extractHeroSnapshot(existing);
  const nextDraft = mergeHeroConfig(base, payload);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        draft: nextDraft,
        hasUnpublishedChanges: true,
        draftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { version: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.draft || nextDraft,
    published: extractHeroSnapshot(updated || existing),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.draftUpdatedAt || now,
    publishedAt: updated?.publishedAt || existing.publishedAt || null,
    version: updated?.version || currentVersion + 1,
  };
};

const publishHeroDraft = async (userId) => {
  const existing = await getHeroFull();
  const publishedBase = extractHeroSnapshot(existing);
  const toPublish =
    existing.draft && typeof existing.draft === "object"
      ? mergeHeroConfig(publishedBase, existing.draft)
      : publishedBase;
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        ...toPublish,
        draft: null,
        hasUnpublishedChanges: false,
        draftUpdatedAt: null,
        publishedAt: now,
        updatedBy: userId,
      },
      $inc: { version: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  const nextPublished = extractHeroSnapshot(updated || toPublish);
  return {
    draft: nextPublished,
    published: nextPublished,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.publishedAt || now,
    version: updated?.version || (existing.version || 1) + 1,
  };
};

const resetHeroDraftToPublished = async (userId) => {
  const existing = await getHeroFull();
  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        draft: null,
        hasUnpublishedChanges: false,
        draftUpdatedAt: null,
        updatedBy: userId,
      },
      $inc: { version: 1 },
    },
    { returnDocument: "after" }
  ).populate("updatedBy", "name email");

  const published = extractHeroSnapshot(updated || existing);
  return {
    draft: published,
    published,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.publishedAt || existing.publishedAt || null,
    version: updated?.version || (existing.version || 1) + 1,
  };
};

const resetHeroDraftToSystemDefaults = async (userId) => {
  const existing = await getHeroFull();
  const freshDefaults = extractHeroSnapshot(new Hero({ key: HERO_KEY }));
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        draft: freshDefaults,
        hasUnpublishedChanges: true,
        draftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { version: 1 },
    },
    { returnDocument: "after" }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.draft || freshDefaults,
    published: extractHeroSnapshot(updated || existing),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.draftUpdatedAt || now,
    publishedAt: updated?.publishedAt || existing.publishedAt || null,
    version: updated?.version || (existing.version || 1) + 1,
  };
};

/**
 * Upsert-style update for the singleton hero record.
 * Falls back to creating the record if it doesn't exist yet.
 */
const updateHero = async (payload, userId) => {
  const existing = await Hero.findOne({ key: HERO_KEY });

  if (!existing) {
    return Hero.create({ key: HERO_KEY, ...payload, updatedBy: userId });
  }

  const merged = { ...payload, updatedBy: userId };
  const nestedKeys = [
    "primaryCta",
    "secondaryCta",
    "heroImage",
    "desktopMedia",
    "mobileMedia",
    "overlay",
    "layout",
    "visibility",
    "colors",
    "spacing",
    "animation",
  ];
  for (const k of nestedKeys) {
    if (payload[k] && typeof payload[k] === "object") {
      merged[k] = { ...toPlain(existing[k]), ...payload[k] };
    }
  }
  if (payload.typography && typeof payload.typography === "object") {
    const prevTypo = toPlain(existing.typography);
    merged.typography = {
      ...prevTypo,
      ...payload.typography,
      ...(payload.typography.headline
        ? { headline: { ...toPlain(prevTypo.headline), ...payload.typography.headline } }
        : {}),
      ...(payload.typography.description
        ? { description: { ...toPlain(prevTypo.description), ...payload.typography.description } }
        : {}),
      ...(payload.typography.eyebrow
        ? { eyebrow: { ...toPlain(prevTypo.eyebrow), ...payload.typography.eyebrow } }
        : {}),
    };
  }
  if (payload.buttons && typeof payload.buttons === "object") {
    const prevBtns = toPlain(existing.buttons);
    merged.buttons = {
      ...prevBtns,
      ...payload.buttons,
      ...(payload.buttons.primary
        ? { primary: { ...toPlain(prevBtns.primary), ...payload.buttons.primary } }
        : {}),
      ...(payload.buttons.secondary
        ? { secondary: { ...toPlain(prevBtns.secondary), ...payload.buttons.secondary } }
        : {}),
    };
  }

  return Hero.findByIdAndUpdate(existing._id, merged, {
    returnDocument: "after",
    runValidators: true,
  }).populate("updatedBy", "name email");
};

/**
 * Get the Shop Hero data from the singleton hero document.
 */
const getShopHero = async () => {
  const hero = await getHero();
  const current = toPlain(hero.shopHero);
  return {
    imageUrl: current.imageUrl ?? hero.imageUrl ?? "",
    publicId: current.publicId ?? "",
    mediaType: current.mediaType || "image",
    desktopMedia: current.desktopMedia || { url: "", publicId: "", posterUrl: "", alt: "" },
    mobileMedia: current.mobileMedia || { url: "", publicId: "", posterUrl: "", alt: "" },
    videoUrl: current.videoUrl || "",
    posterUrl: current.posterUrl || "",
    headline: current.headline || "",
    description: current.description || "",
    cta: current.cta || { enabled: false, label: "", href: "/shop" },
    overlay: current.overlay || { enabled: false, opacity: 0.4, color: "#000000" },
    contentAlign: current.contentAlign || "left",
    verticalAlign: current.verticalAlign || "center",
  };
};

/**
 * Update the Shop Hero data on the singleton hero document (partial-update safe).
 */
const updateShopHero = async (payload, userId) => {
  const existing = await getHero();
  const prev = toPlain(existing.shopHero);

  const nextShopHero = {
    ...prev,
    ...payload,
    ...(payload.desktopMedia ? { desktopMedia: { ...toPlain(prev.desktopMedia), ...payload.desktopMedia } } : {}),
    ...(payload.mobileMedia ? { mobileMedia: { ...toPlain(prev.mobileMedia), ...payload.mobileMedia } } : {}),
    ...(payload.cta ? { cta: { ...toPlain(prev.cta), ...payload.cta } } : {}),
    ...(payload.overlay ? { overlay: { ...toPlain(prev.overlay), ...payload.overlay } } : {}),
  };

  const updateDoc = {
    shopHero: nextShopHero,
    updatedBy: userId,
  };
  if (payload.imageUrl !== undefined) {
    updateDoc.imageUrl = payload.imageUrl || "";
  }

  return Hero.findByIdAndUpdate(existing._id, updateDoc, {
    returnDocument: "after",
    runValidators: true,
  }).populate("updatedBy", "name email");
};

/**
 * Get the How It Works configuration from the singleton hero document.
 */
const getHowItWorks = async () => {
  const hero = await getHero();
  const current = toPlain(hero.howItWorks);
  const steps =
    Array.isArray(current.steps) && current.steps.length > 0
      ? current.steps
      : DEFAULT_HOW_IT_WORKS.steps;

  return {
    enabled: current.enabled !== undefined ? current.enabled : DEFAULT_HOW_IT_WORKS.enabled,
    mode: current.mode || DEFAULT_HOW_IT_WORKS.mode,
    heading: current.heading !== undefined ? current.heading : DEFAULT_HOW_IT_WORKS.heading,
    subheading:
      current.subheading !== undefined ? current.subheading : DEFAULT_HOW_IT_WORKS.subheading,
    steps,
    video: { ...DEFAULT_HOW_IT_WORKS.video, ...toPlain(current.video) },
    updatedAt: hero.updatedAt || new Date().toISOString(),
  };
};

/**
 * Update the How It Works configuration on the singleton hero document without
 * overwriting Hero or Shop Banner fields.
 */
const updateHowItWorks = async (payload, userId) => {
  const existing = await getHero();
  const prev = toPlain(existing.howItWorks);

  const nextHowItWorks = {
    ...DEFAULT_HOW_IT_WORKS,
    ...prev,
    ...payload,
    video: {
      ...DEFAULT_HOW_IT_WORKS.video,
      ...toPlain(prev.video),
      ...(payload.video || {}),
    },
  };

  const updated = await Hero.findByIdAndUpdate(
    existing._id,
    {
      howItWorks: nextHowItWorks,
      updatedBy: userId,
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    ...toPlain(updated?.howItWorks),
    updatedAt: updated?.updatedAt || new Date().toISOString(),
  };
};

/**
 * Get the Announcement Banner data from the singleton hero document.
 */
const getAnnouncementBanner = async () => {
  const hero = await getHero();
  const banner = hero.announcementBanner;

  if (!banner) {
    return {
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
    };
  }

  // Ensure messages array exists and has at least fallback
  let messages = banner.messages;
  if (!messages || messages.length === 0) {
    if (banner.text) {
      messages = [
        { text: banner.text, icon: "Sparkles", linkUrl: banner.linkUrl || "", enabled: true },
      ];
    } else {
      messages = [
        { text: "FREE SHIPPING ON ORDERS OVER $50", icon: "Truck", linkUrl: "/shop", enabled: true },
        { text: "GET 10% OFF YOUR FIRST ORDER", icon: "Gift", linkUrl: "/shop", enabled: true },
        { text: "24/7 CUSTOMER SUPPORT", icon: "Clock", linkUrl: "/how-it-works", enabled: true },
      ];
    }
  }

  return {
    isEnabled: banner.isEnabled !== undefined ? banner.isEnabled : true,
    backgroundColor: banner.backgroundColor || "#000000",
    textColor: banner.textColor || "#ffffff",
    isDismissible: banner.isDismissible !== undefined ? banner.isDismissible : true,
    rotationSpeed: banner.rotationSpeed || 5,
    messages,
    text: banner.text || (messages[0]?.text ?? "FREE SHIPPING ON ORDERS OVER $50"),
    linkUrl: banner.linkUrl || (messages[0]?.linkUrl ?? ""),
    updatedAt: hero.updatedAt || new Date().toISOString(),
  };
};

/**
 * Update the Announcement Banner data on the singleton hero document.
 */
const updateAnnouncementBanner = async (payload, userId) => {
  const existing = await getHero();

  let formattedMessages = [];
  if (Array.isArray(payload.messages) && payload.messages.length > 0) {
    formattedMessages = payload.messages
      .filter((m) => m && m.text && m.text.trim())
      .map((m) => ({
        text: m.text.trim(),
        icon: m.icon ? m.icon.trim() : "Sparkles",
        linkUrl: m.linkUrl ? m.linkUrl.trim() : "",
        enabled: m.enabled !== undefined ? Boolean(m.enabled) : true,
      }));
  }

  if (formattedMessages.length === 0 && payload.text && payload.text.trim()) {
    formattedMessages = [
      {
        text: payload.text.trim(),
        icon: "Sparkles",
        linkUrl: payload.linkUrl ? payload.linkUrl.trim() : "",
        enabled: true,
      },
    ];
  }

  const primaryText = formattedMessages[0]?.text || payload.text || "FREE SHIPPING ON ORDERS OVER $50";
  const primaryLink = formattedMessages[0]?.linkUrl || payload.linkUrl || "";

  return Hero.findByIdAndUpdate(
    existing._id,
    {
      announcementBanner: {
        isEnabled: payload.isEnabled !== undefined ? payload.isEnabled : true,
        backgroundColor: payload.backgroundColor || "#000000",
        textColor: payload.textColor || "#ffffff",
        isDismissible: payload.isDismissible !== undefined ? payload.isDismissible : true,
        rotationSpeed: Number(payload.rotationSpeed) || 5,
        messages: formattedMessages.length > 0 ? formattedMessages : [
          { text: primaryText, icon: "Truck", linkUrl: primaryLink, enabled: true },
        ],
        text: primaryText,
        linkUrl: primaryLink,
      },
      updatedBy: userId,
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");
};

/**
 * Get the Return & Refund Policy from the singleton hero document.
 */
const getReturnPolicy = async () => {
  const hero = await getHero();
  const normalized = normalizeReturnPolicy(hero.returnPolicy);
  return {
    ...normalized,
    updatedAt: hero.updatedAt || new Date().toISOString(),
  };
};

/**
 * Update the Return & Refund Policy on the singleton hero document.
 */
const updateReturnPolicy = async (payload, userId) => {
  const existing = await getHero();
  const normalized = normalizeReturnPolicy(payload);

  const updated = await Hero.findByIdAndUpdate(
    existing._id,
    {
      returnPolicy: normalized,
      updatedBy: userId,
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    ...normalizeReturnPolicy(updated?.returnPolicy),
    updatedAt: updated?.updatedAt || new Date().toISOString(),
  };
};

const normalizeHowItWorksSnapshot = (raw) => {
  const plain = toPlain(raw);
  return {
    enabled: plain.enabled !== undefined ? Boolean(plain.enabled) : DEFAULT_HOW_IT_WORKS.enabled,
    mode: plain.mode === "video" ? "video" : "steps",
    heading: plain.heading !== undefined ? plain.heading : DEFAULT_HOW_IT_WORKS.heading,
    subheading: plain.subheading !== undefined ? plain.subheading : DEFAULT_HOW_IT_WORKS.subheading,
    steps:
      Array.isArray(plain.steps) && plain.steps.length > 0
        ? plain.steps.map((s, idx) => ({
            title: s.title || "",
            description: s.description || "",
            icon: s.icon || "Sparkles",
            imageUrl: s.imageUrl || "",
            order: s.order !== undefined ? Number(s.order) : idx + 1,
            enabled: s.enabled !== undefined ? Boolean(s.enabled) : true,
          }))
        : DEFAULT_HOW_IT_WORKS.steps,
    video: {
      ...DEFAULT_HOW_IT_WORKS.video,
      ...toPlain(plain.video),
    },
  };
};

const mergeHowItWorksConfig = (base, patch) => {
  const prev = normalizeHowItWorksSnapshot(base);
  const next = {
    ...prev,
    ...patch,
    ...(patch?.video && typeof patch.video === "object"
      ? { video: { ...prev.video, ...patch.video } }
      : {}),
  };
  return normalizeHowItWorksSnapshot(next);
};

const getHowItWorksDraft = async () => {
  const hero = await getHeroFull();
  const published = normalizeHowItWorksSnapshot(hero.howItWorks);
  const draft =
    hero.howItWorksDraft && typeof hero.howItWorksDraft === "object"
      ? mergeHowItWorksConfig(published, hero.howItWorksDraft)
      : published;

  return {
    draft,
    published,
    hasUnpublishedChanges: Boolean(hero.howItWorksHasUnpublishedChanges && hero.howItWorksDraft),
    draftUpdatedAt: hero.howItWorksDraftUpdatedAt || null,
    publishedAt: hero.howItWorksPublishedAt || hero.updatedAt || null,
    version: hero.howItWorksVersion || 1,
  };
};

const saveHowItWorksDraft = async (payload, userId, expectedVersion = null) => {
  const existing = await getHeroFull();
  const currentVersion = existing.howItWorksVersion || 1;
  if (
    expectedVersion !== null &&
    expectedVersion !== undefined &&
    Number(expectedVersion) !== currentVersion
  ) {
    const err = new Error("How It Works draft has been modified by another session. Please reload.");
    err.statusCode = 409;
    throw err;
  }

  const published = normalizeHowItWorksSnapshot(existing.howItWorks);
  const base =
    existing.howItWorksDraft && typeof existing.howItWorksDraft === "object"
      ? mergeHowItWorksConfig(published, existing.howItWorksDraft)
      : published;
  const nextDraft = mergeHowItWorksConfig(base, payload);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksDraft: nextDraft,
        howItWorksHasUnpublishedChanges: true,
        howItWorksDraftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { howItWorksVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.howItWorksDraft ? normalizeHowItWorksSnapshot(updated.howItWorksDraft) : nextDraft,
    published: normalizeHowItWorksSnapshot(updated?.howItWorks || existing.howItWorks),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.howItWorksDraftUpdatedAt || now,
    publishedAt: updated?.howItWorksPublishedAt || existing.howItWorksPublishedAt || null,
    version: updated?.howItWorksVersion || currentVersion + 1,
  };
};

const publishHowItWorksDraft = async (userId) => {
  const existing = await getHeroFull();
  const publishedBase = normalizeHowItWorksSnapshot(existing.howItWorks);
  const toPublish =
    existing.howItWorksDraft && typeof existing.howItWorksDraft === "object"
      ? mergeHowItWorksConfig(publishedBase, existing.howItWorksDraft)
      : publishedBase;
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorks: toPublish,
        howItWorksDraft: null,
        howItWorksHasUnpublishedChanges: false,
        howItWorksDraftUpdatedAt: null,
        howItWorksPublishedAt: now,
        updatedBy: userId,
      },
      $inc: { howItWorksVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  const nextPublished = normalizeHowItWorksSnapshot(updated?.howItWorks || toPublish);
  return {
    draft: nextPublished,
    published: nextPublished,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.howItWorksPublishedAt || now,
    version: updated?.howItWorksVersion || (existing.howItWorksVersion || 1) + 1,
  };
};

const resetHowItWorksDraftToPublished = async (userId) => {
  const existing = await getHeroFull();
  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksDraft: null,
        howItWorksHasUnpublishedChanges: false,
        howItWorksDraftUpdatedAt: null,
        updatedBy: userId,
      },
      $inc: { howItWorksVersion: 1 },
    },
    { returnDocument: "after" }
  ).populate("updatedBy", "name email");

  const published = normalizeHowItWorksSnapshot(updated?.howItWorks || existing.howItWorks);
  return {
    draft: published,
    published,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.howItWorksPublishedAt || existing.howItWorksPublishedAt || null,
    version: updated?.howItWorksVersion || (existing.howItWorksVersion || 1) + 1,
  };
};

const resetHowItWorksDraftToSystemDefaults = async (userId) => {
  const existing = await getHeroFull();
  const freshDefaults = normalizeHowItWorksSnapshot(DEFAULT_HOW_IT_WORKS);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksDraft: freshDefaults,
        howItWorksHasUnpublishedChanges: true,
        howItWorksDraftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { howItWorksVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.howItWorksDraft ? normalizeHowItWorksSnapshot(updated.howItWorksDraft) : freshDefaults,
    published: normalizeHowItWorksSnapshot(updated?.howItWorks || existing.howItWorks),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.howItWorksDraftUpdatedAt || now,
    publishedAt: updated?.howItWorksPublishedAt || existing.howItWorksPublishedAt || null,
    version: updated?.howItWorksVersion || (existing.howItWorksVersion || 1) + 1,
  };
};

const DEFAULT_HOW_IT_WORKS_PAGE = {
  enabled: true,
  eyebrow: "",
  heading: "How It Works",
  subheading: "Three simple steps to carry inspiration with you, always.",
  cta: { enabled: true, label: "Explore Our Collection", href: "/shop" },
  steps: DEFAULT_HOW_IT_WORKS_PAGE_STEPS,
  layout: {
    maxWidth: 1600,
    paddingYDesktop: 48,
    paddingYMobile: 48,
    stepGap: 48,
    showConnectors: true,
    showHeartDivider: true,
    imageSizeDesktop: 320,
    imageSizeMobile: 240,
  },
  typography: {
    fontFamily: "inter",
    headingSizeDesktop: "xl",
    headingSizeMobile: "lg",
    headingWeight: "normal",
  },
  colors: {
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
  },
};

const normalizeHowItWorksPageSnapshot = (raw) => {
  const plain = toPlain(raw);
  return {
    enabled: plain.enabled !== undefined ? Boolean(plain.enabled) : true,
    eyebrow: plain.eyebrow !== undefined ? plain.eyebrow : "",
    heading: plain.heading !== undefined ? plain.heading : DEFAULT_HOW_IT_WORKS_PAGE.heading,
    subheading: plain.subheading !== undefined ? plain.subheading : DEFAULT_HOW_IT_WORKS_PAGE.subheading,
    cta: { ...DEFAULT_HOW_IT_WORKS_PAGE.cta, ...toPlain(plain.cta) },
    steps:
      Array.isArray(plain.steps) && plain.steps.length > 0
        ? plain.steps.map((s, idx) => ({
            title: s.title || "",
            description: s.description || "",
            icon: s.icon || "Sparkles",
            imageUrl: s.imageUrl || "",
            bgColor: s.bgColor || "#F2EBDD",
            iconColor: s.iconColor || "#182235",
            order: s.order !== undefined ? Number(s.order) : idx + 1,
            enabled: s.enabled !== undefined ? Boolean(s.enabled) : true,
          }))
        : DEFAULT_HOW_IT_WORKS_PAGE.steps,
    layout: { ...DEFAULT_HOW_IT_WORKS_PAGE.layout, ...toPlain(plain.layout) },
    typography: { ...DEFAULT_HOW_IT_WORKS_PAGE.typography, ...toPlain(plain.typography) },
    colors: { ...DEFAULT_HOW_IT_WORKS_PAGE.colors, ...toPlain(plain.colors) },
  };
};

const mergeHowItWorksPageConfig = (base, patch) => {
  const prev = normalizeHowItWorksPageSnapshot(base);
  const next = {
    ...prev,
    ...patch,
    ...(patch?.cta ? { cta: { ...prev.cta, ...patch.cta } } : {}),
    ...(patch?.layout ? { layout: { ...prev.layout, ...patch.layout } } : {}),
    ...(patch?.typography ? { typography: { ...prev.typography, ...patch.typography } } : {}),
    ...(patch?.colors ? { colors: { ...prev.colors, ...patch.colors } } : {}),
  };
  return normalizeHowItWorksPageSnapshot(next);
};

const getHowItWorksPage = async () => {
  const hero = await getHero();
  return normalizeHowItWorksPageSnapshot(hero.howItWorksPage);
};

const getHowItWorksPageDraft = async () => {
  const hero = await getHeroFull();
  const published = normalizeHowItWorksPageSnapshot(hero.howItWorksPage);
  const draft =
    hero.howItWorksPageDraft && typeof hero.howItWorksPageDraft === "object"
      ? mergeHowItWorksPageConfig(published, hero.howItWorksPageDraft)
      : published;

  return {
    draft,
    published,
    hasUnpublishedChanges: Boolean(hero.howItWorksPageHasUnpublishedChanges && hero.howItWorksPageDraft),
    draftUpdatedAt: hero.howItWorksPageDraftUpdatedAt || null,
    publishedAt: hero.howItWorksPagePublishedAt || hero.updatedAt || null,
    version: hero.howItWorksPageVersion || 1,
  };
};

const saveHowItWorksPageDraft = async (payload, userId, expectedVersion = null) => {
  const existing = await getHeroFull();
  const currentVersion = existing.howItWorksPageVersion || 1;
  if (
    expectedVersion !== null &&
    expectedVersion !== undefined &&
    Number(expectedVersion) !== currentVersion
  ) {
    const err = new Error("Dedicated How It Works page draft was modified in another session. Please reload.");
    err.statusCode = 409;
    throw err;
  }

  const published = normalizeHowItWorksPageSnapshot(existing.howItWorksPage);
  const base =
    existing.howItWorksPageDraft && typeof existing.howItWorksPageDraft === "object"
      ? mergeHowItWorksPageConfig(published, existing.howItWorksPageDraft)
      : published;
  const nextDraft = mergeHowItWorksPageConfig(base, payload);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksPageDraft: nextDraft,
        howItWorksPageHasUnpublishedChanges: true,
        howItWorksPageDraftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { howItWorksPageVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.howItWorksPageDraft
      ? normalizeHowItWorksPageSnapshot(updated.howItWorksPageDraft)
      : nextDraft,
    published: normalizeHowItWorksPageSnapshot(updated?.howItWorksPage || existing.howItWorksPage),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.howItWorksPageDraftUpdatedAt || now,
    publishedAt: updated?.howItWorksPagePublishedAt || existing.howItWorksPagePublishedAt || null,
    version: updated?.howItWorksPageVersion || currentVersion + 1,
  };
};

const publishHowItWorksPageDraft = async (userId) => {
  const existing = await getHeroFull();
  const publishedBase = normalizeHowItWorksPageSnapshot(existing.howItWorksPage);
  const toPublish =
    existing.howItWorksPageDraft && typeof existing.howItWorksPageDraft === "object"
      ? mergeHowItWorksPageConfig(publishedBase, existing.howItWorksPageDraft)
      : publishedBase;
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksPage: toPublish,
        howItWorksPageDraft: null,
        howItWorksPageHasUnpublishedChanges: false,
        howItWorksPageDraftUpdatedAt: null,
        howItWorksPagePublishedAt: now,
        updatedBy: userId,
      },
      $inc: { howItWorksPageVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  const nextPublished = normalizeHowItWorksPageSnapshot(updated?.howItWorksPage || toPublish);
  return {
    draft: nextPublished,
    published: nextPublished,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.howItWorksPagePublishedAt || now,
    version: updated?.howItWorksPageVersion || (existing.howItWorksPageVersion || 1) + 1,
  };
};

const resetHowItWorksPageDraftToPublished = async (userId) => {
  const existing = await getHeroFull();
  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksPageDraft: null,
        howItWorksPageHasUnpublishedChanges: false,
        howItWorksPageDraftUpdatedAt: null,
        updatedBy: userId,
      },
      $inc: { howItWorksPageVersion: 1 },
    },
    { returnDocument: "after" }
  ).populate("updatedBy", "name email");

  const published = normalizeHowItWorksPageSnapshot(updated?.howItWorksPage || existing.howItWorksPage);
  return {
    draft: published,
    published,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.howItWorksPagePublishedAt || existing.howItWorksPagePublishedAt || null,
    version: updated?.howItWorksPageVersion || (existing.howItWorksPageVersion || 1) + 1,
  };
};

const resetHowItWorksPageDraftToSystemDefaults = async (userId) => {
  const existing = await getHeroFull();
  const freshDefaults = normalizeHowItWorksPageSnapshot(DEFAULT_HOW_IT_WORKS_PAGE);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        howItWorksPageDraft: freshDefaults,
        howItWorksPageHasUnpublishedChanges: true,
        howItWorksPageDraftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { howItWorksPageVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.howItWorksPageDraft
      ? normalizeHowItWorksPageSnapshot(updated.howItWorksPageDraft)
      : freshDefaults,
    published: normalizeHowItWorksPageSnapshot(updated?.howItWorksPage || existing.howItWorksPage),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.howItWorksPageDraftUpdatedAt || now,
    publishedAt: updated?.howItWorksPagePublishedAt || existing.howItWorksPagePublishedAt || null,
    version: updated?.howItWorksPageVersion || (existing.howItWorksPageVersion || 1) + 1,
  };
};

const DEFAULT_SHOP_HERO = {
  enabled: true,
  imageUrl: "",
  publicId: "",
  mediaType: "image",
  desktopMedia: { url: "", publicId: "", posterUrl: "", alt: "", objectFit: "cover", objectPosition: "center" },
  mobileMedia: { url: "", publicId: "", posterUrl: "", alt: "", objectFit: "cover", objectPosition: "center" },
  videoUrl: "",
  posterUrl: "",
  videoPlayback: { autoplay: false, muted: true, loop: true, controls: true },
  headline: "",
  description: "",
  cta: { enabled: false, label: "", href: "/shop" },
  overlay: { enabled: false, opacity: 0.4, color: "#000000" },
  contentAlign: "left",
  verticalAlign: "center",
  typography: {
    fontFamily: "inter",
    headlineSizeDesktop: "lg",
    headlineSizeMobile: "md",
    headlineWeight: "semibold",
    headlineLineHeight: "tight",
    descriptionSizeDesktop: "sm",
    descriptionSizeMobile: "xs",
    descriptionLineHeight: "relaxed",
  },
  colors: {
    sectionBg: "#2E2A24",
    headline: "#FFFFFF",
    description: "#F3F4F6",
    ctaBg: "#FFFFFF",
    ctaText: "#111827",
    ctaBorder: "#FFFFFF",
  },
  layout: {
    heightDesktop: 240,
    heightTablet: 224,
    heightMobile: 208,
    contentMaxWidth: 640,
    paddingYDesktop: 32,
    paddingYMobile: 24,
  },
};

const normalizeShopHeroSnapshot = (raw, legacyFallbackImageUrl = "") => {
  const plain = toPlain(raw);
  const imageUrl = plain.imageUrl || legacyFallbackImageUrl || "";
  const publicId = plain.publicId || "";
  const rawDesktop = toPlain(plain.desktopMedia);
  const desktopMedia = {
    ...DEFAULT_SHOP_HERO.desktopMedia,
    ...rawDesktop,
    url: rawDesktop.url || imageUrl,
    publicId: rawDesktop.publicId || publicId,
  };
  return {
    enabled: plain.enabled !== undefined ? Boolean(plain.enabled) : true,
    imageUrl,
    publicId,
    mediaType: plain.mediaType === "video" ? "video" : "image",
    desktopMedia,
    mobileMedia: { ...DEFAULT_SHOP_HERO.mobileMedia, ...toPlain(plain.mobileMedia) },
    videoUrl: plain.videoUrl || "",
    posterUrl: plain.posterUrl || "",
    videoPlayback: { ...DEFAULT_SHOP_HERO.videoPlayback, ...toPlain(plain.videoPlayback) },
    headline: plain.headline || "",
    description: plain.description || "",
    cta: { ...DEFAULT_SHOP_HERO.cta, ...toPlain(plain.cta) },
    overlay: { ...DEFAULT_SHOP_HERO.overlay, ...toPlain(plain.overlay) },
    contentAlign: plain.contentAlign || "left",
    verticalAlign: plain.verticalAlign || "center",
    typography: { ...DEFAULT_SHOP_HERO.typography, ...toPlain(plain.typography) },
    colors: { ...DEFAULT_SHOP_HERO.colors, ...toPlain(plain.colors) },
    layout: { ...DEFAULT_SHOP_HERO.layout, ...toPlain(plain.layout) },
  };
};

const mergeShopHeroConfig = (base, patch) => {
  const prev = normalizeShopHeroSnapshot(base);
  const next = {
    ...prev,
    ...patch,
    ...(patch?.desktopMedia ? { desktopMedia: { ...prev.desktopMedia, ...patch.desktopMedia } } : {}),
    ...(patch?.mobileMedia ? { mobileMedia: { ...prev.mobileMedia, ...patch.mobileMedia } } : {}),
    ...(patch?.videoPlayback ? { videoPlayback: { ...prev.videoPlayback, ...patch.videoPlayback } } : {}),
    ...(patch?.cta ? { cta: { ...prev.cta, ...patch.cta } } : {}),
    ...(patch?.overlay ? { overlay: { ...prev.overlay, ...patch.overlay } } : {}),
    ...(patch?.typography ? { typography: { ...prev.typography, ...patch.typography } } : {}),
    ...(patch?.colors ? { colors: { ...prev.colors, ...patch.colors } } : {}),
    ...(patch?.layout ? { layout: { ...prev.layout, ...patch.layout } } : {}),
  };
  return normalizeShopHeroSnapshot(next);
};

const getShopHeroDraft = async () => {
  const hero = await getHeroFull();
  const published = normalizeShopHeroSnapshot(hero.shopHero, hero.imageUrl || "");
  const draft =
    hero.shopHeroDraft && typeof hero.shopHeroDraft === "object"
      ? mergeShopHeroConfig(published, hero.shopHeroDraft)
      : published;

  return {
    draft,
    published,
    hasUnpublishedChanges: Boolean(hero.shopHeroHasUnpublishedChanges && hero.shopHeroDraft),
    draftUpdatedAt: hero.shopHeroDraftUpdatedAt || null,
    publishedAt: hero.shopHeroPublishedAt || hero.updatedAt || null,
    version: hero.shopHeroVersion || 1,
  };
};

const saveShopHeroDraft = async (payload, userId, expectedVersion = null) => {
  const existing = await getHeroFull();
  const currentVersion = existing.shopHeroVersion || 1;
  if (
    expectedVersion !== null &&
    expectedVersion !== undefined &&
    Number(expectedVersion) !== currentVersion
  ) {
    const err = new Error("Shop Banner draft has been modified by another session. Please reload.");
    err.statusCode = 409;
    throw err;
  }

  const published = normalizeShopHeroSnapshot(existing.shopHero, existing.imageUrl || "");
  const base =
    existing.shopHeroDraft && typeof existing.shopHeroDraft === "object"
      ? mergeShopHeroConfig(published, existing.shopHeroDraft)
      : published;
  const nextDraft = mergeShopHeroConfig(base, payload);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        shopHeroDraft: nextDraft,
        shopHeroHasUnpublishedChanges: true,
        shopHeroDraftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { shopHeroVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.shopHeroDraft ? normalizeShopHeroSnapshot(updated.shopHeroDraft) : nextDraft,
    published: normalizeShopHeroSnapshot(updated?.shopHero || existing.shopHero, existing.imageUrl || ""),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.shopHeroDraftUpdatedAt || now,
    publishedAt: updated?.shopHeroPublishedAt || existing.shopHeroPublishedAt || null,
    version: updated?.shopHeroVersion || currentVersion + 1,
  };
};

const publishShopHeroDraft = async (userId) => {
  const existing = await getHeroFull();
  const publishedBase = normalizeShopHeroSnapshot(existing.shopHero, existing.imageUrl || "");
  const toPublish =
    existing.shopHeroDraft && typeof existing.shopHeroDraft === "object"
      ? mergeShopHeroConfig(publishedBase, existing.shopHeroDraft)
      : publishedBase;
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        shopHero: toPublish,
        imageUrl: toPublish.imageUrl || toPublish.desktopMedia?.url || "",
        shopHeroDraft: null,
        shopHeroHasUnpublishedChanges: false,
        shopHeroDraftUpdatedAt: null,
        shopHeroPublishedAt: now,
        updatedBy: userId,
      },
      $inc: { shopHeroVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  const nextPublished = normalizeShopHeroSnapshot(updated?.shopHero || toPublish);
  return {
    draft: nextPublished,
    published: nextPublished,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.shopHeroPublishedAt || now,
    version: updated?.shopHeroVersion || (existing.shopHeroVersion || 1) + 1,
  };
};

const resetShopHeroDraftToPublished = async (userId) => {
  const existing = await getHeroFull();
  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        shopHeroDraft: null,
        shopHeroHasUnpublishedChanges: false,
        shopHeroDraftUpdatedAt: null,
        updatedBy: userId,
      },
      $inc: { shopHeroVersion: 1 },
    },
    { returnDocument: "after" }
  ).populate("updatedBy", "name email");

  const published = normalizeShopHeroSnapshot(updated?.shopHero || existing.shopHero, existing.imageUrl || "");
  return {
    draft: published,
    published,
    hasUnpublishedChanges: false,
    draftUpdatedAt: null,
    publishedAt: updated?.shopHeroPublishedAt || existing.shopHeroPublishedAt || null,
    version: updated?.shopHeroVersion || (existing.shopHeroVersion || 1) + 1,
  };
};

const resetShopHeroDraftToSystemDefaults = async (userId) => {
  const existing = await getHeroFull();
  const freshDefaults = normalizeShopHeroSnapshot(DEFAULT_SHOP_HERO);
  const now = new Date();

  const updated = await Hero.findOneAndUpdate(
    { _id: existing._id },
    {
      $set: {
        shopHeroDraft: freshDefaults,
        shopHeroHasUnpublishedChanges: true,
        shopHeroDraftUpdatedAt: now,
        updatedBy: userId,
      },
      $inc: { shopHeroVersion: 1 },
    },
    { returnDocument: "after", runValidators: true }
  ).populate("updatedBy", "name email");

  return {
    draft: updated?.shopHeroDraft ? normalizeShopHeroSnapshot(updated.shopHeroDraft) : freshDefaults,
    published: normalizeShopHeroSnapshot(updated?.shopHero || existing.shopHero, existing.imageUrl || ""),
    hasUnpublishedChanges: true,
    draftUpdatedAt: updated?.shopHeroDraftUpdatedAt || now,
    publishedAt: updated?.shopHeroPublishedAt || existing.shopHeroPublishedAt || null,
    version: updated?.shopHeroVersion || (existing.shopHeroVersion || 1) + 1,
  };
};

export default {
  getHero,
  updateHero,
  getHeroDraft,
  saveHeroDraft,
  publishHeroDraft,
  resetHeroDraftToPublished,
  resetHeroDraftToSystemDefaults,
  getShopHero,
  updateShopHero,
  getShopHeroDraft,
  saveShopHeroDraft,
  publishShopHeroDraft,
  resetShopHeroDraftToPublished,
  resetShopHeroDraftToSystemDefaults,
  getHowItWorks,
  updateHowItWorks,
  getHowItWorksDraft,
  saveHowItWorksDraft,
  publishHowItWorksDraft,
  resetHowItWorksDraftToPublished,
  resetHowItWorksDraftToSystemDefaults,
  getHowItWorksPage,
  getHowItWorksPageDraft,
  saveHowItWorksPageDraft,
  publishHowItWorksPageDraft,
  resetHowItWorksPageDraftToPublished,
  resetHowItWorksPageDraftToSystemDefaults,
  getAnnouncementBanner,
  updateAnnouncementBanner,
  getReturnPolicy,
  updateReturnPolicy,
};

