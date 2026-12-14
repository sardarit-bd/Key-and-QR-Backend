import catchAsync from "../../utils/catchAsync.js";
import sendResponse from "../../utils/sendResponse.js";
import httpStatus from "../../constants/httpStatus.js";
import AppError from "../../utils/AppError.js";
import mongoose from "mongoose";
import orderService from "./order.service.js";
import { verifyGuestAccessToken } from "../../utils/jwt.js";

const createCheckout = catchAsync(async (req, res) => {
    // Get userId from optional auth middleware (null for guests)
    const userId = req.user?.userId || req.user?._id || null;
    const isGuest = !userId;

    const rawIdempotencyKey =
        req.headers["x-idempotency-key"] || req.body?.idempotencyKey || null;
    const idempotencyKey =
        typeof rawIdempotencyKey === "string" && rawIdempotencyKey.trim()
            ? rawIdempotencyKey.trim().slice(0, 128)
            : null;

    const payload = idempotencyKey
        ? { ...req.body, idempotencyKey }
        : req.body;

    // All validation moved to middleware
    // Service handles both guest and authenticated flows
    const order = await orderService.createCheckout(
        userId,
        payload,
        isGuest
    );

    //  Create the actual Stripe Checkout Session for this order
    const session = await orderService.createCheckoutSession(
        order._id,
        idempotencyKey
    );

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Stripe session created successfully",
        data: { url: session.url },
    });
});

/**
 * Get Order By ID (Supports both Guest & Authenticated)
 */
const getOrderById = catchAsync(async (req, res) => {
    const order = await orderService.getOrderById(req.params.id);
    const userId = req.user?.userId;
    const userRole = req.user?.role;

    // Admin can access any order
    if (userRole === "admin") {
        return sendResponse(res, {
            statusCode: httpStatus.OK,
            success: true,
            message: "Order fetched successfully",
            data: order,
        });
    }

    // Authenticated user: Check ownership
    if (userId && order.user && order.user.toString() === userId) {
        return sendResponse(res, {
            statusCode: httpStatus.OK,
            success: true,
            message: "Order fetched successfully",
            data: order,
        });
    }

    // Guest order: Verify signed guest access token
    if (order.isGuestOrder) {
        const guestToken = req.query.token;

        if (guestToken) {
            try {
                const decoded = verifyGuestAccessToken(guestToken);

                // Verify token is for this order
                if (decoded.orderId === order._id.toString()) {
                    return sendResponse(res, {
                        statusCode: httpStatus.OK,
                        success: true,
                        message: "Order fetched successfully",
                        data: order,
                    });
                }
            } catch (error) {
                throw new AppError(
                    httpStatus.FORBIDDEN,
                    "Invalid or expired guest access token"
                );
            }
        }

        if (!userId) {
            throw new AppError(
                httpStatus.UNAUTHORIZED,
                "Guest access token required"
            );
        }
    }

    // ❌ Unauthorized access
    throw new AppError(httpStatus.FORBIDDEN, "Access denied. You don't own this order.");
});

/**
 * Get Authenticated User's Orders
 */
const getUserOrders = catchAsync(async (req, res) => {
    // Authentication required
    if (!req.user?.userId) {
        throw new AppError(httpStatus.UNAUTHORIZED, "Authentication required");
    }

    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search || "";
    const status = req.query.status || "";
    const sort = req.query.sort || "newest";

    const result = await orderService.getUserOrders(req.user.userId, page, limit, search, status, sort);
    const totalSpent = await orderService.getUserTotalSpent(req.user.userId);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Orders fetched successfully",
        data: {
            orders: result.data,
            pagination: result.pagination,
            totalSpent: totalSpent,
        },
    });
});

/**
 * Admin: Get All Orders
 */
const getAllOrders = catchAsync(async (req, res) => {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const search = req.query.search || "";
    const fulfillmentStatus = req.query.fulfillmentStatus || null;
    const tagAssignmentStatus = req.query.tagAssignmentStatus || null;

    const result = await orderService.getAllOrders(
        page,
        limit,
        search,
        fulfillmentStatus,
        tagAssignmentStatus,
    );

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "All orders fetched successfully",
        meta: result.meta,
        data: result.data,
    });
});

/**
 * Admin: Get Order Stats
 */
const getOrderStats = catchAsync(async (req, res) => {
    const stats = await orderService.getOrderStats();

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Order stats fetched successfully",
        data: stats,
    });
});

/**
 * Admin: Update Order
 */
const updateOrder = catchAsync(async (req, res) => {
    const result = await orderService.updateOrder(req.params.id, req.body, null, req.user);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Order updated successfully",
        data: result,
    });
});

/**
 * Cancel Order (User or Admin)
 */
const cancelOrder = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { reason } = req.body;
    const cancelledBy = req.user.role === "admin" ? "admin" : "user";

    const result = await orderService.cancelOrder(
        id,
        req.user.userId,
        reason,
        cancelledBy,
    );

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Order cancelled successfully",
        data: result,
    });
});

/**
 * Request Refund (User)
 */
const requestRefund = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { reason } = req.body;

    const result = await orderService.requestRefund(id, req.user.userId, reason);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Refund request submitted successfully",
        data: result,
    });
});

/**
 * Process Refund (Admin)
 */
const processRefund = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { approve, rejectReason } = req.body;

    const result = await orderService.processRefund(id, approve, rejectReason);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: approve
            ? "Refund processed successfully"
            : "Refund request rejected",
        data: result,
    });
});

/**
 * Request Return (User)
 */
const requestReturn = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { reason } = req.body;

    const result = await orderService.requestReturn(id, req.user.userId, reason);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Return request submitted successfully",
        data: result,
    });
});

/**
 * Process Return (Admin)
 */
const processReturn = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { approve, trackingNumber, rejectReason } = req.body;

    const result = await orderService.processReturn(
        id,
        approve,
        trackingNumber,
        rejectReason,
    );

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: approve ? "Return request approved" : "Return request rejected",
        data: result,
    });
});

/**
 * Complete Return (Admin)
 */
const completeReturn = catchAsync(async (req, res) => {
    const { id } = req.params;

    const result = await orderService.completeReturn(id);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Return completed and refund processed",
        data: result,
    });
});

/**
 * Claim Gift Order (User)
 */
const claimGiftOrder = catchAsync(async (req, res) => {
    const { tagCode } = req.body || {};
    const result = await orderService.claimGiftOrder(
        req.params.id,
        req.user.userId,
        tagCode,
    );

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Gift claimed successfully",
        data: result,
    });
});

/**
 * Update Shipping Address (User)
 */
const updateShippingAddress = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { shippingAddress } = req.body;

    const result = await orderService.updateShippingAddress(
        id,
        req.user.userId,
        shippingAddress,
    );

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Shipping address updated successfully",
        data: result,
    });
});

/**
 * Approve Gift Message (Admin)
 */
const approveGiftMessage = catchAsync(async (req, res) => {
    const result = await orderService.approveGiftMessage(req.params.id);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Gift message approved",
        data: result,
    });
});

/**
 * Reject Gift Message (Admin)
 */
const rejectGiftMessage = catchAsync(async (req, res) => {
    const result = await orderService.rejectGiftMessage(req.params.id);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Gift message rejected",
        data: result,
    });
});

/**
 * Add Tag to Order (Admin)
 */
const addTagToOrder = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { tagId, giftId } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid order ID format");
    }
    if (!tagId || !mongoose.Types.ObjectId.isValid(tagId)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid tag ID format");
    }
    if (giftId !== undefined && giftId !== null && giftId !== "" && !mongoose.Types.ObjectId.isValid(giftId)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid gift ID format");
    }

    const result = await orderService.addTagToOrder(id, tagId, giftId || null);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Tag added successfully",
        data: result,
    });
});

/**
 * Replace Order Tag (Admin)
 */
const replaceOrderTag = catchAsync(async (req, res) => {
    const { id } = req.params;
    const { oldTagId, newTagId } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid order ID format");
    }
    if (!oldTagId || !mongoose.Types.ObjectId.isValid(oldTagId)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid old tag ID format");
    }
    if (!newTagId || !mongoose.Types.ObjectId.isValid(newTagId)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid new tag ID format");
    }

    const result = await orderService.replaceOrderTag(id, oldTagId, newTagId);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Tag replaced successfully",
        data: result,
    });
});

/**
 * Remove Tag from Order (Admin)
 */
const removeTagFromOrder = catchAsync(async (req, res) => {
    const { id, tagId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid order ID format");
    }
    if (!tagId || !mongoose.Types.ObjectId.isValid(tagId)) {
        throw new AppError(httpStatus.BAD_REQUEST, "Invalid tag ID format");
    }

    const result = await orderService.removeTagFromOrder(id, tagId);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: "Tag removed successfully",
        data: result,
    });
});

/**
 * Bulk Unassign Tags (Admin)
 * Orchestrates from Order module so every tag unassign also syncs its Order.
 */
const bulkUnassignTags = catchAsync(async (req, res) => {
    const { tagIds } = req.body;
    const result = await orderService.bulkUnassignTags(tagIds);

    sendResponse(res, {
        statusCode: httpStatus.OK,
        success: true,
        message: `${result.modifiedCount} tag(s) unassigned successfully`,
        data: result,
    });
});

const createManualOrder = catchAsync(async (req, res) => {
    const result = await orderService.createManualOrder(req.body);

    sendResponse(res, {
        statusCode: httpStatus.CREATED,
        success: true,
        message: "Manual order created successfully",
        data: result,
    });
});

export default {
    createCheckout,
    getOrderById,
    getUserOrders,
    getAllOrders,
    getOrderStats,
    updateShippingAddress,
    updateOrder,
    cancelOrder,
    requestRefund,
    processRefund,
    requestReturn,
    processReturn,
    completeReturn,
    claimGiftOrder,
    approveGiftMessage,
    rejectGiftMessage,
    addTagToOrder,
    replaceOrderTag,
    removeTagFromOrder,
    bulkUnassignTags,
    createManualOrder,
};