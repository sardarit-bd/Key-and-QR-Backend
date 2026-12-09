import AppError from "../../utils/AppError.js";
import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import {
  getUserUnreadCount,
  listUserNotifications,
  markAllAsRead,
  markOneAsRead,
  syncUserNotifications,
} from "./notification.service.js";
import {
  listOutboxEvents,
  replayFailedOutboxEvent,
} from "../outbox/outbox.service.js";

export const getMyNotifications = catchAsync(async (req, res) => {
  const data = await listUserNotifications(req.user._id, {
    page: req.query.page,
    limit: req.query.limit,
    unreadOnly: req.query.unreadOnly,
  });

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Notifications fetched successfully",
    data,
  });
});

export const getMyUnreadCount = catchAsync(async (req, res) => {
  const data = await getUserUnreadCount(req.user._id);

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Unread notification count fetched",
    data,
  });
});

export const syncMyNotifications = catchAsync(async (req, res) => {
  const data = await syncUserNotifications(req.user._id, {
    since: req.query.since,
    limit: req.query.limit,
  });

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Notifications synchronized successfully",
    data,
  });
});

export const markNotificationRead = catchAsync(async (req, res) => {
  const result = await markOneAsRead(req.params.id, req.user._id);

  if (!result) {
    throw new AppError(404, "Notification not found");
  }

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Notification marked as read",
    data: result,
  });
});

export const markAllNotificationsRead = catchAsync(async (req, res) => {
  const result = await markAllAsRead(req.user._id);

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "All notifications marked as read",
    data: result,
  });
});

export const getFailedOutboxEvents = catchAsync(async (req, res) => {
  const data = await listOutboxEvents({
    status: req.query.status || "failed",
    page: req.query.page,
    limit: req.query.limit,
  });

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Outbox events fetched successfully",
    data,
  });
});

export const replayOutboxEvent = catchAsync(async (req, res) => {
  const result = await replayFailedOutboxEvent(req.params.id);

  if (!result.found) {
    throw new AppError(404, result.reason);
  }
  if (!result.replayed) {
    throw new AppError(400, result.reason);
  }

  return sendResponse(res, {
    statusCode: 200,
    success: true,
    message: "Failed outbox event queued for replay",
    data: result.event,
  });
});
