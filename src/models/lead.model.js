import mongoose from 'mongoose';
import { applyTitleCaseToDoc, applyTitleCaseToUpdate } from '../helpers/format.helper.js';

const sanitizeObjectId = v => {
  if (!v) return null;
  const str = String(v?._id || v?.id || v).trim();
  return /^[0-9a-fA-F]{24}$/.test(str) ? new mongoose.Types.ObjectId(str) : null;
};

const leadNoteSchema = new mongoose.Schema({
  text: { type: String, required: true },
  by: { type: String, default: 'System' },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, set: sanitizeObjectId },
  at: { type: Date, default: Date.now }
}, { _id: true });

const stageHistorySchema = new mongoose.Schema({
  stage: { type: String, required: true },
  by: { type: String, default: 'System' },
  at: { type: Date, default: Date.now }
}, { _id: false });

const leadSchema = new mongoose.Schema({
  leadNumber: { type: String, required: true, unique: true },
  name: { type: String, required: true }, // Contact person name
  company: { type: String, default: '' },
  phone: { type: String, required: true },
  email: { type: String, default: '' },
  city: { type: String, default: '' },
  state: { type: String, default: '' },
  district: { type: String, default: '' },
  pincode: { type: String, default: '' },
  siteLocation: { type: String, default: '' },

  source: { type: String, default: 'Direct' },
  priority: { type: String, enum: ['Hot', 'Warm', 'Cold'], default: 'Warm' },
  stage: { type: String, default: 'New' },
  status: { type: String, enum: ['Open', 'Active', 'Inactive', 'Converted', 'Closed'], default: 'Active' },
  active: { type: Boolean, default: true },
  lossReason: { type: String, default: null },
  contactedReason: { type: String, default: null },

  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null, set: sanitizeObjectId },
  kva: { type: Number, default: null },
  quantity: { type: Number, default: 1 },
  estimatedValue: { type: Number, default: 0 },
  expectedClose: { type: Date, default: null },

  branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null, set: sanitizeObjectId },
  assignedToId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, set: sanitizeObjectId }, // Assigned To
  assignedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, set: sanitizeObjectId }, // Assigned By
  createdById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, set: sanitizeObjectId },  // Creator
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null, set: sanitizeObjectId }, // Linked customer when won

  // Quotation Management & Status Tracking (Linked to Quotation model)
  quotationStatus: {
    type: String,
    enum: ['None', 'Draft', 'Pending Approval', 'Approved', 'Rejected', 'Sent', 'Accepted'],
    default: 'None'
  },
  quotationNumber: { type: String, default: null },
  quotationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Quotation', default: null, set: sanitizeObjectId },

  notes: [leadNoteSchema],
  stageHistory: [stageHistorySchema]
}, {
  timestamps: true
});

leadSchema.index({ name: 'text', company: 'text', phone: 'text', email: 'text', leadNumber: 'text' });
leadSchema.index({ stage: 1, branchId: 1, assignedToId: 1, createdAt: -1 });

const LEAD_TITLE_FIELDS = ['name', 'company', 'city', 'state', 'district', 'siteLocation'];

leadSchema.pre('save', async function () {
  await applyTitleCaseToDoc(this, LEAD_TITLE_FIELDS);
});

leadSchema.pre('findOneAndUpdate', async function () {
  await applyTitleCaseToUpdate(this.getUpdate(), LEAD_TITLE_FIELDS);
});

const Lead = mongoose.models.Lead || mongoose.model('Lead', leadSchema);

export default Lead;
export { Lead };
