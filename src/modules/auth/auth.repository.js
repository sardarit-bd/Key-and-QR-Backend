import User from "../../models/user.model.js";

const findUserByEmail = async (email, includePassword = false) => {
  if (includePassword) {
    return User.findOne({ email, isDeleted: false }).select("+password");
  }
  return User.findOne({ email, isDeleted: false });
};

const findUserByEmailAnyStatus = async (email) => {
  return User.findOne({ email });
};

const findUserById = async (id) => {
  return User.findOne({ _id: id, isDeleted: false });
};

const findUserByIdWithPassword = async (id) => {
  return User.findOne({ _id: id, isDeleted: false }).select("+password");
};

const findUserByGoogleId = async (googleId) => {
  return User.findOne({ googleId, isDeleted: false });
};

const findUserByGoogleIdAnyStatus = async (googleId) => {
  return User.findOne({ googleId });
};

const findUserByAppleId = async (appleId) => {
  return User.findOne({ appleId, isDeleted: false });
};

const findUserByStripeCustomerId = async (stripeCustomerId) => {
  return User.findOne({ stripeCustomerId, isDeleted: false });
};

const createUser = async (payload) => {
  return User.create(payload);
};

const savePasswordResetToken = async (userId, passwordResetToken, passwordResetExpires) => {
  return User.findByIdAndUpdate(
    userId,
    {
      passwordResetToken,
      passwordResetExpires,
    },
    { returnDocument: 'after' }
  );
};

const findUserByResetToken = async (passwordResetToken) => {
  return User.findOne({
    passwordResetToken,
    passwordResetExpires: { $gt: new Date() },
    isDeleted: false,
  }).select("+passwordResetToken +passwordResetExpires");
};

const updatePassword = async (userId, password) => {
  return User.findByIdAndUpdate(
    userId,
    {
      password,
      passwordResetToken: null,
      passwordResetExpires: null,
    },
    { returnDocument: 'after' }
  );
};

const updateUser = async (userId, updateData) => {
  return User.findByIdAndUpdate(userId, updateData, { returnDocument: "after" });
};

// Account lockout methods
const incrementFailedLoginAttempts = async (userId) => {
  const MAX_ATTEMPTS = 5;
  const LOCK_TIME_MS = 15 * 60 * 1000; // 15 minutes

  // Step 1: Atomically increment the counter
  const updatedUser = await User.findByIdAndUpdate(
    userId,
    { $inc: { failedLoginAttempts: 1 } },
    { returnDocument: 'after', select: '+failedLoginAttempts +lockedUntil' }
  );

  if (!updatedUser) return null;

  // Step 2: If threshold reached, lock the account
  if (updatedUser.failedLoginAttempts >= MAX_ATTEMPTS) {
    return User.findByIdAndUpdate(
      userId,
      { lockedUntil: new Date(Date.now() + LOCK_TIME_MS) },
      { returnDocument: 'after' }
    );
  }

  return updatedUser;
};

const resetFailedLoginAttempts = async (userId) => {
  return User.findByIdAndUpdate(
    userId,
    {
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
    { returnDocument: 'after' }
  );
};

// Update specific fields (for stripeCustomerId)
const updateStripeCustomerId = async (userId, stripeCustomerId) => {
  return User.findByIdAndUpdate(
    userId,
    { stripeCustomerId },
    { returnDocument: 'after' }
  );
};

// Get user with subscriptions (aggregation)
const getUserWithSubscriptions = async (userId) => {
  return User.aggregate([
    { $match: { _id: userId, isDeleted: false } },
    {
      $lookup: {
        from: "subscriptions",
        localField: "_id",
        foreignField: "user",
        as: "subscriptions",
      },
    },
    {
      $project: {
        password: 0,
        passwordResetToken: 0,
        passwordResetExpires: 0,
      },
    },
  ]).then(results => results[0] || null);
};

export default {
  findUserByEmail,
  findUserByEmailAnyStatus,
  findUserById,
  findUserByIdWithPassword,
  findUserByGoogleId,
  findUserByGoogleIdAnyStatus,
  findUserByAppleId,
  findUserByStripeCustomerId,
  createUser,
  savePasswordResetToken,
  findUserByResetToken,
  updatePassword,
  updateUser,
  updateStripeCustomerId,
  getUserWithSubscriptions,
  incrementFailedLoginAttempts,
  resetFailedLoginAttempts,
};