import mongoose from "mongoose";
import Notification from "./notification.model.js";
import User from "../../models/user.model.js";

const toObjectId = (id) => {
  if (!id) return null;
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (mongoose.Types.ObjectId.isValid(id)) {
    return new mongoose.Types.ObjectId(String(id));
  }
  return null;
};

/**
 * Create a notification idempotently.
 * If (recipient, eventKey) already exists, returns { created: false, notification } without throwing.
 */
export const createIdempotentNotification = async (payload) => {
  const recipientId = toObjectId(payload.recipient);
  if (!recipientId) {
    return { created: false, notification: null };
  }

  const docData = {
    recipient: recipientId,
    audience: payload.audience === "admin" ? "admin" : "user",
    type: String(payload.type || "system_notice").slice(0, 80),
    title: String(payload.title || "Notification").slice(0, 160),
    message: String(payload.message || "").slice(0, 600),
    entityType: payload.entityType || "system",
    entityId: payload.entityId ? String(payload.entityId) : null,
    actionUrl: payload.actionUrl ? String(payload.actionUrl) : null,
    isRead: false,
    readAt: null,
    eventKey: payload.eventKey ? String(payload.eventKey).trim() : null,
    metadata:
      payload.metadata && typeof payload.metadata === "object"
        ? payload.metadata
        : {},
  };

  try {
    const created = await Notification.create(docData);
    return { created: true, notification: created.toObject() };
  } catch (error) {
    if (error?.code === 11000 && docData.eventKey) {
      const existing = await Notification.findOne({
        recipient: recipientId,
        eventKey: docData.eventKey,
      }).lean();
      return { created: false, notification: existing };
    }
    throw error;
  }
};

export const getPaginatedNotifications = async (
  userId,
  { page = 1, limit = 20, unreadOnly = false } = {}
) => {
  const recipientId = toObjectId(userId);
  if (!recipientId) {
    return { items: [], total: 0, unreadCount: 0, page: 1, limit: 20, hasMore: false };
  }

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;

  const filter = { recipient: recipientId };
  if (unreadOnly) {
    filter.isRead = false;
  }

  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ recipient: recipientId, isRead: false }),
  ]);

  return {
    items,
    total,
    unreadCount,
    page: safePage,
    limit: safeLimit,
    hasMore: skip + items.length < total,
  };
};

export const getNotificationsSince = async (userId, sinceIso, limit = 50) => {
  const recipientId = toObjectId(userId);
  if (!recipientId) {
    return { items: [], unreadCount: 0 };
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const filter = { recipient: recipientId };

  if (sinceIso) {
    const sinceDate = new Date(sinceIso);
    if (!Number.isNaN(sinceDate.getTime())) {
      filter.createdAt = { $gt: sinceDate };
    }
  }

  const [items, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(safeLimit)
      .lean(),
    Notification.countDocuments({ recipient: recipientId, isRead: false }),
  ]);

  return { items, unreadCount };
};

export const getUnreadNotificationCount = async (userId) => {
  const recipientId = toObjectId(userId);
  if (!recipientId) return 0;
  return Notification.countDocuments({ recipient: recipientId, isRead: false });
};

export const markNotificationAsRead = async (notificationId, userId) => {
  const notifObjId = toObjectId(notificationId);
  const recipientId = toObjectId(userId);
  if (!notifObjId || !recipientId) return null;

  const updated = await Notification.findOneAndUpdate(
    { _id: notifObjId, recipient: recipientId },
    {
      $set: {
        isRead: true,
        readAt: new Date(),
      },
    },
    { new: true }
  ).lean();

  return updated;
};

export const markAllNotificationsAsRead = async (userId) => {
  const recipientId = toObjectId(userId);
  if (!recipientId) return { modifiedCount: 0 };

  const result = await Notification.updateMany(
    { recipient: recipientId, isRead: false },
    {
      $set: {
        isRead: true,
        readAt: new Date(),
      },
    }
  );

  return { modifiedCount: result.modifiedCount || 0 };
};

export const getActiveAdminUserIds = async () => {
  const admins = await User.find({
    role: "admin",
    isDeleted: { $ne: true },
    isSuspended: { $ne: true },
  })
    .select("_id")
    .lean();

  return admins.map((admin) => String(admin._id));
};
