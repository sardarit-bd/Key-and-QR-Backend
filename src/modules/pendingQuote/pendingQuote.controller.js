import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import httpStatus from "../../constants/httpStatus.js";
import pendingQuoteService from "./pendingQuote.service.js";

// User submits a quote
const submitQuote = catchAsync(async (req, res) => {
  const result = await pendingQuoteService.submitQuote(req.user.userId, req.body);
  
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Quote submitted successfully. Awaiting admin approval.",
    data: result,
  });
});

// User's current submission eligibility (cooldown state)
const getSubmissionStatus = catchAsync(async (req, res) => {
  const result = await pendingQuoteService.getSubmissionStatus(req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Submission status fetched successfully",
    data: result,
  });
});

// Admin gets all pending quotes (optionally filtered by type: "community" | "gift" and orderSource)
const getPendingQuotes = catchAsync(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const search = req.query.search || "";
  const status = req.query.status || "";
  const type = req.query.type || "";
  const orderSource = req.query.orderSource || "";

  const result = await pendingQuoteService.getPendingQuotes(
    page,
    limit,
    search,
    status,
    type,
    orderSource
  );
  
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Pending quotes fetched successfully",
    meta: result.meta,
    data: result.data,
  });
});

// Admin assigns an approved paid gift message to a specific physical QR tag
const assignGiftToTag = catchAsync(async (req, res) => {
  const { tagId, tagCode } = req.body || {};
  const result = await pendingQuoteService.assignGiftToTag(req.params.id, { tagId, tagCode });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Gift message assigned to physical QR tag successfully",
    data: result,
  });
});

// Admin approves a quote
const approveQuote = catchAsync(async (req, res) => {
  const { adminNote } = req.body;
  const result = await pendingQuoteService.approveQuote(req.params.id, adminNote);
  
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Quote approved and added to main quotes",
    data: result,
  });
});

// Admin rejects a quote
const rejectQuote = catchAsync(async (req, res) => {
  const { adminNote } = req.body;
  const result = await pendingQuoteService.rejectQuote(req.params.id, adminNote);
  
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Quote rejected",
    data: result,
  });
});

// Admin deletes a pending quote
const deletePendingQuote = catchAsync(async (req, res) => {
  await pendingQuoteService.deletePendingQuote(req.params.id);
  
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Pending quote deleted successfully",
    data: null,
  });
});

const getMyQuotes = catchAsync(async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 50;
  const search = req.query.search || "";
  const category = req.query.category || "all";
  const status = req.query.status || "all";
  const sortBy = req.query.sortBy || "newest";

  const result = await pendingQuoteService.getMyQuotes(
    req.user.userId,
    page,
    limit,
    search,
    category,
    status,
    sortBy
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Your quotes fetched successfully",
    meta: result.meta,
    data: result.data,
  });
});


export default {
  submitQuote,
  getSubmissionStatus,
  getPendingQuotes,
  approveQuote,
  rejectQuote,
  assignGiftToTag,
  deletePendingQuote,
  getMyQuotes,
};