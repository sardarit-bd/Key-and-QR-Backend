import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import httpStatus from "../../constants/httpStatus.js";
import subscriptionService from "./subscription.service.js";

const getPlans = catchAsync(async (req, res) => {
  const result = await subscriptionService.getPlans();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Subscription plans fetched successfully",
    data: result,
  });
});

const getMySubscriptions = catchAsync(async (req, res) => {
  const result = await subscriptionService.getMySubscriptions(req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "My subscriptions fetched successfully",
    data: result,
  });
});

const createCheckoutSession = catchAsync(async (req, res) => {
  const result = await subscriptionService.createCheckoutSession(
    req.user.userId,
    req.body.tagCode,
    req.body.preferredCategory
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Subscription checkout session created successfully",
    data: result,
  });
});

const verifyCheckoutSession = catchAsync(async (req, res) => {
  const result = await subscriptionService.verifyCheckoutSession(
    req.user.userId,
    req.body.sessionId
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: result.activated
      ? "Subscription verified and activated successfully"
      : "Subscription payment is still pending confirmation",
    data: result,
  });
});

const cancelMySubscription = catchAsync(async (req, res) => {
  const result = await subscriptionService.cancelMySubscription(
    req.user.userId,
    req.body.tagCode
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Subscription will be canceled at period end",
    data: result,
  });
});

const createCustomerPortalSession = catchAsync(async (req, res) => {
  const { portalUrl } = await subscriptionService.createCustomerPortalSession(
    req.user.userId
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Customer portal session created successfully",
    data: { url: portalUrl },
  });
});

// Add to subscription.controller.js
const getAllSubscriptionsForAdmin = catchAsync(async (req, res) => {
  const { page = 1, limit = 10, search, status } = req.query;

  const result = await subscriptionService.getAllSubscriptionsForAdmin(
    parseInt(page),
    parseInt(limit),
    search,
    status
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Subscriptions fetched successfully",
    meta: result.meta,
    data: result.data,
  });
});

const getSubscriptionStatsForAdmin = catchAsync(async (req, res) => {
  const stats = await subscriptionService.getSubscriptionStatsForAdmin();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Subscription stats fetched successfully",
    data: stats,
  });
});

const syncAllSubscriptionsWithStripe = catchAsync(async (req, res) => {
  const result = await subscriptionService.syncAllSubscriptionsWithStripe();

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Subscriptions synced successfully",
    data: result,
  });
});

const getLatestInvoice = catchAsync(async (req, res) => {
  const result = await subscriptionService.getLatestInvoice(req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Latest invoice fetched",
    data: result,
  });
});

export default {
  getPlans,
  getMySubscriptions,
  createCheckoutSession,
  verifyCheckoutSession,
  cancelMySubscription,
  createCustomerPortalSession,
  getAllSubscriptionsForAdmin,
  getSubscriptionStatsForAdmin,
  syncAllSubscriptionsWithStripe,
  getLatestInvoice,
};