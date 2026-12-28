import mongoose from 'mongoose';
import { applyTitleCaseToDoc, applyTitleCaseToUpdate } from '../helpers/format.helper.js';

const branchSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  code: {
    type: String,
    required: true,
    unique: true,
    trim: true
  },
  address: { type: String, default: '' },
  city: { type: String, default: '' },
  cities: { type: [String], default: [] },
  state: { type: String, default: '' },
  states: { type: [String], default: [] },
  areas: {
    type: [{
      state: { type: String, trim: true },
      districts: { type: [String], default: [] }
    }],
    default: []
  },
  gstin: { type: String, default: '' },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  managerId: { type: String, default: null },
  active: { type: Boolean, default: true }
}, {
  timestamps: true
});

const BRANCH_TITLE_FIELDS = ['name', 'city', 'state', 'address'];

branchSchema.pre('save', async function () {
  await applyTitleCaseToDoc(this, BRANCH_TITLE_FIELDS);
});

branchSchema.pre('findOneAndUpdate', async function () {
  await applyTitleCaseToUpdate(this.getUpdate(), BRANCH_TITLE_FIELDS);
});

const Branch = mongoose.models.Branch || mongoose.model('Branch', branchSchema);

export default Branch;
export { Branch };
