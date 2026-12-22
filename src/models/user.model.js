import mongoose from 'mongoose';
import { applyTitleCaseToDoc, applyTitleCaseToUpdate } from '../helpers/format.helper.js';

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
  mobile: {
    type: String,
    required: [true, 'Mobile number is required'],
    trim: true
  },
  avatar: {
    type: String,
    default: ''
  },
  signature: {
    type: String,
    default: ''
  },
  signatureUrl: {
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
  branchIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Branch'
  }],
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
  isHidden: {
    type: Boolean,
    default: false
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
  loginCount: {
    type: Number,
    default: 0
  },
  deviceTokens: [{
    deviceId: { type: String, default: null, trim: true },
    token: { type: String, required: true, trim: true },
    platform: { type: String, enum: ['web', 'android', 'ios'], default: 'web', trim: true },
    browserName: { type: String, default: '', trim: true },
    pushNotification: { type: Boolean, default: true },
    updatedAt: { type: Date, default: Date.now }
  }]
}, {
  timestamps: true
});

const USER_TITLE_FIELDS = ['name', 'districts'];

userSchema.pre('save', async function () {
  await applyTitleCaseToDoc(this, USER_TITLE_FIELDS);
});

userSchema.pre('findOneAndUpdate', async function () {
  await applyTitleCaseToUpdate(this.getUpdate(), USER_TITLE_FIELDS);
});

const User = mongoose.models.User || mongoose.model('User', userSchema);

export default User;
export { User };


