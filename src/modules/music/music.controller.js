import httpStatus from "../../constants/httpStatus.js";
import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import musicService from "./music.service.js";

const uploadMusic = catchAsync(async (req, res) => {
  const result = await musicService.uploadMusic({
    file: req.file,
    body: req.body,
    userId: req.user.userId,
  });

  sendResponse(res, {
    statusCode: result.duplicate ? httpStatus.OK : httpStatus.CREATED,
    success: true,
    message: result.duplicate
      ? "Identical audio file already exists in the Music Library"
      : "Music uploaded successfully",
    data: {
      asset: result.asset,
      duplicate: result.duplicate,
    },
  });
});

const getAllMusic = catchAsync(async (req, res) => {
  const result = await musicService.getAllMusic(req.query);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Music library retrieved successfully",
    meta: result.meta,
    data: result.data,
  });
});

const getMusicById = catchAsync(async (req, res) => {
  const result = await musicService.getMusicById(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Music asset retrieved successfully",
    data: result,
  });
});

const getMusicUsage = catchAsync(async (req, res) => {
  const result = await musicService.getMusicUsage(req.params.id, req.query);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Music usage details retrieved successfully",
    meta: result.meta,
    data: result.data,
  });
});

const updateMusic = catchAsync(async (req, res) => {
  const result = await musicService.updateMusic(req.params.id, req.body);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Music asset updated successfully",
    data: result,
  });
});

const toggleArchiveMusic = catchAsync(async (req, res) => {
  const result = await musicService.toggleArchiveMusic(
    req.params.id,
    req.body?.archived
  );

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message:
      result.status === "archived"
        ? "Music asset archived successfully"
        : "Music asset restored to active library",
    data: result,
  });
});

const deleteMusic = catchAsync(async (req, res) => {
  const result = await musicService.deleteMusic(req.params.id);

  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Music asset deleted successfully",
    data: result,
  });
});

export default {
  uploadMusic,
  getAllMusic,
  getMusicById,
  getMusicUsage,
  updateMusic,
  toggleArchiveMusic,
  deleteMusic,
};
