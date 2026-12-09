import logger from "../../utils/logger.js";
import {
  createIdempotentNotification,
  getActiveAdminUserIds,
  getNotificationsSince,
  getPaginatedNotifications,
  getUnreadNotificationCount,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from "./notification.repository.js";
import {
  emitNotificationReadToUser,
  emitNotificationsReadAllToUser,
  emitNotificationToUser,
  serializeNotification,
} from "./notification.publisher.js";

/**
 * Persist and emit a notification to a single authenticated user.
 * Idempotent via `eventKey` — duplicate events will not create duplicate DB rows
 * and will not emit duplicate real-time socket events.
 */
export const notifyUser = async ({
  recipientId,
  type,
  title,
  message,
  entityType = "system",
  entityId = null,
  actionUrl = null,
  eventKey = null,
  metadata = {},
  audience = "user",
}) => {
  if (!recipientId) return { created: false, notification: null };

  try {
    const { created, notification } = await createIdempotentNotification({
      recipient: recipientId,
      audience,
      type,
      title,
      message,
      entityType,
      entityId,
      actionUrl,
      eventKey,
      metadata,
    });

    if (created && notification) {
      const unreadCount = await getUnreadNotificationCount(recipientId);
      emitNotificationToUser(recipientId, notification, unreadCount);
    }

    return { created, notification: serializeNotification(notification) };
  } catch (error) {
    logger.warn("notifyUser failed (non-blocking)", {
      recipientId: String(recipientId),
      type,
      eventKey,
      error: error.message,
    });
    return { created: false, notification: null, error: error.message };
  }
};

/**
 * Persist and emit an admin-scoped notification to every active admin user.
 * Each admin receives their own persisted notification (independent read/unread state)
 * and real-time delivery to their private room `user:{adminId}`.
 */
export const notifyAdmins = async ({
  type,
  title,
  message,
  entityType = "system",
  entityId = null,
  actionUrl = null,
  eventKey = null,
  metadata = {},
}) => {
  try {
    const adminIds = await getActiveAdminUserIds();
    if (!adminIds.length) {
      return { deliveredCount: 0, notifications: [] };
    }

    const results = await Promise.all(
      adminIds.map((adminId) =>
        notifyUser({
          recipientId: adminId,
          audience: "admin",
          type,
          title,
          message,
          entityType,
          entityId,
          actionUrl,
          eventKey: eventKey ? `${eventKey}:admin:${adminId}` : null,
          metadata,
        })
      )
    );

    const createdNotifications = results
      .filter((r) => r.created && r.notification)
      .map((r) => r.notification);

    return {
      deliveredCount: createdNotifications.length,
      notifications: createdNotifications,
    };
  } catch (error) {
    logger.warn("notifyAdmins failed (non-blocking)", {
      type,
      eventKey,
      error: error.message,
    });
    return { deliveredCount: 0, notifications: [], error: error.message };
  }
};

export const listUserNotifications = async (userId, query = {}) => {
  const result = await getPaginatedNotifications(userId, {
    page: query.page,
    limit: query.limit,
    unreadOnly: query.unreadOnly === "true" || query.unreadOnly === true,
  });

  return {
    ...result,
    items: result.items.map(serializeNotification),
  };
};

export const syncUserNotifications = async (userId, { since, limit } = {}) => {
  const result = await getNotificationsSince(userId, since, limit);
  return {
    items: result.items.map(serializeNotification),
    unreadCount: result.unreadCount,
    syncedAt: new Date().toISOString(),
  };
};

export const getUserUnreadCount = async (userId) => {
  const unreadCount = await getUnreadNotificationCount(userId);
  return { unreadCount };
};

export const markOneAsRead = async (notificationId, userId) => {
  const updated = await markNotificationAsRead(notificationId, userId);
  if (!updated) return null;

  const unreadCount = await getUnreadNotificationCount(userId);
  emitNotificationReadToUser(userId, updated._id, unreadCount);

  return {
    notification: serializeNotification(updated),
    unreadCount,
  };
};

export const markAllAsRead = async (userId) => {
  const { modifiedCount } = await markAllNotificationsAsRead(userId);
  emitNotificationsReadAllToUser(userId);

  return {
    modifiedCount,
    unreadCount: 0,
  };
};
