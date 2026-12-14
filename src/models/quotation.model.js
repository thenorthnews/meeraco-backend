import mongoose from 'mongoose';

const sanitizeObjectId = v => {
  if (!v) return null;
  const str = String(v?._id || v?.id || v).trim();
  return /^[0-9a-fA-F]{24}$/.test(str) ? str : null;
};

const quotationSchema = new mongoose.Schema({
  quoteNumber: { type: String, required: true },
  revision: { type: Number, default: 1 },
  leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', default: null, set: sanitizeObjectId },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null, set: sanitizeObjectId },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null, set: sanitizeObjectId },
  createdById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, set: sanitizeObjectId },
  approvedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, set: sanitizeObjectId },
  approvedBy: { type: String, default: null },
  approvedAt: { type: Date, default: null },
  rejectedBy: { type: String, default: null },
  rejectedAt: { type: Date, default: null },
  approvalStatus: { type: String, default: 'Pending' },
  rejectionReason: { type: String, default: '' },
  grossSubtotal: { type: Number, default: 0 },
  subtotal: { type: Number, default: 0 },
  discountTotal: { type: Number, default: 0 },
  discountPercent: { type: Number, default: 0 },
  gstPercent: { type: Number, default: 18 },
  gstAmount: { type: Number, default: 0 },
  cgst: { type: Number, default: 0 },
  sgst: { type: Number, default: 0 },
  igst: { type: Number, default: 0 },
  grandTotal: { type: Number, default: 0 },
  status: { type: String, default: 'Draft' },
  validityDays: { type: Number, default: 30 },
  deliveryTimeline: { type: String, default: '' },
  paymentTerms: { type: String, default: '' },
  siteLoadCalculation: { type: String, default: '' },
  loadPhase: { type: String, default: '' },
  suggestedKva: { type: String, default: '' },
  finalisedKva: { type: String, default: '' },
  revisions: [{
    revision: { type: Number, default: 1 },
    subtotal: { type: Number, default: 0 },
    discountTotal: { type: Number, default: 0 },
    grandTotal: { type: Number, default: 0 },
    status: { type: String, default: 'Draft' },
    validityDays: { type: Number, default: 30 },
    deliveryTimeline: { type: String, default: '' },
    paymentTerms: { type: String, default: '' },
    savedAt: { type: Date, default: Date.now },
    by: { type: String, default: 'Sales Executive' },
    items: [{
      description: String,
      productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null, set: sanitizeObjectId },
      quantity: Number,
      mrp: Number,
      unitPrice: Number,
      discountPercent: Number,
      discountPct: Number,
      discountAmount: Number,
      gstPercent: Number,
      gstPct: Number,
      gstAmount: Number,
      amount: Number,
      netAmount: Number,
      total: Number
    }]
  }],
  items: [{
    description: String,
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null, set: sanitizeObjectId },
    quantity: { type: Number, default: 1 },
    mrp: { type: Number, default: 0 },
    unitPrice: { type: Number, default: 0 },
    discountPercent: { type: Number, default: 0 },
    discountPct: { type: Number, default: 0 },
    discountAmount: { type: Number, default: 0 },
    gstPercent: { type: Number, default: 18 },
    gstPct: { type: Number, default: 18 },
    gstAmount: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },
    netAmount: { type: Number, default: 0 },
    total: { type: Number, default: 0 }
  }],
  regeneratedFromId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Quotation',
    default: null
  },
  regeneratedToId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Quotation',
    default: null
  },
  parentQuotationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Quotation',
    default: null
  },
  latestRevisionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Quotation',
    default: null
  },
  revisionNumber: {
    type: Number,
    default: 1
  },
  isSuperseded: {
    type: Boolean,
    default: false
  },
  revisionOneBasedMigrated: {
    type: Boolean,
    default: true
  }
}, {
  timestamps: true
});

const Quotation = mongoose.models.Quotation || mongoose.model('Quotation', quotationSchema);

export default Quotation;
export { Quotation };
