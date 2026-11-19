import { Router } from 'express';
import {
  sendOtp,
  resendOtp,
  verifyOtp,
  login,
  getMe,
  updateProfile,
  uploadAvatar
} from './auth.controller.js';
import { authenticate } from '../../middleware/auth.js';

const router = Router();

// 📲 Phone Number + OTP Authentication Routes
router.post('/send-otp', sendOtp);
router.post('/resend-otp', resendOtp);
router.post('/verify-otp', verifyOtp);

// 📧 Standard Email + Password Login
router.post('/login', login);

// 👤 Profile & User Data Routes
router.get('/me', authenticate, getMe);
router.put('/profile', authenticate, updateProfile);
router.post('/upload-avatar', authenticate, uploadAvatar);

export default router;
