import express from "express";
import authRoutes from "../modules/auth/auth.routes.js";
import adminRoutes from "../modules/admin/admin.routes.js";
import categoryRoutes from "../modules/category/category.routes.js";
import productCategoryRoutes from "../modules/productCategory/productCategory.routes.js";
import productRoutes from "../modules/product/product.routes.js";
import tagRoutes from "../modules/tag/tag.routes.js";
import scanRoutes from "../modules/scan/scan.routes.js";
import quoteRoutes from "../modules/quote/quote.routes.js";
import orderRoutes from "../modules/order/order.routes.js";
import pendingQuoteRoutes from "../modules/pendingQuote/pendingQuote.routes.js";
import favoriteRoutes from "../modules/favorite/favorite.routes.js";
import subscriptionRoutes from "../modules/subscription/subscription.routes.js";
import heroRoutes from "../modules/hero/hero.route.js";
import quoteAssignmentRoutes from "../modules/quoteAssignment/quoteAssignment.routes.js";
import receivedQuoteRoutes from "../modules/received-quote/receivedQuote.routes.js";
import uploadRoutes from "../modules/upload/upload.route.js";
import dashboardRoutes from "../modules/dashboard/dashboard.routes.js";
import paymentRoutes from "../modules/payment/payment.routes.js";


const router = express.Router();

router.use("/auth", authRoutes);
router.use("/admin", adminRoutes);
router.use("/categories", categoryRoutes);
router.use("/product-categories", productCategoryRoutes);
router.use("/products", productRoutes);
router.use("/tags", tagRoutes);
router.use("/scan", scanRoutes);
router.use("/quotes", quoteRoutes);
router.use("/orders", orderRoutes);
router.use("/pending-quotes", pendingQuoteRoutes);
router.use("/favorites", favoriteRoutes);
router.use("/subscriptions", subscriptionRoutes);
router.use("/hero", heroRoutes);
router.use("/content", heroRoutes);
router.use("/quote-assignments", quoteAssignmentRoutes);
router.use("/received-quotes", receivedQuoteRoutes);
router.use("/upload", uploadRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/payment", paymentRoutes);

export default router;
