import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User, SuperAdmin } from '../../models/index.js';
import { sendOTPEmail, sendForgotPasswordEmail, sendPasswordResetSuccessEmail } from '../../helpers/email.helper.js';
import logger from '../../helpers/logger.js';

const JWT_SECRET = process.env.JWT_SECRET || 'meeraco-crm-super-secret-key-2026';

// ==========================================
// 🛠️ SHARED HELPER FUNCTIONS (DRY)
// ==========================================

/**
 * Clean & validate 10-digit mobile number
 */
export const cleanPhoneNumber = (rawPhone) => {
  const clean = String(rawPhone || '').replace(/\D/g, '').slice(-10);
  if (!clean || clean.length !== 10) {
    const error = new Error('Please enter a valid 10-digit mobile number');
    error.statusCode = 400;
    throw error;
  }
  return clean;
};

/**
 * Find user by 10-digit mobile number across SuperAdmin and User collections
 */
export const findUserByMobile = async (cleanPhone) => {
  const phonePattern = new RegExp(`${cleanPhone}$`);
  let user = await SuperAdmin.findOne({ mobile: phonePattern });
  if (user) {
    return { user, isSuperAdmin: true };
  }
  user = await User.findOne({ mobile: phonePattern }).populate('roleId').populate('branchId');
  return { user, isSuperAdmin: false };
};

/**
 * Find user by ID across SuperAdmin and User collections
 */
export const findUserById = async (userId) => {
  let user = await SuperAdmin.findById(userId);
  if (user) {
    return { user, isSuperAdmin: true };
  }
  user = await User.findById(userId).populate('roleId').populate('branchId');
  return { user, isSuperAdmin: false };
};

/**
 * Standardized User Data Formatter (Single source of truth for all auth responses)
 * Removes redundant/duplicate keys (e.g., no phone duplicate, no redundant aliases)
 */
export const formatAuthUser = (user, isSuperAdmin = false) => {
  if (!user) return null;

  const roleName = isSuperAdmin
    ? 'Admin'
    : (user.roleId?.name || (typeof user.role === 'string' ? user.role : 'User'));

  const roleId = isSuperAdmin
    ? 'admin'
    : (user.roleId?._id?.toString() || user.roleId?.id || (typeof user.roleId === 'string' ? user.roleId : null));

  const branchData = user.branchId && typeof user.branchId === 'object' && (user.branchId._id || user.branchId.id)
    ? {
        id: (user.branchId._id || user.branchId.id).toString(),
        name: user.branchId.name || '',
        code: user.branchId.code || ''
      }
    : null;

  const userId = (user._id || user.id).toString();

  return {
    id: userId,
    name: user.name || '',
    email: user.email || '',
    mobile: user.mobile || '',
    role: roleName,
    roleId,
    branch: branchData,
    lastLoginAt: user.lastLoginAt || null
  };
};

/**
 * Generate standard JWT token
 */
export const generateAuthToken = (user, roleName) => {
  const userId = (user._id || user.id).toString();
  const branchId = user.branchId?._id?.toString() || (typeof user.branchId === 'string' ? user.branchId : null);

  return jwt.sign(
    {
      id: userId,
      userId,
      email: user.email,
      role: roleName,
      branchId
    },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

// ==========================================
// 🚀 AUTH SERVICE METHODS
// ==========================================

/**
 * 📲 Send OTP to registered mobile number
 */
export const sendPhoneOtp = async (rawPhone) => {
  const cleanPhone = cleanPhoneNumber(rawPhone);
  const { user, isSuperAdmin } = await findUserByMobile(cleanPhone);

  if (!user) {
    const error = new Error(`Mobile number +91 ${cleanPhone} is not registered. Please contact admin.`);
    error.statusCode = 404;
    throw error;
  }

  if (!isSuperAdmin && user.active === false) {
    const error = new Error('Your account is deactivated. Please contact your administrator.');
    error.statusCode = 403;
    throw error;
  }

  // Generate 6-digit OTP
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const otpExpiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes expiry

  // Store OTP in MongoDB
  const Model = isSuperAdmin ? SuperAdmin : User;
  await Model.findByIdAndUpdate(user._id, {
    $set: { otp: code, otpExpiresAt: otpExpiry }
  });

  logger.info(`[PHONE OTP STORED IN DB] Mobile: +91 ${cleanPhone} | Model: ${isSuperAdmin ? 'SuperAdmin' : 'User'} | Name: ${user.name} | OTP: ${code}`);

  if (user.email) {
    try {
      await sendOTPEmail(user.email, user.name, code);
    } catch (_) {}
  }

  return {
    mobile: cleanPhone,
    name: user.name,
    expiresIn: 600,
    message: `OTP sent successfully to +91 ${cleanPhone}`
  };
};

/**
 * 🔐 Verify OTP and authenticate user
 */
export const verifyPhoneOtp = async (rawPhone, otp) => {
  const cleanPhone = cleanPhoneNumber(rawPhone);
  const cleanOtp = String(otp || '').trim();

  if (!cleanOtp || cleanOtp.length !== 6) {
    const error = new Error('Please enter a valid 6-digit OTP');
    error.statusCode = 400;
    throw error;
  }

  const { user, isSuperAdmin } = await findUserByMobile(cleanPhone);

  if (!user) {
    const error = new Error('User not found with this mobile number');
    error.statusCode = 404;
    throw error;
  }

  if (!isSuperAdmin && user.active === false) {
    const error = new Error('Your account is deactivated. Please contact your administrator.');
    error.statusCode = 403;
    throw error;
  }

  // Verify OTP against MongoDB record or static 111111 / 222222
  const isMatchDb = Boolean(
    user.otp &&
    user.otp === cleanOtp &&
    user.otpExpiresAt &&
    new Date() <= new Date(user.otpExpiresAt)
  );
  const isStatic = cleanOtp === '111111' || cleanOtp === '222222';

  if (!isMatchDb && !isStatic) {
    const error = new Error('Invalid or expired OTP. Click "Send OTP again" to receive a new code.');
    error.statusCode = 400;
    throw error;
  }

  // Clear OTP from MongoDB upon successful verification & record lastLoginAt
  const loginDate = new Date();
  const Model = isSuperAdmin ? SuperAdmin : User;
  await Model.findByIdAndUpdate(user._id, {
    $set: { otp: null, otpExpiresAt: null, lastLoginAt: loginDate }
  });

  logger.info(`[OTP VERIFIED & CLEARED] Mobile: +91 ${cleanPhone} | User: ${user.name}`);

  const roleName = isSuperAdmin ? 'Admin' : (user.roleId?.name || 'User');
  const token = generateAuthToken(user, roleName);

  user.lastLoginAt = loginDate;

  return {
    user: formatAuthUser(user, isSuperAdmin),
    token
  };
};

/**
 * 📧 Login with Email and Password
 */
export const loginUser = async ({ email, password }) => {
  const cleanEmail = String(email || '').toLowerCase().trim();

  let user = await SuperAdmin.findOne({ email: cleanEmail });
  let isSuperAdmin = false;

  if (user) {
    isSuperAdmin = true;
  } else {
    user = await User.findOne({ email: cleanEmail }).populate('roleId').populate('branchId');
  }

  if (!user || (!user.active && !isSuperAdmin)) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    const error = new Error('Invalid email or password');
    error.statusCode = 401;
    throw error;
  }

  const now = new Date();
  const Model = isSuperAdmin ? SuperAdmin : User;
  await Model.findByIdAndUpdate(user._id, { $set: { lastLoginAt: now } });

  const roleName = isSuperAdmin ? 'Admin' : (user.roleId?.name || 'User');
  const token = generateAuthToken(user, roleName);

  user.lastLoginAt = now;
  logger.info(`User logged in: ${user.email} (${roleName})`);

  return {
    user: formatAuthUser(user, isSuperAdmin),
    token
  };
};

/**
 * 👑 Super Admin Token Generator
 */
export const generateSuperAdminToken = async () => {
  const superAdmin = await SuperAdmin.findOne();
  if (!superAdmin) {
    const error = new Error('Super Admin account not found in database');
    error.statusCode = 404;
    throw error;
  }

  const token = generateAuthToken(superAdmin, 'Admin');

  return {
    user: formatAuthUser(superAdmin, true),
    token
  };
};

/**
 * 👤 Get Authenticated User Profile
 */
export const getProfile = async (userId) => {
  const { user, isSuperAdmin } = await findUserById(userId);

  if (!user) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  return formatAuthUser(user, isSuperAdmin);
};

/**
 * ✏️ Update User Profile
 */
export const updateProfile = async (userId, data) => {
  const updateData = {};
  if (data.name) updateData.name = data.name.trim();
  if (data.mobile || data.phone) updateData.mobile = (data.mobile || data.phone).trim();
  if (data.password && data.password.trim()) {
    updateData.password = await bcrypt.hash(data.password, 10);
  }

  let user = await SuperAdmin.findById(userId);
  let isSuperAdmin = false;

  if (user) {
    isSuperAdmin = true;
    user = await SuperAdmin.findByIdAndUpdate(userId, { $set: updateData }, { new: true });
  } else {
    user = await User.findByIdAndUpdate(userId, { $set: updateData }, { new: true }).populate('roleId').populate('branchId');
  }

  if (!user) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  return formatAuthUser(user, isSuperAdmin);
};

/**
 * 🔑 Forgot Password Request
 */
export const requestPasswordReset = async (email) => {
  const cleanEmail = String(email || '').toLowerCase().trim();
  let user = await SuperAdmin.findOne({ email: cleanEmail });
  if (!user) {
    user = await User.findOne({ email: cleanEmail });
  }

  if (!user) {
    return { message: 'Reset link sent' };
  }

  const crypto = await import('crypto');
  const token = crypto.randomBytes(32).toString('hex');
  const expiry = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

  user.resetToken = token;
  user.resetTokenExpiry = expiry;
  await user.save();

  const resetUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/reset-password?token=${token}`;
  try {
    await sendForgotPasswordEmail(user.email, user.name, resetUrl);
  } catch (err) {
    logger.error(`Reset email failed: ${err.message}`);
  }

  return { message: 'Reset link sent successfully' };
};

/**
 * 🔒 Complete Password Reset
 */
export const completePasswordReset = async ({ token, password }) => {
  let user = await SuperAdmin.findOne({
    resetToken: token,
    resetTokenExpiry: { $gt: new Date() }
  });

  if (!user) {
    user = await User.findOne({
      resetToken: token,
      resetTokenExpiry: { $gt: new Date() }
    });
  }

  if (!user) {
    const error = new Error('Password reset token is invalid or has expired');
    error.statusCode = 400;
    throw error;
  }

  user.password = await bcrypt.hash(password, 10);
  user.resetToken = null;
  user.resetTokenExpiry = null;
  await user.save();

  try {
    await sendPasswordResetSuccessEmail(user.email, user.name);
  } catch (err) {
    logger.error(`Confirmation email failed: ${err.message}`);
  }

  return { message: 'Password reset successful. You may now log in.' };
};
