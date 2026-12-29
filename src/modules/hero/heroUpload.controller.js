import cloudinary from "../../config/cloudinary.js";
import env from "../../config/env.js";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";

const ALLOWED_VIDEO_FOLDERS = new Set([
  "hero",
  "hero/videos",
  "hero/how-it-works",
  "hero/shop-banner",
]);
const ALLOWED_VIDEO_FORMATS = ["mp4", "webm"];
const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Upload the hero image to Cloudinary (folder: hero).
 * Returns { url, publicId } which the admin form stores on the Hero record.
 */
export const uploadHeroImage = catchAsync(async (req, res) => {
  if (!req.file) {
    return sendResponse(res, {
      statusCode: httpStatus.BAD_REQUEST,
      success: false,
      message: "No image file provided",
    });
  }

  const result = await new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: "hero",
        resource_type: "image",
        transformation: [{ quality: "auto", fetch_format: "auto" }],
      },
      (error, uploadedResult) => {
        if (error) return reject(error);
        resolve(uploadedResult);
      }
    );
    uploadStream.end(req.file.buffer);
  });

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Hero image uploaded successfully",
    data: {
      url: result.secure_url,
      publicId: result.public_id,
    },
  });
});

/**
 * Generate a short-lived Cloudinary signed upload payload for direct client-to-Cloudinary
 * video uploads (bypasses Vercel's 4.5MB serverless body limit).
 * Never exposes apiSecret and never accepts arbitrary unsigned parameters from the client.
 */
export const generateHeroUploadSignature = catchAsync(async (req, res) => {
  if (!env.cloudinaryCloudName || !env.cloudinaryApiKey || !env.cloudinaryApiSecret) {
    throw new AppError(
      httpStatus.SERVICE_UNAVAILABLE || 503,
      "Media upload service is not configured. Please contact support."
    );
  }

  const rawFolder = req.body?.folder;
  let folder = "hero/videos";
  if (rawFolder !== undefined && rawFolder !== null && String(rawFolder).trim() !== "") {
    const normalizedFolder = String(rawFolder).trim();
    if (!ALLOWED_VIDEO_FOLDERS.has(normalizedFolder)) {
      throw new AppError(
        httpStatus.BAD_REQUEST,
        "Invalid upload folder specified."
      );
    }
    folder = normalizedFolder;
  }

  const timestamp = Math.round(Date.now() / 1000);
  const uploadPreset =
    typeof env.cloudinaryVideoUploadPreset === "string" &&
    env.cloudinaryVideoUploadPreset.trim() !== ""
      ? env.cloudinaryVideoUploadPreset.trim()
      : null;

  const paramsToSign = {
    folder,
    timestamp,
    allowed_formats: ALLOWED_VIDEO_FORMATS.join(","),
    overwrite: "false",
    unique_filename: "true",
    ...(uploadPreset ? { upload_preset: uploadPreset } : {}),
  };

  const signature = cloudinary.utils.api_sign_request(
    paramsToSign,
    env.cloudinaryApiSecret
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Upload signature generated successfully",
    data: {
      signature,
      timestamp,
      folder,
      cloudName: env.cloudinaryCloudName,
      apiKey: env.cloudinaryApiKey,
      resourceType: "video",
      allowedFormats: ALLOWED_VIDEO_FORMATS,
      allowed_formats: ALLOWED_VIDEO_FORMATS.join(","),
      overwrite: false,
      uniqueFilename: true,
      maxFileSizeBytes: MAX_VIDEO_SIZE_BYTES,
      uploadPreset,
      serverSizeEnforcement: Boolean(uploadPreset),
    },
  });
});
