import MusicAsset from "./music.model.js";

const escapeRegex = (str = "") =>
  String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const create = async (data) => {
  return MusicAsset.create(data);
};

const findById = async (id) => {
  return MusicAsset.findById(id).populate("uploadedBy", "name email").lean();
};

const findByHash = async (fileHash) => {
  return MusicAsset.findOne({ fileHash }).populate("uploadedBy", "name email").lean();
};

const findAllPaginated = async ({
  page = 1,
  limit = 20,
  search = "",
  category = null,
  status = "active",
}) => {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (safePage - 1) * safeLimit;

  const filter = {};

  if (status && status !== "all") {
    filter.status = status === "archived" ? "archived" : "active";
  }

  if (category && category !== "all") {
    filter.category = { $regex: new RegExp(`^${escapeRegex(category.trim())}$`, "i") };
  }

  if (search && search.trim()) {
    const escaped = escapeRegex(search.trim());
    const regex = new RegExp(escaped, "i");
    filter.$or = [
      { title: regex },
      { originalName: regex },
      { category: regex },
    ];
  }

  const [items, total] = await Promise.all([
    MusicAsset.find(filter)
      .populate("uploadedBy", "name email")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    MusicAsset.countDocuments(filter),
  ]);

  return {
    data: items,
    meta: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit) || 1,
    },
  };
};

const updateById = async (id, data) => {
  return MusicAsset.findByIdAndUpdate(id, data, {
    new: true,
    runValidators: true,
  })
    .populate("uploadedBy", "name email")
    .lean();
};

const deleteById = async (id) => {
  return MusicAsset.findByIdAndDelete(id).lean();
};

export default {
  create,
  findById,
  findByHash,
  findAllPaginated,
  updateById,
  deleteById,
};
