import mongoose from 'mongoose';
import { applyTitleCaseToDoc, applyTitleCaseToUpdate, capitalizeWords, isAutoCapitalizeEnabled } from '../helpers/format.helper.js';

const contactSubSchema = new mongoose.Schema({
  name: { type: String, default: '' },
  mobile: { type: String, default: '' },
  email: { type: String, default: '' },
  primary: { type: Boolean, default: true }
}, { _id: true, id: true });

const productSubSchema = new mongoose.Schema({
  name: { type: String, default: '' },
  kva: { type: String, default: '' },
  model: { type: String, default: '' },
  serialNumber: { type: String, default: '' },
  qty: { type: Number, default: 1 },
  rate: { type: Number, default: 0 },
  purchaseDate: { type: Date, default: Date.now },
  warrantyExpiry: { type: Date, default: null },
  status: { type: String, default: 'Delivered' },
  quoteNumber: { type: String, default: '' },
  notes: { type: String, default: '' }
}, { _id: true, id: true });

const customerSchema = new mongoose.Schema({
  customerNumber: { type: String, required: true, unique: true },
  name: { type: String, default: '' },
  companyName: { type: String, required: true },
  type: { type: String, enum: ['Business', 'Individual'], default: 'Business' },
  industry: { type: String, default: '' },
  source: { type: String, default: 'Manual' },
  gstin: { type: String, default: '' },
  billingAddress: { type: String, default: '' },
  siteAddressSameAsBilling: { type: Boolean, default: true },
  siteAddresses: { type: [String], default: [] },
  city: { type: String, default: '' },
  district: { type: String, default: '' },
  state: { type: String, default: '' },
  pincode: { type: String, default: '' },
  branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null },
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  active: { type: Boolean, default: true },
  contacts: { type: [contactSubSchema], default: [] },
  products: { type: [productSubSchema], default: [] }
}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

const CUSTOMER_TITLE_FIELDS = ['name', 'companyName', 'city', 'district', 'state', 'billingAddress', 'siteAddresses'];

customerSchema.pre('save', async function () {
  await applyTitleCaseToDoc(this, CUSTOMER_TITLE_FIELDS);
  if (Array.isArray(this.contacts) && this.contacts.length && await isAutoCapitalizeEnabled()) {
    this.contacts.forEach(c => {
      if (c && typeof c.name === 'string' && c.name.trim()) {
        c.name = capitalizeWords(c.name);
      }
    });
  }
});

customerSchema.pre('findOneAndUpdate', async function () {
  await applyTitleCaseToUpdate(this.getUpdate(), CUSTOMER_TITLE_FIELDS);
});

const Customer = mongoose.models.Customer || mongoose.model('Customer', customerSchema);

export default Customer;
export { Customer };
