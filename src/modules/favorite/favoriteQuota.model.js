import mongoose from "mongoose";

/**
 * Per-user atomic product favorites quota document.
 * Provides single-document serialized reservation via conditional findOneAndUpdate
 * so concurrent addFavorite / batchAddFavorites requests can never exceed
 * FREE_PRODUCT_FAVORITES_CAP (50) for non-subscribers.
 *
 * Quote and Gift Dedication favorites are unlimited and never touch this quota.
 */
const favoriteQuotaSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            unique: true,
            index: true,
        },
        activeProductCount: {
            type: Number,
            required: true,
            default: 0,
            min: 0,
        },
    },
    { timestamps: true }
);

const FavoriteQuota = mongoose.model("FavoriteQuota", favoriteQuotaSchema);

export default FavoriteQuota;
