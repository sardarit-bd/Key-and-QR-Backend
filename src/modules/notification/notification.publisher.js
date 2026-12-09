import { getIO } from "../../config/socket.js";
import logger from "../../utils/logger.js";

export const SOCKET_EVENTS = {
  NOTIFICATION_NEW: "notification:new",
  NOTIFICATION_READ: "notification:read",
  NOTIFICATION_READ_ALL: "notification:read-all",
};

export const getUserRoom = (userId) => `user:${String(userId)}`;
export const ADMIN_ROLE_ROOM = "role:admin";

/**
 * Serialize a notification document into a safe client payload.
 * Never exposes internal fields or sensitive data.
 */
export const serializeNotification = (doc) => {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    recipient: String(doc.recipient),
    audience: doc.audience || "user",
    type: doc.type,
    title: doc.title,
    message: doc.message,
    entityType: doc.entityType || "system",
    entityId: doc.entityId || null,
    actionUrl: doc.actionUrl || null,
    isRead: Boolean(doc.isRead),
    readAt: doc.readAt ? new Date(doc.readAt).toISOString() : null,
    eventKey: doc.eventKey || null,
    metadata: doc.metadata || {},
    createdAt: doc.createdAt
      ? new Date(doc.createdAt).toISOString()
      : new Date().toISOString(),
  };
};

export const emitNotificationToUser = (userId, notification, unreadCount) => {
  try {
    const io = getIO();
    if (!io || !userId || !notification) return false;

    io.to(getUserRoom(userId)).emit(SOCKET_EVENTS.NOTIFICATION_NEW, {
      notification: serializeNotification(notification),
      ...(typeof unreadCount === "number" ? { unreadCount } : {}),
    });
    return true;
  } catch (error) {
    logger.warn("Socket notification emit failed (non-fatal)", {
      userId: String(userId),
      error: error.message,
    });
    return false;
  }
};

export const emitNotificationReadToUser = (userId, notificationId, unreadCount) => {
  try {
    const io = getIO();
    if (!io || !userId || !notificationId) return false;

    io.to(getUserRoom(userId)).emit(SOCKET_EVENTS.NOTIFICATION_READ, {
      notificationId: String(notificationId),
      ...(typeof unreadCount === "number" ? { unreadCount } : {}),
    });
    return true;
  } catch (error) {
    logger.warn("Socket notification:read emit failed (non-fatal)", {
      userId: String(userId),
      error: error.message,
    });
    return false;
  }
};

export const emitNotificationsReadAllToUser = (userId) => {
  try {
    const io = getIO();
    if (!io || !userId) return false;

    io.to(getUserRoom(userId)).emit(SOCKET_EVENTS.NOTIFICATION_READ_ALL, {
      unreadCount: 0,
    });
    return true;
  } catch (error) {
    logger.warn("Socket notification:read-all emit failed (non-fatal)", {
      userId: String(userId),
      error: error.message,
    });
    return false;
  }
};
