import { Server } from "socket.io";
import env from "./env.js";
import { verifyAccessToken } from "../utils/jwt.js";
import User from "../models/user.model.js";
import logger from "../utils/logger.js";
import {
  ADMIN_ROLE_ROOM,
  getUserRoom,
} from "../modules/notification/notification.publisher.js";

let ioInstance = null;

const getAllowedOrigins = () =>
  [
    "http://localhost:3000",
    "http://localhost:5000",
    "http://localhost:3001",
    "https://myinspiretag-frontend.vercel.app",
    "https://myinspiretag.com",
    "https://www.myinspiretag.com",
    "https://myinspiretag.sardarit.cloud",
    env.clientUrl,
    process.env.FRONTEND_URL,
  ].filter(Boolean);

const extractSocketToken = (socket) => {
  const authToken = socket.handshake?.auth?.token;
  if (typeof authToken === "string" && authToken.trim()) {
    return authToken.replace(/^Bearer\s+/i, "").trim();
  }

  const authHeader = socket.handshake?.headers?.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }

  return null;
};

/**
 * Authenticate a Socket.IO handshake using the same JWT + User validation
 * rules as HTTP auth.middleware.js. Never trusts client-supplied userId/role.
 */
export const authenticateSocket = async (socket, next) => {
  try {
    const token = extractSocketToken(socket);
    if (!token) {
      return next(new Error("Authentication required"));
    }

    const decoded = verifyAccessToken(token);
    if (!decoded?.userId) {
      return next(new Error("Invalid access token"));
    }

    const user = await User.findById(decoded.userId)
      .select("_id role isDeleted isSuspended")
      .lean();

    if (!user || user.isDeleted) {
      return next(new Error("User not found"));
    }

    if (user.isSuspended) {
      return next(new Error("Account suspended"));
    }

    socket.data.user = {
      userId: String(user._id),
      role: user.role || "user",
    };

    return next();
  } catch (error) {
    return next(new Error("Invalid or expired access token"));
  }
};

/**
 * Initialize the Socket.IO server attached to the existing Express HTTP server.
 * Architecture note: For future multi-instance horizontal scaling, attach
 * `@socket.io/redis-adapter` via `io.adapter(createAdapter(pubClient, subClient))`
 * here without changing any notification publisher or business service code.
 */
export const initSocketServer = (httpServer) => {
  if (ioInstance) {
    return ioInstance;
  }

  const allowedOrigins = getAllowedOrigins();

  ioInstance = new Server(httpServer, {
    path: "/socket.io",
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error("Not allowed by CORS"));
      },
      credentials: true,
      methods: ["GET", "POST"],
    },
    transports: ["websocket", "polling"],
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  ioInstance.use(authenticateSocket);

  ioInstance.on("connection", (socket) => {
    const { userId, role } = socket.data.user || {};
    if (!userId) {
      socket.disconnect(true);
      return;
    }

    socket.join(getUserRoom(userId));
    if (role === "admin") {
      socket.join(ADMIN_ROLE_ROOM);
    }

    logger.debug?.("Socket connected", {
      socketId: socket.id,
      userId,
      role,
    });

    socket.on("disconnect", (reason) => {
      logger.debug?.("Socket disconnected", {
        socketId: socket.id,
        userId,
        reason,
      });
    });
  });

  logger.info("Socket.IO real-time notification server initialized");
  return ioInstance;
};

export const getIO = () => ioInstance;

export const closeSocketServer = async () => {
  if (!ioInstance) return;
  await new Promise((resolve) => ioInstance.close(resolve));
  ioInstance = null;
};
