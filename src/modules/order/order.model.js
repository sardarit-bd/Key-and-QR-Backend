import mongoose from "mongoose";

const giftMessageEntrySchema = new mongoose.Schema(
    {
        tagIndex: {
            type: Number,
            required: true,
            min: 1,
        },
        recipientName: {
            type: String,
            default: null,
            trim: true,
            maxlength: 100,
        },
        message: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500,
        },
        assignedTag: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Tag",
            default: null,
        },
        quote: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Quote",
            default: null,
        },
    },
    { _id: true }
);

const orderItemSchema = new mongoose.Schema(
    {
        product: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Product",
            required: true,
        },
        quantity: {
            type: Number,
            required: true,
            min: 1,
        },
        unitPrice: {
            type: Number,
            required: true,
            min: 0,
        },
        subtotal: {
            type: Number,
            required: true,
            min: 0,
        },
        purchaseType: {
            type: String,
            enum: ["self", "gift"],
            default: "self",
        },
        giftOption: {
            type: String,
            enum: ["same", "different"],
            default: "same",
        },
        giftMessage: {
            type: String,
            default: null,
        },
        giftMessages: {
            type: [giftMessageEntrySchema],
            default: [],
        },
        assignedTags: {
            type: [mongoose.Schema.Types.ObjectId],
            ref: "Tag",
            default: [],
        },
    },
    { _id: true }
);

const guestCustomerSchema = new mongoose.Schema(
    {
        fullName: {
            type: String,
            required: false,
            trim: true,
        },
        email: {
            type: String,
            required: false,
            lowercase: true,
            trim: true,
        },
        phone: {
            type: String,
            default: null,
            trim: true,
        },
    },
    { _id: false }
);

// ✅ LEGACY: Assigned tag schema (kept for backward compatibility)
const assignedTagSchema = new mongoose.Schema(
    {
        tag: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Tag",
            required: true,
        },
        assignedAt: {
            type: Date,
            default: Date.now,
        },
        assignedBy: {
            type: String,
            enum: ["auto", "admin"],
            default: "auto",
        },
    },
    { _id: false }
);

const orderSchema = new mongoose.Schema(
    {
        // ============================================================
        // USER
        // ============================================================
        
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: false,
            index: true,
        },

        guestCustomer: {
            type: guestCustomerSchema,
            default: null,
        },

        isGuestOrder: {
            type: Boolean,
            default: false,
        },

        // ============================================================
        // 🆕 ITEMS - NEW MULTI-PRODUCT SUPPORT
        // ============================================================
        
        items: {
            type: [orderItemSchema],
            default: [],
            validate: {
                validator: function(items) {
                    return items && items.length > 0;
                },
                message: "Order must have at least one item",
            },
        },

        // ============================================================
        // LEGACY FIELDS - Kept for backward compatibility
        // ============================================================
        
        // ⚠️ DEPRECATED: Use items[].product instead
        product: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Product",
            default: null,
        },

        // ⚠️ DEPRECATED: Use items[].quantity instead
        quantity: {
            type: Number,
            default: 1,
            min: 1,
        },

        // ⚠️ DEPRECATED: Use items[].assignedTags instead
        assignedTag: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Tag",
            default: null,
        },

        assignedTags: {
            type: [assignedTagSchema],
            default: [],
        },

        tagAssignmentStatus: {
            type: String,
            enum: ["none", "pending_assignment", "partial", "complete"],
            default: "none",
            index: true,
        },

        // ============================================================
        // ORDER DETAILS
        // ============================================================
        
        purchaseType: {
            type: String,
            enum: ["self", "gift"],
            default: "self",
        },

        // Legacy gift message (kept for backward compatibility)
        giftMessage: {
            type: String,
            default: null,
        },

        giftOption: {
            type: String,
            enum: ["same", "different"],
            default: "same",
        },

        giftMessages: {
            type: [giftMessageEntrySchema],
            default: [],
        },

        giftMessageStatus: {
            type: String,
            enum: ["none", "pending", "partially_approved", "approved", "partially_rejected", "rejected"],
            default: "none",
        },

        // Derived per-unit gift counters (recomputed deterministically by giftWorkflowService)
        giftSummary: {
            total: { type: Number, default: 0 },
            pending: { type: Number, default: 0 },
            approved: { type: Number, default: 0 },
            rejected: { type: Number, default: 0 },
            cancelled: { type: Number, default: 0 },
            assigned: { type: Number, default: 0 },
        },

        giftMessageReviewedAt: {
            type: Date,
            default: null,
        },

        giftMessageAdminNote: {
            type: String,
            default: null,
        },

        shippingAddress: {
            fullName: { type: String, required: false, default: null },
            email: { type: String, required: false, default: null },
            phone: { type: String, default: null },
            address: { type: String, default: null },
            city: { type: String, default: null },
            state: { type: String, default: null },
            postalCode: { type: String, default: null },
            country: { type: String, default: null },
        },

        giftStatus: {
            type: String,
            enum: ["none", "pending_claim", "partially_claimed", "claimed"],
            default: "none",
        },

        giftClaimedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },

        giftSenderName: {
            type: String,
            default: null,
            trim: true,
        },

        quote: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Quote",
            default: null,
            index: true,
        },

        giftClaimedAt: {
            type: Date,
            default: null,
        },

        // ============================================================
        // FINANCIAL
        // ============================================================
        
        subtotal: {
            type: Number,
            required: true,
            min: 0,
        },

        giftFee: {
            type: Number,
            default: 0,
            min: 0,
        },

        shippingCost: {
            type: Number,
            default: 0,
            min: 0,
        },

        discount: {
            type: Number,
            default: 0,
            min: 0,
        },

        grandTotal: {
            type: Number,
            required: true,
            min: 0,
        },

        // ============================================================
        // PAYMENT
        // ============================================================
        
        paymentStatus: {
            type: String,
            enum: ["pending", "processing", "paid", "cancelled", "refunded", "partial_refunded", "failed", "abandoned"],
            default: "pending",
        },

        fulfillmentStatus: {
            type: String,
            enum: [
                "pending",
                "partially_assigned",
                "assigned",
                "shipped",
                "delivered",
                "cancelled",
                "returned",
            ],
            default: "pending",
        },

        stripePaymentIntentId: {
            type: String,
            default: null,
        },

        stripeSessionId: {
            type: String,
            default: null,
        },

        idempotencyKey: {
            type: String,
            default: null,
        },

        idempotencyPayloadHash: {
            type: String,
            default: null,
        },

        stripeSessionIdempotencyKey: {
            type: String,
            default: null,
        },

        lastReconciledAt: {
            type: Date,
            default: null,
        },

        reconciliationAttempts: {
            type: Number,
            default: 0,
        },

        paymentAuditLog: {
            type: [
                {
                    fromStatus: { type: String, default: null },
                    toStatus: { type: String, required: true },
                    source: { type: String, default: "system" },
                    eventId: { type: String, default: null },
                    stripeSessionId: { type: String, default: null },
                    stripePaymentIntentId: { type: String, default: null },
                    note: { type: String, default: null },
                    at: { type: Date, default: Date.now },
                },
            ],
            default: [],
        },

        // ============================================================
        // TRANSACTIONAL EMAIL IDEMPOTENCY TRACKING
        // ============================================================

        emailsSent: {
            orderConfirmation: { type: Boolean, default: false },
            adminNewOrderAlert: { type: Boolean, default: false },
            shippingConfirmation: { type: Boolean, default: false },
        },

        // ============================================================
        // INVENTORY TRACKING
        // ============================================================

        isStockDeducted: {
            type: Boolean,
            default: false,
            index: true,
        },

        stockDeductedAt: {
            type: Date,
            default: null,
        },

        // ============================================================
        // REFUND & RETURN
        // ============================================================
        
        refundStatus: {
            type: String,
            enum: [
                "none",
                "requested",
                "approved",
                "processing",
                "completed",
                "rejected",
            ],
            default: "none",
        },

        refundAmount: {
            type: Number,
            default: 0,
        },

        refundReason: {
            type: String,
            default: null,
        },

        refundRequestedAt: {
            type: Date,
            default: null,
        },

        refundProcessedAt: {
            type: Date,
            default: null,
        },

        refundTransactionId: {
            type: String,
            default: null,
        },

        cancellationReason: {
            type: String,
            default: null,
        },

        cancelledAt: {
            type: Date,
            default: null,
        },

        cancelledBy: {
            type: String,
            enum: ["user", "admin"],
            default: null,
        },

        returnStatus: {
            type: String,
            enum: [
                "none",
                "requested",
                "approved",
                "shipped",
                "received",
                "completed",
                "rejected",
            ],
            default: "none",
        },

        returnReason: {
            type: String,
            default: null,
        },

        returnRequestedAt: {
            type: Date,
            default: null,
        },

        returnApprovedAt: {
            type: Date,
            default: null,
        },

        returnShippedAt: {
            type: Date,
            default: null,
        },

        returnReceivedAt: {
            type: Date,
            default: null,
        },

        returnTrackingNumber: {
            type: String,
            default: null,
        },

        orderSource: {
            type: String,
            enum: ["website", "etsy", "tiktok", "other", "manual"],
            default: "website",
            index: true,
        },

        deliveredAt: {
            type: Date,
            default: null,
        },
    },
    { timestamps: true }
);

// ============================================================
// INDEXES
// ============================================================

// Legacy indexes
orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ fulfillmentStatus: 1 });
orderSchema.index({ paymentStatus: 1 });
orderSchema.index({ paymentStatus: 1, createdAt: -1 });

// NEW: Items indexes
orderSchema.index({ "items.product": 1 });
orderSchema.index({ "items.assignedTags": 1 });

// Guest indexes
orderSchema.index({ isGuestOrder: 1 });
orderSchema.index({ "guestCustomer.email": 1 });

// Checkout idempotency unique index (partial: only enforces uniqueness on non-null strings, backward-compatible with legacy orders)
orderSchema.index(
    { idempotencyKey: 1 },
    {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: "string" } },
    }
);

// NEW: Virtuals
orderSchema.virtual('hasMultipleItems').get(function() {
    return this.items && this.items.length > 1;
});

orderSchema.virtual('isLegacyOrder').get(function() {
    return !this.items || this.items.length === 0;
});

orderSchema.virtual('totalQuantity').get(function() {
    if (this.items && this.items.length > 0) {
        return this.items.reduce((sum, item) => sum + item.quantity, 0);
    }
    return this.quantity || 1;
});

orderSchema.virtual('itemCount').get(function() {
    if (this.items && this.items.length > 0) {
        return this.items.length;
    }
    return 1;
});

// Method to get all tags from order
orderSchema.methods.getAllTags = async function() {
    const tags = [];
    const seenIds = new Set();

    // 1. Get from items
    if (this.items && this.items.length > 0) {
        for (const item of this.items) {
            if (item.assignedTags && item.assignedTags.length > 0) {
                for (const tagId of item.assignedTags) {
                    const idStr = tagId?._id?.toString() || tagId?.toString();
                    if (idStr && !seenIds.has(idStr)) {
                        seenIds.add(idStr);
                        tags.push(tagId?._id || tagId);
                    }
                }
            }
        }
    }

    // 2. Get from top-level assignedTags array
    if (this.assignedTags && this.assignedTags.length > 0) {
        for (const item of this.assignedTags) {
            const tagRef = item?.tag?._id || item?.tag || item;
            const idStr = tagRef?.toString();
            if (idStr && !seenIds.has(idStr)) {
                seenIds.add(idStr);
                tags.push(tagRef);
            }
        }
    }

    // 3. Legacy: single assignedTag
    if (this.assignedTag) {
        const idStr = this.assignedTag?._id?.toString() || this.assignedTag?.toString();
        if (idStr && !seenIds.has(idStr)) {
            seenIds.add(idStr);
            tags.push(this.assignedTag);
        }
    }

    // 4. Fallback: Find tags where assignedOrderId points to this order
    if (tags.length === 0) {
        const Tag = mongoose.model("Tag");
        const foundTags = await Tag.find({ assignedOrderId: this._id, isActive: true });
        for (const t of foundTags) {
            const idStr = t._id.toString();
            if (!seenIds.has(idStr)) {
                seenIds.add(idStr);
                tags.push(t._id);
            }
        }
    }

    return tags;
};

// NEW: Method to check if all tags are assigned
orderSchema.methods.hasAllRequiredTags = function() {
    const totalTags = this.getAllTags().length;
    const totalItems = this.items?.length || 1;
    return totalTags >= totalItems;
};

const Order = mongoose.model("Order", orderSchema);

export default Order;