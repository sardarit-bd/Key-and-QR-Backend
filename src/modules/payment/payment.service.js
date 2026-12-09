import stripe from "../../config/stripe.js";
import PAYMENT_CONFIG from "../../config/payment.config.js";
import PAYMENT_STATUS from "../../config/paymentStatus.js";
import AppError from "../../utils/AppError.js";
import httpStatus from "../../constants/httpStatus.js";
import orderService from "../order/order.service.js";
import Order from "../order/order.model.js";
import logger from "../../utils/logger.js";

/**
 * Payment Service — Authoritative Stripe Lifecycle, Duplicate Prevention & Reconciliation
 */
class PaymentService {
    /**
     * Create or safely reuse a Stripe Checkout Session for an Order.
     *
     * Duplicate Payment Prevention:
     * 1. Never allows creating a session for a paid/refunded order.
     * 2. If a previous Stripe session/payment intent exists, reconciles against Stripe FIRST.
     * 3. Reuses an open active session; blocks new attempts if processing or status is unknown.
     * 4. Only creates a new session if no attempt exists or the previous attempt is verified failed/cancelled/expired.
     */
    async createCheckoutSession(orderId, customerEmail, metadata = {}) {
        const order = await orderService.getOrderById(orderId);
        if (!order) {
            throw new AppError(httpStatus.NOT_FOUND, "Order not found");
        }

        if (
            order.paymentStatus === PAYMENT_STATUS.SUCCEEDED ||
            order.paymentStatus === PAYMENT_STATUS.REFUNDED ||
            order.paymentStatus === PAYMENT_STATUS.PARTIAL_REFUNDED
        ) {
            throw new AppError(
                httpStatus.CONFLICT,
                "This order has already been paid.",
                "ORDER_ALREADY_PAID"
            );
        }

        // Check existing payment attempt against Stripe before creating a new session
        let attemptNumber = Number(order.reconciliationAttempts || 0) + 1;
        if (order.stripeSessionId || order.stripePaymentIntentId) {
            const reconciled = await this.verifyPaymentStatus(orderId, {
                source: "pre_retry_check",
            });

            if (reconciled.status === PAYMENT_STATUS.SUCCEEDED) {
                throw new AppError(
                    httpStatus.CONFLICT,
                    "This order has already been paid.",
                    "ORDER_ALREADY_PAID"
                );
            }

            if (!reconciled.verified) {
                throw new AppError(
                    httpStatus.CONFLICT,
                    "Your payment may have been submitted. We're verifying its status. Please don't make another payment.",
                    "PAYMENT_VERIFICATION_IN_PROGRESS"
                );
            }

            if (reconciled.status === PAYMENT_STATUS.PROCESSING) {
                throw new AppError(
                    httpStatus.CONFLICT,
                    "Your payment is currently processing. Please don't make another payment.",
                    "PAYMENT_IN_PROGRESS"
                );
            }

            // If existing Checkout Session is still open on Stripe, reuse it instead of creating a duplicate
            if (reconciled.openSessionUrl && reconciled.openSessionId) {
                return {
                    id: reconciled.openSessionId,
                    url: reconciled.openSessionUrl,
                    reused: true,
                };
            }

            // Block retry unless previous attempt is verified failed/cancelled/abandoned
            if (
                reconciled.status !== PAYMENT_STATUS.FAILED &&
                reconciled.status !== PAYMENT_STATUS.CANCELLED &&
                reconciled.status !== PAYMENT_STATUS.ABANDONED
            ) {
                throw new AppError(
                    httpStatus.CONFLICT,
                    "Your payment may have been submitted. We're verifying its status. Please don't make another payment.",
                    "PAYMENT_IN_PROGRESS"
                );
            }
        }

        try {
            const lineItems = this.buildLineItems(order);
            const sessionMetadata = {
                orderId: orderId.toString(),
                ...metadata,
            };

            const sessionParams = {
                payment_method_types: PAYMENT_CONFIG.getPaymentMethodTypes(),
                mode: PAYMENT_CONFIG.stripe.mode,
                line_items: lineItems,
                success_url: PAYMENT_CONFIG.getSuccessUrl(orderId),
                cancel_url: PAYMENT_CONFIG.getCancelUrl(),
                metadata: sessionMetadata,
                payment_intent_data: {
                    metadata: sessionMetadata,
                },
                expires_at: Math.floor(Date.now() / 1000) + PAYMENT_CONFIG.getSessionExpiry(),
            };
            if (typeof customerEmail === "string" && customerEmail.trim().length > 0) {
                sessionParams.customer_email = customerEmail.trim();
            }

            // Deterministic Stripe idempotency key per order + retry generation
            const prevKey = order.stripeSessionId || "initial";
            const idempotencyKey = `pay_session_${orderId}_${prevKey}_v${attemptNumber}`;

            const session = await stripe.checkout.sessions.create(sessionParams, {
                idempotencyKey,
            });

            await orderService.updateOrder(orderId, {
                stripeSessionId: session.id,
                stripeSessionIdempotencyKey: idempotencyKey,
                paymentStatus: PAYMENT_STATUS.PENDING,
            });

            return session;
        } catch (error) {
            if (error instanceof AppError) throw error;
            logger.error(`Failed to create Stripe session for order ${orderId}: ${error.message}`);
            // Do NOT mark order failed on transient Stripe API / network error
            throw new AppError(
                httpStatus.SERVICE_UNAVAILABLE,
                "Unable to initiate payment right now. Please try again in a moment."
            );
        }
    }

    /**
     * Build Stripe Line Items from Order
     */
    buildLineItems(order) {
        const lineItems = [];

        if (order.items && order.items.length > 0) {
            for (const item of order.items) {
                const product = item.product || {};
                lineItems.push({
                    price_data: {
                        currency: PAYMENT_CONFIG.getCurrency(),
                        product_data: {
                            name: product.name || "Product",
                            images: product.image?.url ? [product.image.url] : [],
                        },
                        unit_amount: Math.round(item.unitPrice * 100),
                    },
                    quantity: item.quantity,
                });
            }
        } else if (order.product) {
            const product = order.product || {};
            lineItems.push({
                price_data: {
                    currency: PAYMENT_CONFIG.getCurrency(),
                    product_data: {
                        name: product.name || "Product",
                        images: product.image?.url ? [product.image.url] : [],
                    },
                    unit_amount: Math.round((order.product.price || 0) * 100),
                },
                quantity: order.quantity || 1,
            });
        }

        if (order.shippingCost && order.shippingCost > 0) {
            lineItems.push({
                price_data: {
                    currency: PAYMENT_CONFIG.getCurrency(),
                    product_data: {
                        name: "Shipping",
                    },
                    unit_amount: Math.round(order.shippingCost * 100),
                },
                quantity: 1,
            });
        }

        return lineItems;
    }

    /**
     * Get order by Stripe session ID
     */
    async getOrderBySessionId(sessionId) {
        try {
            const session = await stripe.checkout.sessions.retrieve(sessionId);
            const orderId = session.metadata?.orderId;
            if (!orderId) {
                throw new AppError(httpStatus.NOT_FOUND, "Order not found for session");
            }
            return orderService.getOrderById(orderId);
        } catch (error) {
            if (error instanceof AppError) throw error;
            logger.error(`Failed to retrieve session ${sessionId}: ${error.message}`);
            throw new AppError(
                httpStatus.INTERNAL_SERVER_ERROR,
                "Failed to verify payment session"
            );
        }
    }

    /**
     * Authoritative Stripe Payment Reconciliation.
     *
     * Queries Stripe Checkout Session / Payment Intent directly, verifies
     * order association, amount, and currency, and transitions the Order
     * idempotently without ever downgrading a paid or refunded order.
     */
    async verifyPaymentStatus(orderId, { source = "status_check" } = {}) {
        const order = await orderService.getOrderById(orderId);
        if (!order) {
            throw new AppError(httpStatus.NOT_FOUND, "Order not found");
        }

        // Terminal paid/refunded states are NEVER downgraded
        if (
            order.paymentStatus === PAYMENT_STATUS.SUCCEEDED ||
            order.paymentStatus === PAYMENT_STATUS.REFUNDED ||
            order.paymentStatus === PAYMENT_STATUS.PARTIAL_REFUNDED
        ) {
            return {
                status: order.paymentStatus,
                order,
                verified: true,
                canRetry: false,
            };
        }

        // Track reconciliation attempt timestamp & count
        try {
            await Order.updateOne(
                { _id: orderId },
                {
                    $set: { lastReconciledAt: new Date() },
                    $inc: { reconciliationAttempts: 1 },
                }
            );
        } catch {}

        // 1. Reconcile via Stripe Checkout Session if present
        if (order.stripeSessionId) {
            try {
                const checkoutSession = await stripe.checkout.sessions.retrieve(
                    order.stripeSessionId,
                    { expand: ["payment_intent"] }
                );

                // Verify session metadata.orderId exists and matches this exact Order
                const sessionOrderId = checkoutSession.metadata?.orderId;
                if (
                    !sessionOrderId ||
                    sessionOrderId.toString() !== orderId.toString()
                ) {
                    logger.warn(
                        `[PaymentReconciliation] Rejected Stripe session for order ${orderId}: missing or mismatched metadata.orderId (source: ${source})`
                    );
                    throw new AppError(
                        httpStatus.BAD_REQUEST,
                        "Stripe session metadata.orderId is missing or does not match this order",
                        "PAYMENT_ORDER_MISMATCH"
                    );
                }

                const paymentIntentObj =
                    typeof checkoutSession.payment_intent === "object" && checkoutSession.payment_intent
                        ? checkoutSession.payment_intent
                        : null;
                const paymentIntentId = paymentIntentObj?.id || checkoutSession.payment_intent || null;
                const stripeCustomerEmail =
                    checkoutSession.customer_details?.email ||
                    checkoutSession.customer_email ||
                    paymentIntentObj?.receipt_email ||
                    null;

                // Persist PaymentIntent ID as soon as Stripe provides it
                if (paymentIntentId && !order.stripePaymentIntentId) {
                    await Order.updateOne(
                        { _id: orderId },
                        { $set: { stripePaymentIntentId: paymentIntentId } }
                    );
                }

                // Case A: Authoritatively PAID on Stripe
                if (checkoutSession.payment_status === "paid") {
                    const effectivePiId = paymentIntentId || `session_${checkoutSession.id}`;
                    await orderService.confirmPaymentAndAssignTag(
                        orderId,
                        effectivePiId,
                        stripeCustomerEmail,
                        {
                            amountTotalCents:
                                typeof checkoutSession.amount_total === "number"
                                    ? checkoutSession.amount_total
                                    : undefined,
                            currency: checkoutSession.currency || undefined,
                            sessionId: checkoutSession.id,
                            source,
                        }
                    );

                    logger.info(
                        `[PaymentReconciliation] Order ${orderId} reconciled as PAID via Checkout Session (source: ${source})`
                    );

                    const updated = await orderService.getOrderById(orderId);
                    return {
                        status: PAYMENT_STATUS.SUCCEEDED,
                        order: updated,
                        verified: true,
                        canRetry: false,
                    };
                }

                // Case B: Session expired -> safely cancelled (retry allowed)
                if (checkoutSession.status === "expired") {
                    await orderService.recordPaymentStatusTransition(
                        orderId,
                        PAYMENT_STATUS.CANCELLED,
                        {
                            source,
                            stripeSessionId: checkoutSession.id,
                            stripePaymentIntentId: paymentIntentId,
                            note: "Stripe Checkout Session expired",
                        }
                    );
                    const updated = await orderService.getOrderById(orderId);
                    return {
                        status: updated.paymentStatus,
                        order: updated,
                        verified: true,
                        canRetry: updated.paymentStatus === PAYMENT_STATUS.CANCELLED,
                    };
                }

                // Case C: PaymentIntent is processing or async payment submitted
                if (
                    checkoutSession.status === "complete" ||
                    paymentIntentObj?.status === "processing" ||
                    paymentIntentObj?.status === "requires_capture" ||
                    paymentIntentObj?.status === "requires_action"
                ) {
                    await orderService.recordPaymentStatusTransition(
                        orderId,
                        PAYMENT_STATUS.PROCESSING,
                        {
                            source,
                            stripeSessionId: checkoutSession.id,
                            stripePaymentIntentId: paymentIntentId,
                            note: `Stripe payment processing (${paymentIntentObj?.status || checkoutSession.status})`,
                        }
                    );
                    const updated = await orderService.getOrderById(orderId);
                    return {
                        status: updated.paymentStatus,
                        order: updated,
                        verified: true,
                        canRetry: false,
                    };
                }

                // Case D: PaymentIntent explicitly failed
                if (
                    paymentIntentObj?.status === "requires_payment_method" &&
                    paymentIntentObj?.last_payment_error
                ) {
                    await orderService.recordPaymentStatusTransition(
                        orderId,
                        PAYMENT_STATUS.FAILED,
                        {
                            source,
                            stripeSessionId: checkoutSession.id,
                            stripePaymentIntentId: paymentIntentId,
                            note: paymentIntentObj.last_payment_error.message || "Payment attempt failed",
                        }
                    );
                    const updated = await orderService.getOrderById(orderId);
                    return {
                        status: updated.paymentStatus,
                        order: updated,
                        verified: true,
                        canRetry: updated.paymentStatus === PAYMENT_STATUS.FAILED,
                    };
                }

                // Case E: Session is still open on Stripe (pending customer completion)
                if (checkoutSession.status === "open") {
                    return {
                        status: order.paymentStatus,
                        order,
                        verified: true,
                        canRetry: false,
                        openSessionId: checkoutSession.id,
                        openSessionUrl: checkoutSession.url || null,
                    };
                }
            } catch (sessionError) {
                if (sessionError instanceof AppError) throw sessionError;
                logger.error(`Failed to reconcile Stripe session for order ${orderId}: ${sessionError.message}`);
                return {
                    status: order.paymentStatus,
                    order,
                    verified: false,
                    canRetry: false,
                    error: "Unable to reach Stripe to verify payment status",
                };
            }
        }

        // 2. Fallback: Reconcile directly via Stripe PaymentIntent ID if present
        const activePaymentIntentId = order.stripePaymentIntentId;
        if (activePaymentIntentId) {
            try {
                const paymentIntent = await stripe.paymentIntents.retrieve(
                    activePaymentIntentId
                );

                if (
                    paymentIntent.metadata?.orderId &&
                    paymentIntent.metadata.orderId.toString() !== orderId.toString()
                ) {
                    throw new AppError(
                        httpStatus.BAD_REQUEST,
                        "Stripe payment intent does not match this order",
                        "PAYMENT_ORDER_MISMATCH"
                    );
                }

                if (paymentIntent.status === "succeeded") {
                    await orderService.confirmPaymentAndAssignTag(
                        orderId,
                        activePaymentIntentId,
                        paymentIntent.receipt_email || null,
                        {
                            amountTotalCents:
                                typeof paymentIntent.amount_received === "number" && paymentIntent.amount_received > 0
                                    ? paymentIntent.amount_received
                                    : paymentIntent.amount,
                            currency: paymentIntent.currency || undefined,
                            source,
                        }
                    );
                    logger.info(
                        `[PaymentReconciliation] Order ${orderId} reconciled as PAID via PaymentIntent (source: ${source})`
                    );
                    const updated = await orderService.getOrderById(orderId);
                    return {
                        status: PAYMENT_STATUS.SUCCEEDED,
                        order: updated,
                        verified: true,
                        canRetry: false,
                    };
                }

                const statusMap = {
                    requires_payment_method: paymentIntent.last_payment_error
                        ? PAYMENT_STATUS.FAILED
                        : PAYMENT_STATUS.PENDING,
                    requires_confirmation: PAYMENT_STATUS.PROCESSING,
                    requires_action: PAYMENT_STATUS.PROCESSING,
                    processing: PAYMENT_STATUS.PROCESSING,
                    requires_capture: PAYMENT_STATUS.PROCESSING,
                    canceled: PAYMENT_STATUS.CANCELLED,
                };

                const mappedStatus = statusMap[paymentIntent.status] || PAYMENT_STATUS.PENDING;

                if (mappedStatus !== order.paymentStatus) {
                    await orderService.recordPaymentStatusTransition(orderId, mappedStatus, {
                        source,
                        stripePaymentIntentId: activePaymentIntentId,
                        note: `Reconciled from PaymentIntent status: ${paymentIntent.status}`,
                    });
                }

                const updated = await orderService.getOrderById(orderId);
                return {
                    status: updated.paymentStatus,
                    order: updated,
                    verified: true,
                    canRetry:
                        updated.paymentStatus === PAYMENT_STATUS.FAILED ||
                        updated.paymentStatus === PAYMENT_STATUS.CANCELLED,
                };
            } catch (error) {
                if (error instanceof AppError) throw error;
                logger.error(`Failed to reconcile PaymentIntent for order ${orderId}: ${error.message}`);
                return {
                    status: order.paymentStatus,
                    order,
                    verified: false,
                    canRetry: false,
                    error: "Failed to verify payment status",
                };
            }
        }

        // Order has no Stripe session or payment intent yet
        return {
            status: order.paymentStatus,
            order,
            verified: true,
            canRetry:
                order.paymentStatus === PAYMENT_STATUS.FAILED ||
                order.paymentStatus === PAYMENT_STATUS.CANCELLED,
        };
    }

    /**
     * Handle payment cancellation (Fail-closed against Stripe)
     */
    async handleCancellation(orderId) {
        const order = await orderService.getOrderById(orderId);
        if (!order) {
            throw new AppError(httpStatus.NOT_FOUND, "Order not found");
        }

        if (
            order.paymentStatus === PAYMENT_STATUS.SUCCEEDED ||
            order.paymentStatus === "paid" ||
            order.paymentStatus === "succeeded"
        ) {
            throw new AppError(
                httpStatus.BAD_REQUEST,
                "Cannot cancel a completed payment"
            );
        }

        if (order.paymentStatus === PAYMENT_STATUS.CANCELLED && order.fulfillmentStatus === "cancelled") {
            return order;
        }

        if (order.stripeSessionId) {
            try {
                const checkoutSession = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
                if (checkoutSession && (checkoutSession.payment_status === "paid" || checkoutSession.status === "complete")) {
                    throw new AppError(
                        httpStatus.BAD_REQUEST,
                        "Payment has already succeeded on Stripe. Cancellation rejected."
                    );
                }
            } catch (stripeErr) {
                if (stripeErr instanceof AppError) throw stripeErr;
                logger.error(`[handleCancellation] Stripe API failure for order ${orderId}: ${stripeErr.message}`);
                throw new AppError(
                    httpStatus.SERVICE_UNAVAILABLE,
                    "Payment status could not be verified with payment provider. Please retry in a moment."
                );
            }
        }

        const nonCancellablePaymentStatuses = [
            PAYMENT_STATUS.SUCCEEDED,
            "paid",
            "succeeded",
            "refunded",
            "partial_refunded",
        ];

        const updatedOrder = await Order.findOneAndUpdate(
            {
                _id: orderId,
                paymentStatus: { $nin: nonCancellablePaymentStatuses },
            },
            {
                $set: {
                    paymentStatus: PAYMENT_STATUS.CANCELLED,
                    fulfillmentStatus: "cancelled",
                    cancelledAt: new Date(),
                    cancellationReason: "Payment cancelled by customer",
                },
                $push: {
                    paymentAuditLog: {
                        fromStatus: order.paymentStatus,
                        toStatus: PAYMENT_STATUS.CANCELLED,
                        source: "customer_cancel",
                        stripeSessionId: order.stripeSessionId || null,
                        note: "Payment cancelled by customer",
                        at: new Date(),
                    },
                },
            },
            {
                new: true,
                runValidators: true,
            }
        ).lean();

        if (!updatedOrder) {
            const reloadedOrder = await orderService.getOrderById(orderId);
            if (
                reloadedOrder.paymentStatus === PAYMENT_STATUS.SUCCEEDED ||
                reloadedOrder.paymentStatus === "paid" ||
                reloadedOrder.paymentStatus === "succeeded"
            ) {
                throw new AppError(
                    httpStatus.BAD_REQUEST,
                    "Payment completed while processing cancellation. Cancellation rejected."
                );
            }
            return reloadedOrder;
        }

        return updatedOrder;
    }
}

export default new PaymentService();
