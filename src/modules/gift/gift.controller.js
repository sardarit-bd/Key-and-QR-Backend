import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import giftWorkflowService from "./giftWorkflow.service.js";

class GiftController {
  getGroupedGifts = catchAsync(async (req, res) => {
    const result = await giftWorkflowService.getGroupedGifts(req.query);
    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Grouped gift records fetched successfully",
      data: result,
    });
  });

  createManualGift = catchAsync(async (req, res) => {
    const result = await giftWorkflowService.createManualGift({
      ...req.body,
      actorId: req.user?._id || null,
    });
    return sendResponse(res, {
      statusCode: 201,
      success: true,
      message: "Manual gift message created and submitted for review",
      data: result,
    });
  });

  bulkApproveGifts = catchAsync(async (req, res) => {
    const { giftIds, adminNote } = req.body;
    const result = await giftWorkflowService.bulkApproveGifts({
      giftIds,
      adminNote,
      actorId: req.user?._id || null,
    });
    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Bulk gift approval processed",
      data: result,
    });
  });

  bulkAssignTags = catchAsync(async (req, res) => {
    const { assignments, dryRun } = req.body;
    const result = await giftWorkflowService.assignTagsBulk({
      assignments,
      dryRun: Boolean(dryRun),
      actorId: req.user?._id || null,
    });
    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: dryRun
        ? "Tag assignment preview generated"
        : "Bulk tag assignment processed",
      data: result,
    });
  });

  reviseRejectedGift = catchAsync(async (req, res) => {
    const { text, recipientName, giftSenderName, note } = req.body;
    const result = await giftWorkflowService.reviseRejectedGift(req.params.id, {
      text,
      recipientName,
      giftSenderName,
      note,
      actorId: req.user?._id || null,
    });
    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Rejected gift revised and returned to pending review",
      data: result,
    });
  });

  cancelRejectedGift = catchAsync(async (req, res) => {
    const { cancellationReason, refundStatus, refundReference } = req.body;
    const result = await giftWorkflowService.cancelRejectedGift(req.params.id, {
      cancellationReason,
      refundStatus,
      refundReference,
      actorId: req.user?._id || null,
    });
    return sendResponse(res, {
      statusCode: 200,
      success: true,
      message: "Rejected gift cancelled",
      data: result,
    });
  });
}

export default new GiftController();
