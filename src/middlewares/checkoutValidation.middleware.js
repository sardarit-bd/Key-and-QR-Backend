import Joi from "joi";
import AppError from "../utils/AppError.js";
import httpStatus from "../constants/httpStatus.js";

const giftMessageEntryValidation = Joi.object({
    tagIndex: Joi.number().min(1).required(),
    recipientName: Joi.string().max(100).allow(null, ""),
    message: Joi.string().max(500).required(),
});

// Item shape used by the multi-product cart flow (Checkout.jsx -> buildCheckoutPayload)
const cartItemSchema = Joi.object({
    product: Joi.string(),
    productId: Joi.string(),
    quantity: Joi.number().min(1).default(1),
    unitPrice: Joi.number().min(0),
    subtotal: Joi.number().min(0),
    purchaseType: Joi.string().valid("self", "gift").default("self"),
    giftOption: Joi.string().valid("same", "different").default("same"),
    giftMessage: Joi.string().max(500).allow(null, ""),
    giftSenderName: Joi.string().max(100).allow(null, ""),
    giftMessages: Joi.array().items(giftMessageEntryValidation).optional(),
}).or("product", "productId"); // at least one of these must be present

const guestCheckoutSchema = Joi.object({
    // Support existing order flow (checkout for an already-created order)
    orderId: Joi.string(),

    // Multi-product cart flow
    items: Joi.array().items(cartItemSchema).min(1),

    // Legacy / single-product flow. Not required when `items` or `orderId` is present.
    productId: Joi.string(),
    quantity: Joi.number().min(1).default(1),
    purchaseType: Joi.string().valid("self", "gift").default("self"),
    giftOption: Joi.string().valid("same", "different").default("same"),
    giftMessage: Joi.string().max(500).allow(null, ""),
    giftSenderName: Joi.string().max(100).allow(null, ""),
    giftMessages: Joi.array().items(giftMessageEntryValidation).optional(),

    // Nested shape (preferred) — email is optional because Stripe Hosted Checkout collects it directly for guests
    guestCustomer: Joi.object({
        fullName: Joi.string().min(2).max(100).required(),
        email: Joi.string().email().allow(null, "").optional(),
        phone: Joi.string().allow(null, ""),
    }),

    shippingAddress: Joi.object({
        fullName: Joi.string().min(2).max(100).required(),
        email: Joi.string().email().allow(null, "").optional(),
        phone: Joi.string().allow(null, ""),
        address: Joi.string().required(),
        city: Joi.string().required(),
        state: Joi.string().max(100).allow(null, ""),
        postalCode: Joi.string().required(),
        country: Joi.string().required(),
    }),

    // Flat shape - this is what Checkout.jsx actually sends today.
    // We accept it here and normalize it into guestCustomer/shippingAddress below.
    fullName: Joi.string().min(2).max(100),
    email: Joi.string().email().allow(null, "").optional(),
    phone: Joi.string().allow(null, ""),
    address: Joi.string(),
    city: Joi.string(),
    state: Joi.string().max(100).allow(null, ""),
    postalCode: Joi.string(),
    country: Joi.string(),
})
    .or("productId", "items", "orderId")
    .unknown(true); // don't drop fields the service layer still relies on (e.g. unitPrice inside items is validated separately)

export const validateCheckout = (req, res, next) => {
    const isGuest = !req.user?.userId;
    const body = req.body || {};

    const { error, value } = guestCheckoutSchema.validate(body, {
        context: { isGuest },
        abortEarly: false,
        stripUnknown: false,
    });

    if (error) {
        return res.status(400).json({
            success: false,
            message: "Validation failed",
            data: error.details.map((detail) => detail.message),
        });
    }

    // Normalize flat fields -> nested guestCustomer / shippingAddress
    // so downstream code (and the guest-required check below) has one consistent shape.
    const hasFlatAddress = value.fullName || value.address || value.city || value.postalCode || value.country;

    if (!value.shippingAddress && (hasFlatAddress || value.email)) {
        value.shippingAddress = {
            fullName: value.fullName,
            email: value.email,
            phone: value.phone,
            address: value.address,
            city: value.city,
            state: value.state || null,
            postalCode: value.postalCode,
            country: value.country,
        };
    }

    if (!value.guestCustomer && isGuest && (value.fullName || value.email)) {
        value.guestCustomer = {
            fullName: value.fullName || null,
            email: value.email || null,
            phone: value.phone || null,
        };
    }

    // Guests must end up with a full shipping address (email is collected by Stripe Hosted Checkout if not already known).
    if (isGuest) {
        const missing = [];
        if (
            !value.shippingAddress?.fullName ||
            !value.shippingAddress?.address ||
            !value.shippingAddress?.city ||
            !value.shippingAddress?.postalCode ||
            !value.shippingAddress?.country
        ) {
            missing.push('"shippingAddress" is required');
        }

        if (missing.length > 0) {
            return res.status(400).json({
                success: false,
                message: "Validation failed",
                data: missing,
            });
        }
    }

    // `items` require a productId or orderId when it's a single-product legacy request
    if (!value.items && !value.productId && !value.orderId) {
        return res.status(400).json({
            success: false,
            message: "Validation failed",
            data: ['"productId" or "items" is required'],
        });
    }

    // Enforce USA-only domestic shipping
    const rawCountry = value.shippingAddress?.country || value.country || null;
    if (rawCountry) {
        const normalizedCountry = rawCountry.toString().trim().toUpperCase();
        const ALLOWED_US_VALUES = new Set(["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"]);
        if (!ALLOWED_US_VALUES.has(normalizedCountry)) {
            return res.status(400).json({
                success: false,
                message: "Domestic shipping is currently available within the United States (USA) only.",
                data: ['"shippingAddress.country" must be United States (US)'],
            });
        }
        if (value.shippingAddress) {
            value.shippingAddress.country = "US";
        }
        value.country = "US";
    }

    // Validate required gift message when purchasing as a gift (From / giftSenderName remains optional)
    const giftItems = Array.isArray(value.items)
        ? value.items.filter((i) => i.purchaseType === "gift")
        : [];
    const hasRootGift = value.purchaseType === "gift";
    if (!value.orderId && (hasRootGift || giftItems.length > 0)) {
        const hasValidRootMsg =
            typeof value.giftMessage === "string" && value.giftMessage.trim().length > 0;
        const hasValidRootMsgs =
            Array.isArray(value.giftMessages) &&
            value.giftMessages.length > 0 &&
            value.giftMessages.every((m) => typeof m.message === "string" && m.message.trim().length > 0);

        if (giftItems.length > 0) {
            for (const gi of giftItems) {
                const itemHasMsg =
                    typeof gi.giftMessage === "string" && gi.giftMessage.trim().length > 0;
                const itemHasMsgs =
                    gi.giftOption === "different" &&
                    Array.isArray(gi.giftMessages) &&
                    gi.giftMessages.length > 0 &&
                    gi.giftMessages.every((m) => typeof m.message === "string" && m.message.trim().length > 0);
                if (!itemHasMsg && !itemHasMsgs && !hasValidRootMsg && !hasValidRootMsgs) {
                    return res.status(400).json({
                        success: false,
                        message: "A gift message is required for gift orders.",
                        data: ['"giftMessage" is required for gift items'],
                    });
                }
            }
        } else if (!hasValidRootMsg && !hasValidRootMsgs) {
            return res.status(400).json({
                success: false,
                message: "A gift message is required for gift orders.",
                data: ['"giftMessage" is required for gift orders'],
            });
        }
    }

    req.body = value;
    next();
};