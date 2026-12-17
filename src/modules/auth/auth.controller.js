import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ok, unauthorized, notFound, badRequest, serverError } from '../../helpers/response.helper.js';
import * as authService from './auth.service.js';
import { loginSchema } from './auth.validation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Common Error Handler for Auth Controller
 */
const handleAuthError = (res, error, defaultMsg) => {
  if (error.statusCode === 400) return badRequest(res, error.message);
  if (error.statusCode === 401 || error.statusCode === 403) return unauthorized(res, error.message);
  if (error.statusCode === 404) return notFound(res, error.message);
  return serverError(res, defaultMsg, error);
};

/**
 * 📲 Send / Resend OTP to Mobile
 */
export const sendOtp = async (req, res) => {
  try {
    const mobile = req.body?.mobile;
    const result = await authService.sendPhoneOtp(mobile);
    return ok(res, "OTP sent successfully", result);
  } catch (error) {
    return handleAuthError(res, error, 'Failed to send OTP');
  }
};

export const resendOtp = sendOtp;

/**
 * 🔐 Verify OTP and Login
 */
export const verifyOtp = async (req, res) => {
  try {
    const mobile = req.body?.mobile;
    const otp = req.body?.otp;
    const deviceToken = req.body?.fcmToken || req.body?.deviceToken;
    const deviceId = req.body?.deviceId;
    const headerPlatform = String(req.headers['x-platform'] || '').trim().toLowerCase();
    const rawPlatform = String(req.body?.platform || headerPlatform || '').trim().toLowerCase();
    const isWeb = rawPlatform === 'web';
    const browserName = req.body?.browserName || req.body?.browser || '';
    const result = await authService.verifyPhoneOtp(mobile, otp, {
      deviceToken,
      deviceId,
      platform: rawPlatform || undefined,
      browserName,
      isWeb
    });
    return ok(res, 'Login successful', result);
  } catch (error) {
    return handleAuthError(res, error, 'Failed to verify OTP');
  }
};

export const loginWithPhone = verifyOtp;

/**
 * 📧 Standard Email & Password Login
 */
export const login = async (req, res) => {
  try {
    const { error, value } = loginSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const headerPlatform = String(req.headers['x-platform'] || '').trim().toLowerCase();
    const rawPlatform = String(req.body?.platform || value.platform || headerPlatform || '').trim().toLowerCase();
    const isWeb = rawPlatform === 'web';
    const result = await authService.loginUser({
      ...value,
      deviceToken: req.body?.fcmToken || value.deviceToken,
      platform: rawPlatform || value.platform,
      browserName: req.body?.browserName || req.body?.browser || '',
      isWeb
    });
    return ok(res, 'Login successful', result);
  } catch (error) {
    return handleAuthError(res, error, 'Authentication failed');
  }
};

/**
 * 🚪 Logout User (clears deviceToken & pending OTP)
 */
export const logout = async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const deviceToken = req.body?.fcmToken || req.body?.deviceToken || req.body?.token || null;
    const deviceId = req.body?.deviceId || null;
    const platform = req.body?.platform || req.headers['x-platform'] || null;
    setImmediate(() => {
      authService.logoutUser(userId, deviceToken, deviceId, platform).catch(() => {});
    });
    return ok(res, 'Logged out successfully', { success: true });
  } catch (error) {
    return handleAuthError(res, error, 'Failed to logout');
  }
};

/**
 * 👤 Get Current User Profile (/auth/me)
 */
export const getMe = async (req, res) => {
  try {
    const profile = await authService.getProfile(req.user.id);
    return ok(res, 'User profile fetched successfully', profile);
  } catch (error) {
    return handleAuthError(res, error, 'Failed to fetch user profile');
  }
};

const saveAvatarBuffer = (userId, ext, buffer) => {
  const cleanFilename = `avatar-${userId}-${Date.now()}.${ext}`;
  const backendUploads = path.join(__dirname, '../../../public/uploads');
  if (!fs.existsSync(backendUploads)) {
    fs.mkdirSync(backendUploads, { recursive: true });
  }
  fs.writeFileSync(path.join(backendUploads, cleanFilename), buffer);

  const frontendUploads = path.resolve(__dirname, '../../../../../Frontend/meeraco-frontend/public/uploads');
  try {
    if (!fs.existsSync(frontendUploads)) {
      fs.mkdirSync(frontendUploads, { recursive: true });
    }
    fs.writeFileSync(path.join(frontendUploads, cleanFilename), buffer);
  } catch (feErr) {
    console.warn('Could not copy upload to frontend public folder:', feErr.message);
  }

  return `/uploads/${cleanFilename}`;
};

/**
 * ✏️ Update Profile Details (with optional multipart/base64 avatar in one API)
 */
export const updateProfile = async (req, res) => {
  console.log("🚀 ~ updateProfile ~ req:", req.body)
  try {
    const userId = req.user?.id || req.user?._id || 'profile';
    const payload = { ...(req.body || {}) };
    const uploadedFile = req.file
      || req.files?.avatar?.[0]
      || req.files?.image?.[0]
      || req.files?.file?.[0];

    if (uploadedFile && uploadedFile.buffer) {
      const origExt = path.extname(uploadedFile.originalname || '').replace('.', '').toLowerCase();
      const mimeExt = (uploadedFile.mimetype || '').split('/')[1]?.replace('jpeg', 'jpg').replace('+xml', '') || '';
      const ext = origExt || mimeExt || 'png';
      payload.avatar = saveAvatarBuffer(userId, ext, uploadedFile.buffer);
    } else if (typeof payload.avatar === 'string' && payload.avatar.startsWith('data:image/')) {
      const match = payload.avatar.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
      if (match) {
        const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
        payload.avatar = saveAvatarBuffer(userId, ext, Buffer.from(match[2], 'base64'));
      }
    }

    const updated = await authService.updateProfile(req.user.id, payload);
    return ok(res, 'Profile updated successfully', updated);
  } catch (error) {
    return handleAuthError(res, error, 'Failed to update profile');
  }
};

/**
 * 📷 Upload Profile Picture / Avatar to public/uploads
 */
export const uploadAvatar = async (req, res) => {
  try {
    const image = req.body?.image || req.body?.base64 || req.body?.avatar;
    if (!image) {
      return badRequest(res, 'Image data is required');
    }

    let ext = 'png';
    let base64Data = image;
    if (image.startsWith('data:')) {
      const match = image.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
      if (match) {
        ext = match[1] === 'jpeg' ? 'jpg' : match[1];
        base64Data = match[2];
      }
    }

    const userId = req.user?.id || req.user?._id || 'profile';
    const cleanFilename = `avatar-${userId}-${Date.now()}.${ext}`;
    const buffer = Buffer.from(base64Data, 'base64');

    // 1. Save to Backend public/uploads
    const backendUploads = path.join(__dirname, '../../../public/uploads');
    if (!fs.existsSync(backendUploads)) {
      fs.mkdirSync(backendUploads, { recursive: true });
    }
    fs.writeFileSync(path.join(backendUploads, cleanFilename), buffer);

    // 2. Also save to Frontend public/uploads for direct serving
    const frontendUploads = path.resolve(__dirname, '../../../../../Frontend/meeraco-frontend/public/uploads');
    try {
      if (!fs.existsSync(frontendUploads)) {
        fs.mkdirSync(frontendUploads, { recursive: true });
      }
      fs.writeFileSync(path.join(frontendUploads, cleanFilename), buffer);
    } catch (feErr) {
      console.warn('Could not copy upload to frontend public folder:', feErr.message);
    }

    const avatarUrl = `/uploads/${cleanFilename}`;
    if (req.user?.id || req.user?._id) {
      await authService.updateProfile(req.user.id || req.user._id, { avatar: avatarUrl });
    }

    return ok(res, 'Profile picture uploaded successfully', { url: avatarUrl, avatar: avatarUrl });
  } catch (error) {
    return serverError(res, 'Failed to upload profile picture', error);
  }
};
