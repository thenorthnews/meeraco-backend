import mongoose from 'mongoose';

const leadActivitySchema = new mongoose.Schema({
  leadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lead',
    required: true,
    index: true
  },
  followUpId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'FollowUp',
    default: null
  },
  type: {
    type: String,
    default: 'FOLLOW_UP',
    trim: true
  },
  title: {
    type: String,
    required: true
  },
  description: {
    type: String,
    default: ''
  },
  followType: {
    type: String,
    default: null
  },
  followUpAt: {
    type: Date,
    default: null
  },
  followNotes: {
    type: String,
    default: ''
  },
  outcome: {
    type: String,
    default: ''
  },
  status: {
    type: String,
    default: ''
  },
  performedBy: {
    type: String,
    default: 'System'
  },
  performedById: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    set: v => {
      if (!v) return null;
      if (v instanceof mongoose.Types.ObjectId) return v;
      const str = String(v?._id || (typeof v === 'string' ? v : (v.toString ? v.toString() : v)));
      return /^[0-9a-fA-F]{24}$/.test(str) ? new mongoose.Types.ObjectId(str) : null;
    }
  }
}, {
  timestamps: true
});

leadActivitySchema.index({ leadId: 1, createdAt: -1 });

const LeadActivity = mongoose.models.LeadActivity || mongoose.model('LeadActivity', leadActivitySchema);

export default LeadActivity;
export { LeadActivity };

