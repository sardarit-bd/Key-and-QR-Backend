import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import passport from "passport";
import env from "../config/env.js";
import globalErrorHandler from "../middlewares/error.middleware.js";
import notFoundHandler from "../middlewares/notFound.middleware.js";
import router from "../routes/index.js";
import stripeWebhook from "../routes/stripe.webhook.js";
import { apiLimiter } from "../middlewares/rateLimiter.js";
import sanitizeBody from "../middlewares/sanitize.middleware.js";

const app = express();

app.set("trust proxy", 1);

const getAllowedOrigins = () => {
  const origins = [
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
  return origins;
};

const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (mobile apps, curl, server-to-server)
    // Only if the request has no origin header at all (not "null" string)
    if (!origin) {
      return callback(null, true);
    }

    const allowedOrigins = getAllowedOrigins();
    const isAllowed = allowedOrigins.some((allowed) => allowed === origin);

    if (isAllowed) {
      return callback(null, true);
    }

    console.warn("CORS blocked origin:", origin);
    callback(new Error("Not allowed by CORS"));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "Cookie",
    "X-Requested-With",
    "x-refresh-token",
    "x-timezone",
    "x-timezone-offset",
    "x-client-timezone",
    "x-hero-version",
  ],
  exposedHeaders: ["Set-Cookie", "Authorization"],
  preflightContinue: false,
  optionsSuccessStatus: 204,
};

// CORS
app.use(cors(corsOptions));
// app.options("/*", cors(corsOptions));

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  })
);

if (env.nodeEnv === "production") {
  // In production, log only 4xx/5xx responses to reduce stdout I/O overhead while keeping all error visibility
  app.use(
    morgan("combined", {
      skip: (_req, res) => res.statusCode < 400,
    })
  );
} else {
  app.use(morgan("dev"));
}
app.use(apiLimiter);

app.use(passport.initialize());

// Stripe Webhook mounted BEFORE body parsers to preserve raw stream for signature verification
app.use(
  [
    "/api/v1/stripe",
    "/api/v1/webhook",
    "/api/webhook",
    "/stripe",
    "/webhook",
  ],
  stripeWebhook
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(sanitizeBody);
app.use(cookieParser());

app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Backend is running",
    environment: env.nodeEnv,
  });
});

app.post(["/api/v1/debug-log", "/api/v1/v1/debug-log", "/debug-log"], (req, res) => {
  res.sendStatus(200);
});

app.use("/api/v1", router);

app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
