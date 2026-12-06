import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import quoteRepository from "./quote.repository.js";
import cloudinary from "../../config/cloudinary.js";

/**
 * Upload image to cloudinary
 */
const uploadImageToCloudinary = async (file) => {
  if (!file) return null;

  const result = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: "quotes" },
      (error, result) => {
        if (error) reject(error);
        else resolve(result);
      }
    );

    stream.end(file.buffer);
  });

  return {
    public_id: result.public_id,
    url: result.secure_url,
  };
};

/**
 * Create Quote
 */
const createQuote = async (payload, imageFile) => {
  let image = null;

  if (imageFile) {
    image = await uploadImageToCloudinary(imageFile);
  }

  const data = {
    ...payload,
    image,
  };

  return quoteRepository.createQuote(data);
};

/**
 * Get all quotes (with filters)
 */
const getAllQuotes = async ({
  page,
  limit,
  search,
  category,
  isActive,
  allowReuse,
  isPersonalGift = false,
}) => {
  return quoteRepository.getAllQuotes({
    page,
    limit,
    search,
    category,
    isActive,
    allowReuse,
    isPersonalGift,
  });
};

/**
 * Get single quote
 */
const getQuoteById = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  return quote;
};

/**
 * Get sanitized public quote by ID (no auth required)
 */
const getPublicQuoteById = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote || quote.isActive === false || quote.isPersonalGift === true || quote.isGift === true) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found or inactive");
  }

  return {
    _id: quote._id,
    text: quote.text || "",
    author: quote.author || "MyInspireTag",
    category: quote.category || "faith",
    description: quote.description || null,
    renderedImages: quote.renderedImages || null,
    image: quote.image?.url || (typeof quote.image === "string" ? quote.image : null),
    theme: quote.theme || null,
    editorData: quote.editorData || null,
  };
};

/**
 * Get sanitized quotes for public/consumer inspiration exploration
 */
const getExploreQuotes = async ({ page = 1, limit = 12, search = "", category = null, sort = "newest" }) => {
  const result = await quoteRepository.getAllQuotes({
    page,
    limit,
    search,
    category,
    isActive: true,
    isPersonalGift: false,
  });

  let quotes = result.data.map((quote) => ({
    _id: quote._id,
    text: quote.text || "",
    author: quote.author || "MyInspireTag",
    category: quote.category || "motivation",
    description: quote.description || null,
    renderedImages: quote.renderedImages || null,
    image: quote.image?.url || (typeof quote.image === "string" ? quote.image : null),
    theme: quote.theme || null,
    editorData: quote.editorData || null,
    allowReuse: quote.allowReuse,
    createdAt: quote.createdAt,
  }));

  if (sort === "oldest") {
    quotes.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  } else if (sort === "alphabetical") {
    quotes.sort((a, b) => (a.text || "").localeCompare(b.text || ""));
  }

  return {
    meta: result.meta,
    data: quotes,
  };
};

/**
 * Update Quote
 */
const updateQuote = async (id, payload, imageFile) => {
  const existingQuote = await quoteRepository.findById(id);

  if (!existingQuote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  let image = existingQuote.image || null;

  const removeImage = payload.removeImage === "true" || payload.removeImage === true;

  delete payload.removeImage;

  if (imageFile) {
    // Case 1: New image uploaded - replace existing
    if (existingQuote.image?.public_id) {
      try {
        await cloudinary.uploader.destroy(existingQuote.image.public_id);
        console.log("✅ Old image deleted from Cloudinary");
      } catch (err) {
        console.error("Failed to delete old image:", err.message);
      }
    }
    image = await uploadImageToCloudinary(imageFile);
    console.log("✅ New image uploaded to Cloudinary");
  }
  else if (removeImage) {
    // Case 2: User wants to remove image (no new image)
    if (existingQuote.image?.public_id) {
      try {
        await cloudinary.uploader.destroy(existingQuote.image.public_id);
        console.log("✅ Image removed from Cloudinary");
      } catch (err) {
        console.error("Failed to delete image:", err.message);
      }
    }
    image = null;
    console.log("✅ Image removed from quote");
  }

  // Clean up payload - allow empty strings for text and author, remove undefined
  const cleanedPayload = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined && value !== null) {
      if (value === "" && key !== "text" && key !== "author") {
        continue;
      }
      cleanedPayload[key] = value;
    }
  }

  const updatedData = {
    ...cleanedPayload,
    image,
  };

  const result = await quoteRepository.updateQuote(id, updatedData);
  console.log("✅ Quote updated successfully:", result._id);

  // Clean up superseded rendered Cloudinary images after successful DB update
  if (payload.renderedImages) {
    const oldDesktopId = existingQuote.renderedImages?.desktop?.publicId;
    const newDesktopId = payload.renderedImages?.desktop?.publicId;
    if (oldDesktopId && oldDesktopId !== newDesktopId) {
      try {
        await cloudinary.uploader.destroy(oldDesktopId);
        console.log("✅ Old rendered desktop image deleted from Cloudinary");
      } catch (err) {
        console.warn("Failed to delete old rendered desktop image:", err.message);
      }
    }

    const oldMobileId = existingQuote.renderedImages?.mobile?.publicId;
    const newMobileId = payload.renderedImages?.mobile?.publicId;
    if (oldMobileId && oldMobileId !== newMobileId) {
      try {
        await cloudinary.uploader.destroy(oldMobileId);
        console.log("✅ Old rendered mobile image deleted from Cloudinary");
      } catch (err) {
        console.warn("Failed to delete old rendered mobile image:", err.message);
      }
    }
  }

  return result;
};

/**  Delete Quote  */
const deleteQuote = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  // delete image if exists
  if (quote.image?.public_id) {
    try {
      await cloudinary.uploader.destroy(quote.image.public_id);
    } catch (err) {
      console.error("Failed to delete image:", err.message);
    }
  }

  // delete rendered images if exist
  if (quote.renderedImages?.desktop?.publicId) {
    try {
      await cloudinary.uploader.destroy(quote.renderedImages.desktop.publicId);
    } catch (err) {
      console.warn("Failed to delete rendered desktop image:", err.message);
    }
  }
  if (quote.renderedImages?.mobile?.publicId) {
    try {
      await cloudinary.uploader.destroy(quote.renderedImages.mobile.publicId);
    } catch (err) {
      console.warn("Failed to delete rendered mobile image:", err.message);
    }
  }

  return quoteRepository.deleteQuote(id);
};

/**
 Toggle active
 */
const toggleQuoteActive = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  return quoteRepository.toggleActive(id);
};

/**
 Toggle hero quote (First Reveal)
 */
const toggleQuoteHero = async (id) => {
  const quote = await quoteRepository.findById(id);

  if (!quote) {
    throw new AppError(httpStatus.NOT_FOUND, "Quote not found");
  }

  return quoteRepository.toggleHero(id);
};

/**
 Get random quote
 */
const getRandomQuote = async (category = null) => {
  return quoteRepository.getRandomQuoteByCategory(category);
};

export default {
  createQuote,
  getAllQuotes,
  getQuoteById,
  getPublicQuoteById,
  getExploreQuotes,
  updateQuote,
  deleteQuote,
  toggleQuoteActive,
  toggleQuoteHero,
  getRandomQuote,
};