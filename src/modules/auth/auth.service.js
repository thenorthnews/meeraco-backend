import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User, Role } from '../../models/index.js';
import { sendOTPEmail } from '../../helpers/email.helper.js';
import { sendPhoneOTPSMS } from '../../helpers/sms.helper.js';
import logger from '../../helpers/logger.js';
import { fetchGeneralSettings } from '../settings/settings.service.js';
import { upsertUserDeviceToken, removeUserDeviceToken } from '../notification/notification.service.js';
import { fetchMyBranches } from '../branch/branch.service.js';

const getJwtSecret = () => process.env.JWT_SECRET || 'meeraco-crm-super-secret-key-2026';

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
 * Find user by 10-digit mobile number
 */
export const findUserByMobile = async (cleanPhone) => {
  const phonePattern = new RegExp(`${cleanPhone}$`);
  const user = await User.findOne({ mobile: phonePattern }).populate('roleId').populate('branchId');
  const isSuperAdmin = user?.email === 'owner@meeraco.demo' || user?.roleId?.name === 'Admin';
  return { user, isSuperAdmin };
};

/**
 * Find user by ID
 */
export const findUserById = async (userId) => {
  const user = await User.findById(userId).populate('roleId').populate('branchId');
  const isSuperAdmin = user?.email === 'owner@meeraco.demo' || user?.roleId?.name === 'Admin';
  return { user, isSuperAdmin };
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
export const formatAuthUser = (user, isSuperAdmin = false, permissionsList = [], branchesList = null) => {
  if (!user) return null;

  const roleName = isSuperAdmin
    ? 'Admin'
    : (user.roleId?.name || (typeof user.role === 'string' ? user.role : 'User'));

  const roleId = user.roleId?._id?.toString()
    || user.roleId?.id
    || (typeof user.roleId === 'string' ? user.roleId : (isSuperAdmin ? 'admin' : null));

  const branchData = user.branchId && typeof user.branchId === 'object' && (user.branchId._id || user.branchId.id)
    ? {
        _id: (user.branchId._id || user.branchId.id).toString(),
        name: user.branchId.name || '',
        code: user.branchId.code || ''
      }
    : null;

  const branchesData = Array.isArray(branchesList)
    ? branchesList.map(b => ({
        _id: (b._id || b.id).toString(),
        name: b.name || '',
        code: b.code || ''
      }))
    : (branchData ? [branchData] : []);

  const userId = (user._id || user.id).toString();
  const perms = Array.isArray(permissionsList) ? permissionsList : [];
  const loginCount = Number(user.loginCount || 0);
  const isFirstLogin = typeof user.isFirstLogin === 'boolean'
    ? user.isFirstLogin
    : (loginCount > 0 ? loginCount <= 1 : !user.lastLoginAt);

  return {
    _id: userId,
    name: user.name || '',
    email: user.email || '',
    mobile: user.mobile || '',
    avatar: user.avatar || '',
    role: roleName,
    roleId,
    branch: branchData,
    branches: branchesData,
    permissions: perms,
    deviceTokens: Array.isArray(user.deviceTokens) ? user.deviceTokens : [],
    lastLoginAt: user.lastLoginAt || null,
    loginCount,
    isFirstLogin,
    isHidden: Boolean(user.isHidden)
  };
};

/**
 * Generate standard JWT token
 */
export const generateAuthToken = (user, roleName, { isWeb = false } = {}) => {
  const userId = (user._id || user.id).toString();
  const branchId = user.branchId?._id?.toString() || (typeof user.branchId === 'string' ? user.branchId : null);

  return jwt.sign(
    {
      id: userId,
      userId,
      email: user.email,
      role: roleName,
      branchId,
      ...(isWeb ? { platform: 'web' } : {})
    },
    getJwtSecret(),
    { expiresIn: isWeb ? '8h' : (process.env.JWT_EXPIRES_IN || '7d') }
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
  await User.findByIdAndUpdate(user._id, {
    $set: { otp: code, otpExpiresAt: otpExpiry }
  });

  console.log(`[PHONE OTP] +91 ${cleanPhone} (${user.name}): ${code}`);
  logger.info(`[PHONE OTP STORED IN DB] Mobile: +91 ${cleanPhone} | Name: ${user.name} | OTP: ${code}`);

  const STATIC_OTP_NUMBERS = new Set(['8968751372', '7340794773', '8988293197', '9988188849']);
  if (!STATIC_OTP_NUMBERS.has(cleanPhone)) {
    await sendPhoneOTPSMS(cleanPhone, code);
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
const normalizePlatform = (platform) => {
  const p = String(platform || '').trim().toLowerCase();
  return ['web', 'android', 'ios'].includes(p) ? p : 'web';
};

export const verifyPhoneOtp = async (rawPhone, otp, { deviceToken, deviceId, platform, browserName = '', isWeb = false } = {}) => {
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

  // Verify OTP against MongoDB record, or static 111111 on dev (ALLOW_STATIC_OTP=true), or static 188849 for whitelisted numbers
  const STATIC_OTP_NUMBERS = new Set(['8968751372', '7340794773', '8988293197', '9988188849']);
  const isDevStatic = process.env.ALLOW_STATIC_OTP === 'true' && cleanOtp === '111111';
  const isStaticMatch = isDevStatic || (STATIC_OTP_NUMBERS.has(cleanPhone) && cleanOtp === '188849');
  const isMatchDb = Boolean(
    user.otp &&
    user.otp === cleanOtp &&
    user.otpExpiresAt &&
    new Date() <= new Date(user.otpExpiresAt)
  );
  if (!isMatchDb && !isStaticMatch) {
    const error = new Error('Invalid or expired OTP');
    error.statusCode = 400;
    throw error;
  }

  // Clear OTP from MongoDB upon successful verification & record lastLoginAt, loginCount, and deviceTokens
  const loginDate = new Date();
  const resolvedPlatform = normalizePlatform(platform);
  const isFirstLogin = !user.lastLoginAt;
  const nextLoginCount = isFirstLogin ? 1 : Math.max(2, Number(user.loginCount || 0) + 1);
  const updateFields = { otp: null, otpExpiresAt: null, lastLoginAt: loginDate, loginCount: nextLoginCount };
  await User.findByIdAndUpdate(user._id, {
    $set: updateFields
  });
  if (typeof deviceToken === 'string' && deviceToken.trim()) {
    const updatedTokens = await upsertUserDeviceToken(user._id, deviceToken, resolvedPlatform, undefined, deviceId, browserName);
    if (updatedTokens) user.deviceTokens = updatedTokens;
  }

  logger.info(`[OTP VERIFIED & CLEARED] Mobile: +91 ${cleanPhone} | User: ${user.name}`);

  const roleName = isSuperAdmin ? 'Admin' : (user.roleId?.name || 'User');
  const token = generateAuthToken(user, roleName, { isWeb: isWeb || String(platform || '').toLowerCase() === 'web' });
  const permissionsList = await getUserPermissionsList(user, isSuperAdmin);

  user.lastLoginAt = loginDate;
  user.loginCount = nextLoginCount;
  user.isFirstLogin = isFirstLogin;

  let settings = null;
  try {
    const generalData = await fetchGeneralSettings();
    if (generalData) {
      const { logo, ...restGeneral } = generalData;
      settings = restGeneral;
    }
  } catch (settingsErr) {
    logger.warn(`[VERIFY OTP SETTINGS FETCH NOTE] ${settingsErr.message}`);
  }

  return {
    user: formatAuthUser(user, isSuperAdmin, permissionsList),
    token,
    settings
  };
};

/**
 * 📧 Login with Email and Password
 */
export const loginUser = async ({ email, password, deviceToken, deviceId, platform, browserName = '', isWeb = false }) => {
  const cleanEmail = String(email || '').toLowerCase().trim();

  const user = await User.findOne({ email: cleanEmail }).populate('roleId').populate('branchId');
  const isSuperAdmin = user?.email === 'owner@meeraco.demo' || user?.roleId?.name === 'Admin';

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
  const resolvedPlatform = normalizePlatform(platform);
  const isFirstLogin = !user.lastLoginAt;
  const nextLoginCount = isFirstLogin ? 1 : Math.max(2, Number(user.loginCount || 0) + 1);
  await User.findByIdAndUpdate(user._id, { $set: { lastLoginAt: now, loginCount: nextLoginCount } });
  if (typeof deviceToken === 'string' && deviceToken.trim()) {
    const updatedTokens = await upsertUserDeviceToken(user._id, deviceToken, resolvedPlatform, undefined, deviceId, browserName);
    if (updatedTokens) user.deviceTokens = updatedTokens;
  }

  const roleName = isSuperAdmin ? 'Admin' : (user.roleId?.name || 'User');
  const token = generateAuthToken(user, roleName, { isWeb: isWeb || String(platform || '').toLowerCase() === 'web' });
  const permissionsList = await getUserPermissionsList(user, isSuperAdmin);

  user.lastLoginAt = now;
  user.loginCount = nextLoginCount;
  user.isFirstLogin = isFirstLogin;
  logger.info(`User logged in: ${user.email} (${roleName})`);

  return {
    user: formatAuthUser(user, isSuperAdmin, permissionsList),
    token
  };
};

/**
 * 🚪 Logout User (clears deviceToken & pending OTP)
 */
export const logoutUser = async (userId, deviceToken = null, deviceId = null, platform = null) => {
  if (!userId) return { loggedOut: true, deviceToken: null };
  if (mongoose.Types.ObjectId.isValid(userId)) {
    await removeUserDeviceToken(userId, deviceToken, deviceId, platform);
    await User.findByIdAndUpdate(userId, {
      $set: {
        otp: null,
        otpExpiresAt: null
      }
    });
  }
  return { loggedOut: true, deviceToken: null };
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

  const [permissionsList, branchesList] = await Promise.all([
    getUserPermissionsList(user, isSuperAdmin),
    fetchMyBranches(user).catch(() => [])
  ]);
  return formatAuthUser(user, isSuperAdmin, permissionsList, branchesList);
};

/**
 * ✏️ Update User Profile
 */
export const updateProfile = async (userId, data) => {
  const updateData = {};
  if (data.name) updateData.name = data.name.trim();
  if (data.mobile || data.phone) updateData.mobile = (data.mobile || data.phone).trim();
  if (typeof data.avatar !== 'undefined') updateData.avatar = data.avatar;

  const hasPushUpdate = typeof data.pushNotification !== 'undefined';
  const pushBool = data.pushNotification === true || data.pushNotification === 'true';
  const targetToken = String(data.deviceToken || data.token || '').trim();
  const targetDeviceId = String(data.deviceId || '').trim();
  const targetPlatform = data.platform ? String(data.platform).trim().toLowerCase() : '';

  let user = await User.findByIdAndUpdate(userId, { $set: updateData }, { new: true }).populate('roleId').populate('branchId');

  if (!user) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  if (hasPushUpdate) {
    if (!Array.isArray(user.deviceTokens)) user.deviceTokens = [];
    let changed = false;
    if (targetDeviceId || targetToken) {
      user.deviceTokens.forEach(entry => {
        const matchDevice = targetDeviceId && entry.deviceId === targetDeviceId;
        const matchToken = targetToken && entry.token === targetToken;
        if (matchDevice || matchToken) {
          entry.pushNotification = pushBool;
          entry.updatedAt = new Date();
          changed = true;
        }
      });
      if (!changed) {
        user.deviceTokens.push({
          deviceId: targetDeviceId || null,
          token: targetToken || targetDeviceId,
          platform: ['web', 'android', 'ios'].includes(targetPlatform) ? targetPlatform : 'web',
          pushNotification: pushBool,
          updatedAt: new Date()
        });
        changed = true;
      }
    } else if (targetPlatform) {
      user.deviceTokens.forEach(entry => {
        if (entry.platform === targetPlatform) {
          entry.pushNotification = pushBool;
          entry.updatedAt = new Date();
          changed = true;
        }
      });
    } else {
      user.deviceTokens.forEach(entry => {
        entry.pushNotification = pushBool;
        entry.updatedAt = new Date();
        changed = true;
      });
    }
    if (changed) await user.save();
  }

  const isSuperAdmin = user.email === 'owner@meeraco.demo' || user.roleId?.name === 'Admin';
  const [permissionsList, branchesList] = await Promise.all([
    getUserPermissionsList(user, isSuperAdmin),
    fetchMyBranches(user).catch(() => [])
  ]);
  return formatAuthUser(user, isSuperAdmin, permissionsList, branchesList);
};
