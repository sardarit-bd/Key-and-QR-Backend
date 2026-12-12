import Product from "../../models/product.model.js";
import ProductCategory from "../productCategory/productCategory.model.js";

const createProduct = async (payload) => {
  return Product.create(payload);
};

const getProductById = async (id) => {
  return Product.findById(id).populate("categoryId", "name slug");
};

const getAllProducts = async ({
  search,
  category,
  page = 1,
  limit = 10,
  isActive = true,
}) => {
  const skip = (page - 1) * limit;

  const filter = { isActive };

  if (category && category !== "all") {
    filter.categoryId = category;
  }

  if (search) {
    filter.$or = [
      { name: { $regex: search, $options: "i" } },
      { brand: { $regex: search, $options: "i" } },
    ];
  }

  const [data, total] = await Promise.all([
    Product.find(filter)
      .populate("categoryId", "name slug")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
  ]);

  return {
    meta: {
      page,
      limit,
      total,
      totalPage: Math.ceil(total / limit),
    },
    data,
  };
};

const updateProduct = async (id, payload) => {
  return Product.findByIdAndUpdate(id, payload, { returnDocument: "after" });
};

const softDeleteProduct = async (id) => {
  return Product.findByIdAndUpdate(
    id,
    {
      isActive: false,
      deletedAt: new Date(),
    },
    { returnDocument: "after" }
  );
};

const restoreProduct = async (id) => {
  return Product.findByIdAndUpdate(
    id,
    {
      isActive: true,
      deletedAt: null,
    },
    { returnDocument: "after" }
  );
};

const permanentDeleteProduct = async (id) => {
  return Product.findByIdAndDelete(id);
};

const getCategories = async () => {
  return Product.distinct("category", { isActive: true });
};

const searchProducts = async ({ q, page = 1, limit = 10 }) => {
  const skip = (page - 1) * limit;

  const filter = {
    isActive: true,
    $or: [
      { name: { $regex: q, $options: "i" } },
      { category: { $regex: q, $options: "i" } },
      { brand: { $regex: q, $options: "i" } },
    ],
  };

  const [data, total] = await Promise.all([
    Product.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ]);

  return {
    meta: {
      page,
      limit,
      total,
      totalPage: Math.ceil(total / limit),
    },
    data,
  };
};

const getRelatedProducts = async (productId, limit = 4) => {
  const product = await Product.findById(productId);
  if (!product) return [];

  return Product.find({
    _id: { $ne: productId },
    category: product.category,
    isActive: true,
  }).limit(limit);
};

const countProducts = async (filter = {}) => {
  return Product.countDocuments(filter);
};

const decreaseStock = async (id, quantity, session = null) => {
  const options = { returnDocument: "after" };
  if (session) options.session = session;
  return Product.findOneAndUpdate(
    { _id: id, stock: { $gte: quantity } },
    { $inc: { stock: -quantity } },
    options
  );
};

const increaseStock = async (id, quantity, session = null) => {
  const options = { returnDocument: "after" };
  if (session) options.session = session;
  return Product.findByIdAndUpdate(
    id,
    { $inc: { stock: quantity } },
    options
  );
};

export default {
  createProduct,
  getProductById,
  getAllProducts,
  getCategories,
  searchProducts,
  getRelatedProducts,
  updateProduct,
  softDeleteProduct,
  restoreProduct,
  permanentDeleteProduct,
  decreaseStock,
  increaseStock,
  countProducts,
};