import { Router } from 'express';
import multer from 'multer';
import {
  sendOtp,
  resendOtp,
  verifyOtp,
  login,
  logout,
  getMe,
  updateProfile,
  uploadAvatar
} from './auth.controller.js';
import { authenticate } from '../../middleware/auth.js';
import { registerDeviceToken } from '../notification/notification.controller.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

// 📲 Phone Number + OTP Authentication Routes
router.post('/send-otp', sendOtp);
router.post('/resend-otp', resendOtp);
router.post('/verify-otp', verifyOtp);

// 📧 Standard Email + Password Login
router.post('/login', login);

// 🚪 Logout (clears deviceToken & OTP state)
router.post('/logout', authenticate, logout);

// 👤 Profile & User Data Routes
router.get('/me', authenticate, getMe);
router.put(
  '/profile',
  authenticate,
  upload.fields([
    { name: 'avatar', maxCount: 1 },
    { name: 'image', maxCount: 1 },
    { name: 'file', maxCount: 1 }
  ]),
  updateProfile
);
router.post('/upload-avatar', authenticate, uploadAvatar);
router.put('/device-token', authenticate, registerDeviceToken);

export default router;
