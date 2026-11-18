import { ok, unauthorized, notFound, badRequest, serverError } from '../../helpers/response.helper.js';
import * as authService from './auth.service.js';
import { loginSchema, forgotPasswordSchema, resetPasswordSchema } from './auth.validation.js';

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
    const mobile = req.body?.mobile || req.body?.phone;
    const result = await authService.sendPhoneOtp(mobile);
    return ok(res, result.message, result);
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
    const mobile = req.body?.mobile || req.body?.phone;
    const otp = req.body?.otp;
    const result = await authService.verifyPhoneOtp(mobile, otp);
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

    const result = await authService.loginUser(value);
    return ok(res, 'Login successful', result);
  } catch (error) {
    return handleAuthError(res, error, 'Authentication failed');
  }
};

/**
 * 👑 Generate Super Admin Token (Development & Seed Helper)
 */
export const getSuperAdminToken = async (req, res) => {
  try {
    const result = await authService.generateSuperAdminToken();
    return ok(res, 'Super Admin token generated successfully', result);
  } catch (error) {
    return serverError(res, 'Failed to generate Super Admin token', error);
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

/**
 * ✏️ Update Profile Details
 */
export const updateProfile = async (req, res) => {
  try {
    const updated = await authService.updateProfile(req.user.id, req.body);
    return ok(res, 'Profile updated successfully', updated);
  } catch (error) {
    return handleAuthError(res, error, 'Failed to update profile');
  }
};

/**
 * 🔑 Forgot Password
 */
export const forgotPassword = async (req, res) => {
  try {
    const { error, value } = forgotPasswordSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    await authService.requestPasswordReset(value.email);
    return ok(res, 'If your email is registered, a password reset link has been sent to your inbox.');
  } catch (error) {
    return serverError(res, 'Failed to process forgot password request', error);
  }
};

/**
 * 🔒 Reset Password
 */
export const resetPassword = async (req, res) => {
  try {
    const { error, value } = resetPasswordSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const result = await authService.completePasswordReset(value);
    return ok(res, 'Password reset successful. You can now login with your new password.', result);
  } catch (error) {
    return handleAuthError(res, error, 'Failed to reset password');
  }
};
