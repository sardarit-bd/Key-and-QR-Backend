import dotenv from "dotenv";
import path from "path";

// Load environment variables
if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: path.join(process.cwd(), ".env") });
}

const getEnv = (key, defaultValue = null) => {
  const value = process.env[key];
  return value !== undefined && value !== "" ? value : defaultValue;
};

const env = {
  // Server
  port: Number(getEnv("PORT", "5000")),
  nodeEnv: getEnv("NODE_ENV", "development"),
  isProduction: getEnv("NODE_ENV", "development") === "production",
  isVercel: !!process.env.VERCEL, // Vercel detection

  // Database
  mongoURI: getEnv("MONGO_URI"),

  // JWT
  jwtAccessSecret: getEnv("JWT_ACCESS_SECRET"),
  jwtAccessExpiresIn: getEnv("JWT_ACCESS_EXPIRES_IN", "15m"),
  jwtRefreshSecret: getEnv("JWT_REFRESH_SECRET"),
  jwtRefreshExpiresIn: getEnv("JWT_REFRESH_EXPIRES_IN", "30d"),
  jwtGuestAccessSecret: getEnv("JWT_GUEST_ACCESS_SECRET"),
  guestAccessTokenExpiresIn: getEnv("GUEST_ACCESS_TOKEN_EXPIRES", "7d"),

  // Bcrypt
  bcryptSaltRounds: Number(getEnv("BCRYPT_SALT_ROUNDS", "10")),

  // URLs - Dynamic based on environment
  clientUrl: getEnv("CLIENT_URL",
    process.env.FRONTEND_URL
      ? process.env.FRONTEND_URL
      : "https://myinspiretag-frontend.vercel.app"
  ),
  apiUrl: getEnv("API_URL",
    process.env.BACKEND_URL
      ? process.env.BACKEND_URL
      : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : "http://localhost:5001"
  ),

  // Admin
  adminEmail: getEnv("ADMIN_EMAIL"),
  adminPassword: getEnv("ADMIN_PASSWORD"),

  // Email (supports both EMAIL_* and SMTP_* environment conventions)
  emailHost: getEnv("EMAIL_HOST") || getEnv("SMTP_HOST"),
  emailPort: (() => {
    const rawPort = getEnv("EMAIL_PORT") || getEnv("SMTP_PORT") || "587";
    const parsed = Number(String(rawPort).replace(/[^\d]/g, ""));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 587;
  })(),
  emailSecure: (() => {
    const rawSecure = getEnv("EMAIL_SECURE") ?? getEnv("SMTP_SECURE");
    if (rawSecure !== null && rawSecure !== undefined) {
      return String(rawSecure).trim().toLowerCase() === "true";
    }
    const rawPort = getEnv("EMAIL_PORT") || getEnv("SMTP_PORT") || "587";
    const parsed = Number(String(rawPort).replace(/[^\d]/g, ""));
    return parsed === 465;
  })(),
  emailUser: getEnv("EMAIL_USER") || getEnv("SMTP_USER"),
  emailPass: getEnv("EMAIL_PASS") || getEnv("SMTP_PASS"),
  emailFrom: getEnv("EMAIL_FROM") || getEnv("SMTP_FROM_EMAIL"),

  // Cloudinary
  cloudinaryCloudName: getEnv("CLOUDINARY_CLOUD_NAME"),
  cloudinaryApiKey: getEnv("CLOUDINARY_API_KEY"),
  cloudinaryApiSecret: getEnv("CLOUDINARY_API_SECRET"),
  cloudinaryVideoUploadPreset: getEnv("CLOUDINARY_VIDEO_UPLOAD_PRESET") || "",

  // Stripe
  stripeSecretKey: getEnv("STRIPE_SECRET_KEY"),
  stripeWebhookSecret: getEnv("STRIPE_WEBHOOK_SECRET"),
  stripeSubscriptionPriceId: getEnv("STRIPE_SUBSCRIPTION_PRICE_ID"),

  // Google OAuth
  googleClientId: getEnv("GOOGLE_CLIENT_ID"),
  googleClientSecret: getEnv("GOOGLE_CLIENT_SECRET"),
};

// Validate required env vars
const requiredEnvVars = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "MONGO_URI"];

if (env.isProduction) {
  requiredEnvVars.push("CLIENT_URL", "API_URL");
}

const missingVars = requiredEnvVars.filter((key) => !process.env[key]);

if (missingVars.length > 0) {
  console.error(`❌ Missing env vars: ${missingVars.join(", ")}`);
  if (!env.isProduction) {
    console.warn("⚠️ Using fallback values for development");
  }
}

// Validate JWT secret strength
const MIN_JWT_SECRET_LENGTH = 64;

const jwtSecrets = [
  { name: "JWT_ACCESS_SECRET", value: env.jwtAccessSecret },
  { name: "JWT_REFRESH_SECRET", value: env.jwtRefreshSecret },
  { name: "JWT_GUEST_ACCESS_SECRET", value: env.jwtGuestAccessSecret },
];

for (const secret of jwtSecrets) {
  if (secret.value && secret.value.length < MIN_JWT_SECRET_LENGTH) {
    console.error(
      `❌ ${secret.name} is too short (${secret.value.length} chars). Minimum: ${MIN_JWT_SECRET_LENGTH} chars.`
    );
    if (env.isProduction) {
      process.exit(1);
    }
  }
}

console.log('🔐 Cookie Config:', {
  isProduction: env.isProduction,
  isVercel: env.isVercel,
  clientUrl: env.clientUrl,
  apiUrl: env.apiUrl,
  sameSite: env.isProduction || env.isVercel ? 'none' : 'lax',
  secure: env.isProduction || env.isVercel,
});

console.log(`✅ Environment: ${env.nodeEnv}`);
console.log(`✅ Client URL: ${env.clientUrl}`);
console.log(`✅ API URL: ${env.apiUrl}`);
console.log(`✅ Vercel: ${env.isVercel}`);

export default env;