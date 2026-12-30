import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import httpStatus from "../../constants/httpStatus.js";
import heroService from "./hero.service.js";

// Public: anyone can read the hero content
const getHeroContent = catchAsync(async (req, res) => {
  const result = await heroService.getHeroContent();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero content fetched successfully",
    data: result,
  });
});

// Admin only: update the hero content (body is validated by middleware)
const updateHeroContent = catchAsync(async (req, res) => {
  const result = await heroService.updateHeroContent(req.body, req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero content updated successfully",
    data: result,
  });
});

// Public: get shop hero image data
const getShopHeroContent = catchAsync(async (req, res) => {
  const result = await heroService.getShopHeroContent();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop hero content fetched successfully",
    data: result,
  });
});

// Admin only: update shop hero image data
const updateShopHeroContent = catchAsync(async (req, res) => {
  const result = await heroService.updateShopHeroContent(req.body, req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop hero image updated successfully",
    data: result,
  });
});

const getShopHeroDraft = catchAsync(async (req, res) => {
  const result = await heroService.getShopHeroDraft();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop banner draft fetched successfully",
    data: result,
  });
});

const saveShopHeroDraft = catchAsync(async (req, res) => {
  const expectedVersion = req.headers["x-hero-version"] ?? req.body?.expectedVersion ?? null;
  const { expectedVersion: _ignored, ...payload } = req.body || {};
  const result = await heroService.saveShopHeroDraft(payload, req.user.userId, expectedVersion);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop banner draft saved successfully",
    data: result,
  });
});

const publishShopHeroDraft = catchAsync(async (req, res) => {
  const result = await heroService.publishShopHeroDraft(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop banner published successfully",
    data: result,
  });
});

const resetShopHeroDraftToPublished = catchAsync(async (req, res) => {
  const result = await heroService.resetShopHeroDraftToPublished(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop banner draft reset to published configuration",
    data: result,
  });
});

const resetShopHeroDraftToSystemDefaults = catchAsync(async (req, res) => {
  const result = await heroService.resetShopHeroDraftToSystemDefaults(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Shop banner draft reset to system defaults",
    data: result,
  });
});

// Public: get announcement banner data
const getAnnouncementBanner = catchAsync(async (req, res) => {
  const result = await heroService.getAnnouncementBanner();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Announcement banner fetched successfully",
    data: result,
  });
});

// Admin only: update announcement banner data
const updateAnnouncementBanner = catchAsync(async (req, res) => {
  const result = await heroService.updateAnnouncementBanner(req.body, req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Announcement banner updated successfully",
    data: result,
  });
});

// Public: get return & refund policy content
const getReturnPolicy = catchAsync(async (req, res) => {
  const result = await heroService.getReturnPolicy();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Return & Refund Policy fetched successfully",
    data: result,
  });
});

// Admin only: update return & refund policy content
const updateReturnPolicy = catchAsync(async (req, res) => {
  const result = await heroService.updateReturnPolicy(req.body, req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Return & Refund Policy updated successfully",
    data: result,
  });
});

// Public: get How It Works content
const getHowItWorks = catchAsync(async (req, res) => {
  const result = await heroService.getHowItWorks();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works content fetched successfully",
    data: result,
  });
});

// Admin only: update How It Works content
const updateHowItWorks = catchAsync(async (req, res) => {
  const result = await heroService.updateHowItWorks(req.body, req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works content updated successfully",
    data: result,
  });
});

// Admin only: get How It Works draft & publishing metadata
const getHowItWorksDraft = catchAsync(async (req, res) => {
  const result = await heroService.getHowItWorksDraft();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works draft fetched successfully",
    data: result,
  });
});

// Admin only: save How It Works draft without modifying published content
const saveHowItWorksDraft = catchAsync(async (req, res) => {
  const expectedVersion = req.headers["x-hero-version"] ?? req.body?.expectedVersion ?? null;
  const { expectedVersion: _ignored, ...payload } = req.body || {};
  const result = await heroService.saveHowItWorksDraft(payload, req.user.userId, expectedVersion);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works draft saved successfully",
    data: result,
  });
});

// Admin only: publish How It Works draft to live
const publishHowItWorksDraft = catchAsync(async (req, res) => {
  const result = await heroService.publishHowItWorksDraft(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works published successfully",
    data: result,
  });
});

// Admin only: reset How It Works draft back to last published configuration
const resetHowItWorksDraftToPublished = catchAsync(async (req, res) => {
  const result = await heroService.resetHowItWorksDraftToPublished(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works draft reset to published configuration",
    data: result,
  });
});

// Admin only: reset How It Works draft to system defaults (does not publish)
const resetHowItWorksDraftToSystemDefaults = catchAsync(async (req, res) => {
  const result = await heroService.resetHowItWorksDraftToSystemDefaults(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "How It Works draft reset to system defaults",
    data: result,
  });
});

// Public: get Dedicated /how-it-works page content (published only)
const getHowItWorksPage = catchAsync(async (req, res) => {
  const result = await heroService.getHowItWorksPage();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dedicated How It Works page content fetched successfully",
    data: result,
  });
});

const getHowItWorksPageDraft = catchAsync(async (req, res) => {
  const result = await heroService.getHowItWorksPageDraft();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dedicated How It Works page draft fetched successfully",
    data: result,
  });
});

const saveHowItWorksPageDraft = catchAsync(async (req, res) => {
  const expectedVersion = req.headers["x-hero-version"] ?? req.body?.expectedVersion ?? null;
  const { expectedVersion: _ignored, ...payload } = req.body || {};
  const result = await heroService.saveHowItWorksPageDraft(payload, req.user.userId, expectedVersion);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dedicated How It Works page draft saved successfully",
    data: result,
  });
});

const publishHowItWorksPageDraft = catchAsync(async (req, res) => {
  const result = await heroService.publishHowItWorksPageDraft(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dedicated How It Works page published successfully",
    data: result,
  });
});

const resetHowItWorksPageDraftToPublished = catchAsync(async (req, res) => {
  const result = await heroService.resetHowItWorksPageDraftToPublished(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dedicated How It Works page draft reset to published configuration",
    data: result,
  });
});

const resetHowItWorksPageDraftToSystemDefaults = catchAsync(async (req, res) => {
  const result = await heroService.resetHowItWorksPageDraftToSystemDefaults(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Dedicated How It Works page draft reset to system defaults",
    data: result,
  });
});

// Admin only: get Hero draft & publishing metadata
const getHeroDraft = catchAsync(async (req, res) => {
  const result = await heroService.getHeroDraft();
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero draft fetched successfully",
    data: result,
  });
});

// Admin only: save Hero draft without modifying published Hero
const saveHeroDraft = catchAsync(async (req, res) => {
  const expectedVersion = req.headers["x-hero-version"] ?? req.body?.expectedVersion ?? null;
  const { expectedVersion: _ignored, ...payload } = req.body || {};
  const result = await heroService.saveHeroDraft(payload, req.user.userId, expectedVersion);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero draft saved successfully",
    data: result,
  });
});

// Admin only: publish current Hero draft to live
const publishHeroDraft = catchAsync(async (req, res) => {
  const result = await heroService.publishHeroDraft(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero published successfully",
    data: result,
  });
});

// Admin only: reset Hero draft back to last published configuration
const resetHeroDraftToPublished = catchAsync(async (req, res) => {
  const result = await heroService.resetHeroDraftToPublished(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero draft reset to published configuration",
    data: result,
  });
});

// Admin only: reset Hero draft to system defaults (does not publish)
const resetHeroDraftToSystemDefaults = catchAsync(async (req, res) => {
  const result = await heroService.resetHeroDraftToSystemDefaults(req.user.userId);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero draft reset to system defaults",
    data: result,
  });
});

export default {
  getHeroContent,
  updateHeroContent,
  getHeroDraft,
  saveHeroDraft,
  publishHeroDraft,
  resetHeroDraftToPublished,
  resetHeroDraftToSystemDefaults,
  getShopHeroContent,
  updateShopHeroContent,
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

