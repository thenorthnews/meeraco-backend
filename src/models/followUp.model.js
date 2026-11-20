import mongoose from 'mongoose';

const sanitizeObjectId = v => (v && /^[0-9a-fA-F]{24}$/.test(String(v?._id || v?.id || v))) ? v : null;

const followUpSchema = new mongoose.Schema({
  leadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lead',
    default: null,
    set: sanitizeObjectId
  },
  createdById: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    set: sanitizeObjectId
  },
  type: {
    type: String,
    enum: ['Call', 'Visit', 'Meeting', 'Email', 'Follow-up', 'Other'],
    default: 'Call'
  },
  title: {
    type: String,
    required: [true, 'Follow-up title is required'],
    trim: true
  },
  followNotes: {
    type: String,
    default: '',
    trim: true
  },
  notes: {
    type: String,
    default: '',
    trim: true
  },
  followUpAt: {
    type: Date,
    required: [true, 'Follow-up date & time is required']
  },
  dueAt: {
    type: Date,
    default: null
  },
  doneAt: {
    type: Date,
    default: null
  },
  outcome: {
    type: String,
    default: '',
    trim: true
  },
  status: {
    type: String,
    enum: ['Pending', 'Completed', 'Overdue', 'Cancelled'],
    default: 'Pending'
  }
}, {
  timestamps: true,
  collection: 'followups'
});

followUpSchema.pre('save', function (next) {
  if (this.followUpAt && !this.dueAt) {
    this.dueAt = this.followUpAt;
  } else if (this.dueAt && !this.followUpAt) {
    this.followUpAt = this.dueAt;
  }
  next();
});

followUpSchema.index({ leadId: 1, followUpAt: 1 });
followUpSchema.index({ status: 1 });
followUpSchema.index({ followUpAt: 1 });
followUpSchema.index({ dueAt: 1 });

const FollowUp = mongoose.models.FollowUp || mongoose.model('FollowUp', followUpSchema);

export default FollowUp;
export { FollowUp };
