import { Router } from "express";
import auth from "../../middlewares/auth.middleware.js";
import {
  getFailedOutboxEvents,
  getMyNotifications,
  getMyUnreadCount,
  markAllNotificationsRead,
  markNotificationRead,
  replayOutboxEvent,
  syncMyNotifications,
} from "./notification.controller.js";

const router = Router();

// All notification routes require valid JWT authentication
router.use(auth());

router.get("/", getMyNotifications);
router.get("/unread-count", getMyUnreadCount);
router.get("/sync", syncMyNotifications);
router.patch("/read-all", markAllNotificationsRead);
router.patch("/:id/read", markNotificationRead);

// Admin-only Outbox observability & safe manual replay
router.get("/outbox/failed", auth("admin"), getFailedOutboxEvents);
router.post("/outbox/:id/replay", auth("admin"), replayOutboxEvent);

export default router;
