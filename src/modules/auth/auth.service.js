import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User, SuperAdmin, Role } from '../../models/index.js';
import { sendOTPEmail } from '../../helpers/email.helper.js';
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
 * Fetch permissionsList directly from the Role table in MongoDB
 */
export const getUserPermissionsList = async (user, isSuperAdmin = false) => {
  // If Super Admin
  if (isSuperAdmin) {
    const adminRole = await Role.findOne({ name: 'Admin' }).lean();
    if (Array.isArray(adminRole?.permissionsList) && adminRole.permissionsList.length > 0) {
      return adminRole.permissionsList;
    }
    return [
      'view_assigned_leads',
      'view_all_leads',
      'create_edit_leads',
      'reassign_leads',
      'approve_discounts',
      'manage_team',
      'export_reports'
    ];
  }

  let roleDoc = null;
  const roleId = user?.roleId?._id || (mongoose.isValidObjectId(user?.roleId) ? user?.roleId : null);

  // 1. Fetch from Role table by roleId
  if (roleId) {
    roleDoc = await Role.findById(roleId).lean();
  }

  // 2. Fetch by populated roleId name
  if (!roleDoc && user?.roleId?.name) {
    roleDoc = await Role.findOne({ name: new RegExp(`^${user.roleId.name}$`, 'i') }).lean();
  }

  // 3. Fetch by role string name
  if (!roleDoc && typeof user?.role === 'string') {
    roleDoc = await Role.findOne({ name: new RegExp(`^${user.role}$`, 'i') }).lean();
  }

  // 4. Return permissionsList directly from the Role document in MongoDB
  if (roleDoc) {
    if (Array.isArray(roleDoc.permissionsList) && roleDoc.permissionsList.length > 0) {
      return roleDoc.permissionsList;
    }
    if (roleDoc.simplifiedPermissions && typeof roleDoc.simplifiedPermissions === 'object') {
      const activeKeys = Object.keys(roleDoc.simplifiedPermissions).filter(k => Boolean(roleDoc.simplifiedPermissions[k]));
      if (activeKeys.length > 0) return activeKeys;
    }
  }

  // Fallback defaults if role in MongoDB doesn't have permissionsList populated
  const roleName = String(roleDoc?.name || user?.roleId?.name || user?.role || '').trim().toLowerCase();
  if (roleName.includes('admin') || roleName.includes('owner')) {
    return [
      'view_assigned_leads',
      'view_all_leads',
      'create_edit_leads',
      'reassign_leads',
      'approve_discounts',
      'manage_team',
      'export_reports'
    ];
  }
  if (roleName.includes('manager')) {
    return [
      'view_assigned_leads',
      'view_all_leads',
      'create_edit_leads',
      'reassign_leads',
      'approve_discounts'
    ];
  }
  return [
    'view_assigned_leads',
    'create_edit_leads'
  ];
};

/**
 * Standardized User Data Formatter (Single source of truth for all auth responses)
 * Removes redundant/duplicate keys
 */
export const formatAuthUser = (user, isSuperAdmin = false, permissionsList = []) => {
  if (!user) return null;

  const roleName = isSuperAdmin
    ? 'Admin'
    : (user.roleId?.name || (typeof user.role === 'string' ? user.role : 'User'));

  const roleId = isSuperAdmin
    ? 'admin'
    : (user.roleId?._id?.toString() || user.roleId?.id || (typeof user.roleId === 'string' ? user.roleId : null));

  const branchData = user.branchId && typeof user.branchId === 'object' && (user.branchId._id || user.branchId.id)
    ? {
        _id: (user.branchId._id || user.branchId.id).toString(),
        name: user.branchId.name || '',
        code: user.branchId.code || ''
      }
    : null;

  const userId = (user._id || user.id).toString();
  const perms = Array.isArray(permissionsList) ? permissionsList : [];

  return {
    _id: userId,
    name: user.name || '',
    email: user.email || '',
    mobile: user.mobile || '',
    avatar: user.avatar || '',
    role: roleName,
    roleId,
    branch: branchData,
    permissions: perms,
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


  };
};

/**
 * 🔐 Verify OTP and authenticate user
 */
export const verifyPhoneOtp = async (rawPhone, otp) => {
  const cleanPhone = cleanPhoneNumber(rawPhone);
  const cleanOtp = String(otp || '').trim();

  if (!cleanPhone || cleanPhone.length !== 10) {
    const error = new Error('Please enter a valid 10-digit mobile number');
    error.statusCode = 400;
    throw error;
  }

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
  const permissionsList = await getUserPermissionsList(user, isSuperAdmin);

  user.lastLoginAt = loginDate;

  return {
    user: formatAuthUser(user, isSuperAdmin, permissionsList),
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
  const permissionsList = await getUserPermissionsList(user, isSuperAdmin);

  user.lastLoginAt = now;
  logger.info(`User logged in: ${user.email} (${roleName})`);

  return {
    user: formatAuthUser(user, isSuperAdmin, permissionsList),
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

  const permissionsList = await getUserPermissionsList(user, isSuperAdmin);
  return formatAuthUser(user, isSuperAdmin, permissionsList);
};

/**
 * ✏️ Update User Profile
 */
export const updateProfile = async (userId, data) => {
  const updateData = {};
  if (data.name) updateData.name = data.name.trim();
  if (data.mobile || data.phone) updateData.mobile = (data.mobile || data.phone).trim();
  if (typeof data.avatar !== 'undefined') updateData.avatar = data.avatar;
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

  const permissionsList = await getUserPermissionsList(user, isSuperAdmin);
  return formatAuthUser(user, isSuperAdmin, permissionsList);
};
