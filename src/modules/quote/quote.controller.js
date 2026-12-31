import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import httpStatus from "../../constants/httpStatus.js";
import quoteService from "./quote.service.js";
import Category from "../category/category.model.js";

const createQuote = catchAsync(async (req, res) => {
  const image = req.file || null;
  
  console.log("Request body:", req.body);
  console.log("Image file:", req.file);

  const result = await quoteService.createQuote(req.body, image);

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Quote created successfully",
    data: result,
  });
});

const getAllQuotes = catchAsync(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const search = req.query.search || "";
  const category = req.query.category || "all";
  const isActive =
    req.query.isActive !== undefined ? req.query.isActive === "true" : undefined;
  const allowReuse =
    req.query.allowReuse !== undefined ? req.query.allowReuse === "true" : undefined;

  const result = await quoteService.getAllQuotes({
    page,
    limit,
    search,
    category,
    isActive,
    allowReuse,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Quotes fetched successfully",
    meta: result.meta,
    data: result.data,
  });
});

const getQuoteById = catchAsync(async (req, res) => {
  const result = await quoteService.getQuoteById(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Quote fetched successfully",
    data: result,
  });
});

const getPublicQuoteById = catchAsync(async (req, res) => {
  const result = await quoteService.getPublicQuoteById(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Public quote fetched successfully",
    data: result,
  });
});

const getExploreQuotes = catchAsync(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 12;
  const search = req.query.search || "";
  const category = req.query.category || null;
  const sort = req.query.sort || "newest";

  const result = await quoteService.getExploreQuotes({
    page,
    limit,
    search,
    category,
    sort,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Explore quotes fetched successfully",
    meta: result.meta,
    data: result.data,
  });
});

const updateQuote = catchAsync(async (req, res) => {
  const image = req.file || null;

  const result = await quoteService.updateQuote(req.params.id, req.body, image);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Quote updated successfully",
    data: result,
  });
});

const deleteQuote = catchAsync(async (req, res) => {
  await quoteService.deleteQuote(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Quote deleted successfully",
    data: null,
  });
});

const toggleQuoteActive = catchAsync(async (req, res) => {
  const result = await quoteService.toggleQuoteActive(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `Quote ${result.isActive ? "activated" : "deactivated"} successfully`,
    data: result,
  });
});

const toggleQuoteHero = catchAsync(async (req, res) => {
  const result = await quoteService.toggleQuoteHero(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: `Quote ${result.isHero ? "marked as Hero Quote" : "removed from Hero Quotes"} successfully`,
    data: result,
  });
});

// Get random quote by category
const getRandomQuote = catchAsync(async (req, res) => {
  const category = req.query.category || "random";
  const user = req.user;
  const isSubscriber = Boolean(
    user?.isPremium ||
    user?.subscriptionTier === "subscriber" ||
    user?.role === "admin" ||
    user?.role === "moderator"
  );

  const freePool = ["inspiration", "inspire"];
  const isFreeCategory = !category || category === "random" || freePool.includes(category.toLowerCase());

  let queryCategory;
  if (isSubscriber) {
    queryCategory = category === "random" ? null : category;
  } else {
    if (!isFreeCategory) {
      // Check if requested category is premium
      const categoryDoc = await Category.findOne({
        $or: [
          { slug: category.toLowerCase() },
          { name: new RegExp(`^${category}$`, "i") },
        ],
      });
      if (categoryDoc?.isPremium || !freePool.includes(category.toLowerCase())) {
        return sendResponse(res, {
          statusCode: httpStatus.FORBIDDEN,
          success: false,
          message: "This category requires a premium subscription",
          data: null,
        });
      }
    }
    queryCategory = freePool;
  }

  const result = await quoteService.getRandomQuote(queryCategory);

  if (!result) {
    const fallbackCategory = isSubscriber ? null : freePool;
    const fallbackResult = await quoteService.getRandomQuote(fallbackCategory);

    if (!fallbackResult) {
      return sendResponse(res, {
        statusCode: httpStatus.NOT_FOUND,
        success: false,
        message: "No quotes found",
        data: null,
      });
    }

    return sendResponse(res, {
      statusCode: httpStatus.OK,
      success: true,
      data: {
        _id: fallbackResult._id,
        text: fallbackResult.text,
        category: fallbackResult.category,
        author: fallbackResult.author || "MyInspireTag",
        description: fallbackResult.description || null,
        image: fallbackResult.image || null,
        theme: fallbackResult.theme || null,
        editorData: fallbackResult.editorData || null,
        renderedImages: fallbackResult.renderedImages || null,
        allowReuse:
          typeof fallbackResult.allowReuse === "boolean"
            ? fallbackResult.allowReuse
            : true,
      },
    });
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    data: {
      _id: result._id,
      text: result.text,
      category: result.category,
      author: result.author || "MyInspireTag",
      description: result.description || null,
      image: result.image || null,
      theme: result.theme || null,
      editorData: result.editorData || null,
      renderedImages: result.renderedImages || null,
      allowReuse:
        typeof result.allowReuse === "boolean" ? result.allowReuse : true,
    },
  });
});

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