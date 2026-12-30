import AppError from "../../utils/AppError.js";
import httpStatus from "../../constants/httpStatus.js";
import heroRepository from "./hero.repository.js";
import cloudinary from "../../config/cloudinary.js";

const getHeroContent = async () => {
  return await heroRepository.getHero();
};

const updateHeroContent = async (payload, userId) => {
  const current = await heroRepository.getHero();

  // If the hero image is being replaced with a different Cloudinary asset,
  // clean up the old asset (fire-and-forget; never block the save on it).
  const nextImageUrl = payload?.heroImage?.url;
  const currentImage = current?.heroImage;

  if (
    currentImage?.publicId &&
    nextImageUrl &&
    nextImageUrl !== currentImage.url &&
    currentImage.url?.includes("cloudinary.com")
  ) {
    const oldPublicId = currentImage.publicId;
    cloudinary.uploader
      .destroy(oldPublicId)
      .catch(() => {});
  }

  return await heroRepository.updateHero(payload, userId);
};

const getShopHeroContent = async () => {
  return await heroRepository.getShopHero();
};

const updateShopHeroContent = async (payload, userId) => {
  const current = await heroRepository.getShopHero();

  // Clean up old Cloudinary asset if replaced
  const nextImageUrl = payload?.imageUrl;
  const currentImageUrl = current?.imageUrl;
  const currentPublicId = current?.publicId;

  if (
    currentPublicId &&
    nextImageUrl &&
    nextImageUrl !== currentImageUrl &&
    currentImageUrl?.includes("cloudinary.com")
  ) {
    cloudinary.uploader
      .destroy(currentPublicId)
      .catch(() => {});
  }

  return await heroRepository.updateShopHero(payload, userId);
};

const getShopHeroDraft = async () => {
  return await heroRepository.getShopHeroDraft();
};

const saveShopHeroDraft = async (payload, userId, expectedVersion = null) => {
  return await heroRepository.saveShopHeroDraft(payload, userId, expectedVersion);
};

const publishShopHeroDraft = async (userId) => {
  return await heroRepository.publishShopHeroDraft(userId);
};

const resetShopHeroDraftToPublished = async (userId) => {
  return await heroRepository.resetShopHeroDraftToPublished(userId);
};

const resetShopHeroDraftToSystemDefaults = async (userId) => {
  return await heroRepository.resetShopHeroDraftToSystemDefaults(userId);
};

const getAnnouncementBanner = async () => {
  return await heroRepository.getAnnouncementBanner();
 };

const updateAnnouncementBanner = async (payload, userId) => {
  return await heroRepository.updateAnnouncementBanner(payload, userId);
};

const getReturnPolicy = async () => {
  return await heroRepository.getReturnPolicy();
};

const updateReturnPolicy = async (payload, userId) => {
  return await heroRepository.updateReturnPolicy(payload, userId);
};

const getHowItWorks = async () => {
  return await heroRepository.getHowItWorks();
};

const updateHowItWorks = async (payload, userId) => {
  return await heroRepository.updateHowItWorks(payload, userId);
};

const getHowItWorksDraft = async () => {
  return await heroRepository.getHowItWorksDraft();
};

const saveHowItWorksDraft = async (payload, userId, expectedVersion = null) => {
  return await heroRepository.saveHowItWorksDraft(payload, userId, expectedVersion);
};

const publishHowItWorksDraft = async (userId) => {
  return await heroRepository.publishHowItWorksDraft(userId);
};

const resetHowItWorksDraftToPublished = async (userId) => {
  return await heroRepository.resetHowItWorksDraftToPublished(userId);
};

const resetHowItWorksDraftToSystemDefaults = async (userId) => {
  return await heroRepository.resetHowItWorksDraftToSystemDefaults(userId);
};

const getHowItWorksPage = async () => {
  return await heroRepository.getHowItWorksPage();
};

const getHowItWorksPageDraft = async () => {
  return await heroRepository.getHowItWorksPageDraft();
};

const saveHowItWorksPageDraft = async (payload, userId, expectedVersion = null) => {
  return await heroRepository.saveHowItWorksPageDraft(payload, userId, expectedVersion);
};

const publishHowItWorksPageDraft = async (userId) => {
  return await heroRepository.publishHowItWorksPageDraft(userId);
};

const resetHowItWorksPageDraftToPublished = async (userId) => {
  return await heroRepository.resetHowItWorksPageDraftToPublished(userId);
};

const resetHowItWorksPageDraftToSystemDefaults = async (userId) => {
  return await heroRepository.resetHowItWorksPageDraftToSystemDefaults(userId);
};

const getHeroDraft = async () => {
  return await heroRepository.getHeroDraft();
};

const saveHeroDraft = async (payload, userId, expectedVersion = null) => {
  return await heroRepository.saveHeroDraft(payload, userId, expectedVersion);
};

const publishHeroDraft = async (userId) => {
  return await heroRepository.publishHeroDraft(userId);
};

const resetHeroDraftToPublished = async (userId) => {
  return await heroRepository.resetHeroDraftToPublished(userId);
};

const resetHeroDraftToSystemDefaults = async (userId) => {
  return await heroRepository.resetHeroDraftToSystemDefaults(userId);
};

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

