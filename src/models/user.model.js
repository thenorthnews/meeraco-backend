import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Name is required'],
    trim: true
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    unique: true,
    lowercase: true,
    trim: true
  },
  password: {
    type: String,
    required: [true, 'Password is required']
  },
  mobile: {
    type: String,
    required: [true, 'Mobile number is required'],
    trim: true
  },
  avatar: {
    type: String,
    default: ''
  },
  roleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Role',
    required: [true, 'Role is required']
  },
  branchId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Branch',
    default: null
  },
  managerId: {
    type: mongoose.Schema.Types.Mixed,
    default: null 
  },
  districts: [{
    type: String
  }],
  active: {
    type: Boolean,
    default: true // Active toggle switch in UI
  },
  mobileAccess: {
    type: Boolean,
    default: true
  },
  resetToken: {
    type: String,
    default: null
  },
  resetTokenExpiry: {
    type: Date,
    default: null
  },
  otp: {
    type: String,
    default: null
  },
  otpExpiresAt: {
    type: Date,
    default: null
  },
  lastLoginAt: {
    type: Date,
    default: null
  },
  fcmToken: {
    type: String,
    default: null
  },
  deviceTokens: [{
    token: { type: String, required: true },
    platform: { type: String, default: 'web' },
    registeredAt: { type: Date, default: Date.now },
    lastActiveAt: { type: Date, default: Date.now }
  }]
}, {
  timestamps: true
});

const User = mongoose.models.User || mongoose.model('User', userSchema);

export default User;
export { User };


