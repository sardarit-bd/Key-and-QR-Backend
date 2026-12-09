import fs from "fs";
import path from "path";
import winston from "winston";

const isVercel = process.env.VERCEL === "1";
const isProduction = process.env.NODE_ENV === "production";

const LOG_DIR = process.env.LOG_DIR || "logs";
const LOG_LEVEL = process.env.LOG_LEVEL || (isProduction ? "info" : "info");
const LOG_MAX_SIZE_BYTES = Math.max(
  1,
  parseInt(process.env.LOG_MAX_SIZE_MB || "10", 10) || 10
) * 1024 * 1024;
const LOG_MAX_FILES = Math.max(
  1,
  parseInt(process.env.LOG_MAX_FILES || "14", 10) || 14
);
const LOG_RETENTION_DAYS = Math.max(
  1,
  parseInt(process.env.LOG_RETENTION_DAYS || "14", 10) || 14
);

const SENSITIVE_KEYS = new Set([
  "password",
  "newpassword",
  "currentpassword",
  "confirmpassword",
  "accesstoken",
  "refreshtoken",
  "token",
  "authorization",
  "cookie",
  "otp",
  "otpcode",
  "verificationcode",
  "stripesecret",
  "clientsecret",
  "cardnumber",
  "cvc",
  "cvv",
]);

function redactString(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(sk_live|sk_test|rk_live|rk_test|whsec)_[A-Za-z0-9]+/g, "$1_[REDACTED]")
    .replace(/((?:password|refreshToken|accessToken|authorization|otp)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]");
}

function redactValue(val, depth = 0) {
  if (depth > 5 || val == null) return val;
  if (typeof val === "string") return redactString(val);
  if (Array.isArray(val)) return val.map((item) => redactValue(item, depth + 1));
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return val;
}

const redactSensitiveFormat = winston.format((info) => {
  if (typeof info.message === "string") {
    info.message = redactString(info.message);
  }
  for (const key of Object.keys(info)) {
    if (key === "level" || key === "timestamp" || key === "message") continue;
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      info[key] = "[REDACTED]";
    } else if (typeof info[key] === "string" || (typeof info[key] === "object" && info[key] !== null)) {
      info[key] = redactValue(info[key]);
    }
  }
  return info;
});

/**
 * Prune rotated log archives older than LOG_RETENTION_DAYS.
 * Never deletes the active error.log or combined.log files.
 */
export function pruneExpiredRotatedLogs(dir = LOG_DIR, retentionDays = LOG_RETENTION_DAYS) {
  try {
    if (!fs.existsSync(dir)) return 0;
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const activeNames = new Set(["error.log", "combined.log"]);
    let removed = 0;

    for (const name of fs.readdirSync(dir)) {
      if (activeNames.has(name)) continue;
      if (!/\.(log|gz)$/.test(name)) continue;
      const fullPath = path.join(dir, name);
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
        removed++;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

const devFormat = winston.format.combine(
  winston.format.timestamp(),
  redactSensitiveFormat(),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    const metaKeys = Object.keys(meta);
    const metaSuffix = metaKeys.length > 0 ? ` ${JSON.stringify(meta)}` : "";
    return `${timestamp} [${level.toUpperCase()}]: ${message}${metaSuffix}`;
  })
);

const prodFormat = winston.format.combine(
  winston.format.timestamp(),
  redactSensitiveFormat(),
  winston.format.errors({ stack: true }),
  winston.format.json()
);

const transports = [
  new winston.transports.Console({
    format: isProduction
      ? prodFormat
      : winston.format.combine(winston.format.colorize(), winston.format.simple()),
  }),
];

// Use size-rotated, gzipped file logging on VPS/local (disabled on read-only Vercel serverless)
if (!isVercel) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });

    const errorTransport = new winston.transports.File({
      filename: path.join(LOG_DIR, "error.log"),
      level: "error",
      maxsize: LOG_MAX_SIZE_BYTES,
      maxFiles: LOG_MAX_FILES,
      tailable: true,
      zippedArchive: true,
    });
    const combinedTransport = new winston.transports.File({
      filename: path.join(LOG_DIR, "combined.log"),
      maxsize: LOG_MAX_SIZE_BYTES,
      maxFiles: LOG_MAX_FILES,
      tailable: true,
      zippedArchive: true,
    });

    // Fail-safe: logging transport I/O errors must never crash the Express app
    errorTransport.on("error", (err) => {
      console.error("Logger error transport failure:", err.message);
    });
    combinedTransport.on("error", (err) => {
      console.error("Logger combined transport failure:", err.message);
    });

    transports.push(errorTransport, combinedTransport);

    // Prune rotated archives older than LOG_RETENTION_DAYS on boot and once daily
    pruneExpiredRotatedLogs(LOG_DIR, LOG_RETENTION_DAYS);
    const retentionTimer = setInterval(() => {
      pruneExpiredRotatedLogs(LOG_DIR, LOG_RETENTION_DAYS);
    }, 24 * 60 * 60 * 1000);
    if (typeof retentionTimer.unref === "function") {
      retentionTimer.unref();
    }
  } catch (dirErr) {
    console.error("Failed to initialize file logging transports:", dirErr.message);
  }
}

const logger = winston.createLogger({
  level: LOG_LEVEL,
  format: isProduction ? prodFormat : devFormat,
  transports,
  exitOnError: false,
});

export const LOG_CONFIG = {
  dir: LOG_DIR,
  level: LOG_LEVEL,
  maxSizeBytes: LOG_MAX_SIZE_BYTES,
  maxFiles: LOG_MAX_FILES,
  retentionDays: LOG_RETENTION_DAYS,
  fileLoggingEnabled: !isVercel,
};

export default logger;
