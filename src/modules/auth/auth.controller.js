import crypto from "crypto";
import env from "../../config/env.js";
import httpStatus from "../../constants/httpStatus.js";
import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import authService from "./auth.service.js";
import passport from "../../config/passport.js";
import AppError from "../../utils/AppError.js";
import OAuthCode from "../../models/oauthCode.model.js";
import { setAuthResponse, clearAuthCookies } from "../../utils/token.util.js";

// Register new user
const register = catchAsync(async (req, res) => {
  const metadata = {
    ipAddress: req.ip || req.connection?.remoteAddress,
    userAgent: req.headers["user-agent"],
  };

  const result = await authService.registerUser(req.body, metadata);

  const tokens = setAuthResponse(res, result.accessToken, result.refreshToken, result.user.role);

  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "User registered successfully",
    data: {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tagClaimResult: result.tagClaimResult || null,
      emailVerificationSent: Boolean(result.emailVerificationSent),
    },
  });
});

// Login user
const login = catchAsync(async (req, res) => {
  const metadata = {
    ipAddress: req.ip || req.connection?.remoteAddress,
    userAgent: req.headers["user-agent"],
  };

  const result = await authService.loginUser(req.body, metadata);

  const tokens = setAuthResponse(res, result.accessToken, result.refreshToken, result.user.role);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "User logged in successfully",
    data: {
      user: result.user,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tagClaimResult: result.tagClaimResult || null,
    },
  });
});

// Get current user profile
const getMe = catchAsync(async (req, res) => {
  const result = await authService.getMe(req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "User profile fetched successfully",
    data: result,
  });
});

const refreshToken = catchAsync(async (req, res) => {
  const token = req.headers['x-refresh-token'];

  if (!token) {
    throw new AppError(httpStatus.UNAUTHORIZED, "Refresh token is required in x-refresh-token header");
  }

  const metadata = {
    ipAddress: req.ip || req.connection?.remoteAddress,
    userAgent: req.headers["user-agent"],
  };

  const result = await authService.refreshAccessToken(token, metadata);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Access token refreshed successfully",
    data: {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    },
  });
});

// Logout user - revoke refresh token
const logout = catchAsync(async (req, res) => {
  // Get refresh token from header (client sends it for revocation)
  const refreshToken = req.headers['x-refresh-token'];

  // Revoke the refresh token (non-blocking if it fails)
  await authService.logout(refreshToken);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Logged out successfully",
    data: null,
  });
});

// Logout all devices - revoke all refresh tokens for user
const logoutAll = catchAsync(async (req, res) => {
  await authService.logoutAll(req.user.userId);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Logged out from all devices successfully",
    data: null,
  });
});

// Forgot password
const forgotPassword = catchAsync(async (req, res) => {
  await authService.forgotPassword(req.body.email);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password reset link sent to your email",
    data: null,
  });
});

// Reset password
const resetPassword = catchAsync(async (req, res) => {
  await authService.resetPassword(req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password reset successfully",
    data: null,
  });
});

// Change password
const changePassword = catchAsync(async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  await authService.changePassword(req.user.userId, oldPassword, newPassword);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Password changed successfully",
    data: null,
  });
});

// Encode/decode OAuth state preserving both redirect and tagCode safely
const encodeOAuthState = ({ redirect = "", tagCode = "" }) => {
  if (!redirect && !tagCode) return "";
  try {
    return Buffer.from(JSON.stringify({ r: redirect || "", t: tagCode || "" })).toString("base64url");
  } catch {
    return redirect || "";
  }
};

const decodeOAuthState = (rawState = "") => {
  if (!rawState || typeof rawState !== "string") {
    return { redirect: "", tagCode: "" };
  }
  try {
    const parsed = JSON.parse(Buffer.from(rawState, "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object" && ("r" in parsed || "t" in parsed)) {
      return {
        redirect: typeof parsed.r === "string" ? parsed.r : "",
        tagCode: typeof parsed.t === "string" ? parsed.t.trim() : "",
      };
    }
  } catch {
    // Backward compatibility: plain redirect string
  }
  const tagMatch = rawState.match(/^\/(?:t|tag)\/([^/?#]+)/);
  return {
    redirect: rawState,
    tagCode: tagMatch ? tagMatch[1] : "",
  };
};

// Verify email with 6-digit OTP
const verifyEmail = catchAsync(async (req, res) => {
  const result = await authService.verifyEmailOtp({
    userId: req.user?.userId || null,
    email: req.body?.email || null,
    otp: req.body?.otp,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: result.alreadyVerified
      ? "Email is already verified"
      : "Email verified successfully",
    data: result,
  });
});

// Resend 6-digit email verification OTP
const resendVerification = catchAsync(async (req, res) => {
  const result = await authService.resendEmailVerificationOtp({
    userId: req.user?.userId || null,
    email: req.body?.email || null,
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: result.alreadyVerified
      ? "Email is already verified"
      : "Verification code sent to your email",
    data: result,
  });
});

// Google Login
const googleLogin = (req, res, next) => {
  const redirect = typeof req.query.redirect === "string" ? req.query.redirect : "";
  let tagCode = typeof req.query.tagCode === "string" ? req.query.tagCode.trim() : "";
  if (!tagCode && redirect) {
    const tagMatch = redirect.match(/^\/(?:t|tag)\/([^/?#]+)/);
    if (tagMatch) tagCode = tagMatch[1];
  }
  const state = encodeOAuthState({ redirect, tagCode });
  passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false,
    state,
  })(req, res, next);
};

const googleCallback = catchAsync(async (req, res, next) => {
  passport.authenticate("google", { session: false }, async (err, profile) => {
    const { redirect, tagCode } = decodeOAuthState(req.query.state || "");
    const redirectParam = redirect ? `&redirect=${encodeURIComponent(redirect)}` : "";
    const tagCodeParam = tagCode ? `&tagCode=${encodeURIComponent(tagCode)}` : "";

    if (err || !profile) {
      console.error("Google auth error:", err);
      return res.redirect(`${env.clientUrl}/login?error=google_auth_failed${redirectParam}${tagCodeParam}`);
    }

    try {
      const metadata = {
        ipAddress: req.ip || req.connection?.remoteAddress,
        userAgent: req.headers["user-agent"],
        ...(tagCode ? { tagCode } : {}),
      };

      const result = await authService.handleSocialLogin(profile, "google", metadata);

      // SEC-01: Issue a short-lived, single-use exchange code instead of putting tokens in the URL
      const rawCode = crypto.randomBytes(32).toString("hex");
      const codeHash = crypto.createHash("sha256").update(rawCode).digest("hex");

      await OAuthCode.create({
        codeHash,
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        user: result.user,
        expiresAt: new Date(Date.now() + 60 * 1000), // 60 seconds TTL
      });

      const redirectUrl = `${env.clientUrl}/callback?code=${rawCode}${redirectParam}${tagCodeParam}`;

      return res.redirect(redirectUrl);
    } catch (error) {
      console.error("Social login error:", error);
      return res.redirect(`${env.clientUrl}/login?error=social_login_failed${redirectParam}${tagCodeParam}`);
    }
  })(req, res, next);
});

// Update profile
const updateProfile = catchAsync(async (req, res) => {
  const result = await authService.updateProfile(req.user.userId, req.body, req.user);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Profile updated successfully",
    data: result,
  });
});

// Upload avatar
const uploadAvatar = catchAsync(async (req, res) => {
  if (!req.file) {
    throw new AppError(httpStatus.BAD_REQUEST, "No image file provided");
  }

  const result = await authService.uploadAvatar(req.user.userId, req.file.buffer);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Avatar uploaded successfully",
    data: result,
  });
});

// Exchange one-time social OAuth code for tokens (SEC-01)
const exchangeSocialCode = catchAsync(async (req, res) => {
  const rawCode = typeof req.body?.code === "string" ? req.body.code.trim() : "";

  if (!rawCode) {
    throw new AppError(httpStatus.BAD_REQUEST, "Authorization code is required");
  }

  const codeHash = crypto.createHash("sha256").update(rawCode).digest("hex");

  // Atomically consume the one-time code if still valid
  const record = await OAuthCode.findOneAndDelete({
    codeHash,
    expiresAt: { $gt: new Date() },
  });

  if (!record) {
    throw new AppError(httpStatus.UNAUTHORIZED, "Invalid or expired authorization code");
  }

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Social login successful",
    data: {
      user: record.user,
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
    },
  });
});

// Social login success
const socialLoginSuccess = catchAsync(async (req, res) => {
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Social login successful",
    data: null,
  });
});

export default {
  register,
  login,
  verifyEmail,
  resendVerification,
  getMe,
  refreshToken,
  logout,
  logoutAll,
  forgotPassword,
  resetPassword,
  changePassword,
  googleLogin,
  googleCallback,
  exchangeSocialCode,
  socialLoginSuccess,
  updateProfile,
  uploadAvatar,
};
