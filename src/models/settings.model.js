import mongoose from 'mongoose';

const generalSettingSchema = new mongoose.Schema({
  companyName: { type: String, default: 'Meeraco Power Systems Pvt Ltd' },
  companyPhone: { type: String, default: '' },
  companyEmail: { type: String, default: '' },
  logoUrl: { type: String, default: null },
  registeredAddress: { type: String, default: null },
  gstin: { type: String, default: null },
  authorizedSignatoryName: { type: String, default: '' },
  signatureUrl: { type: String, default: null },
  defaultGstPct: { type: Number, default: 18 },
  autoCapitalizeNames: { type: Boolean, default: true },
  financialYearStart: { type: String, default: '04-01' }
}, {
  timestamps: true
});

const GeneralSetting = mongoose.models.GeneralSetting || mongoose.model('GeneralSetting', generalSettingSchema);

export default GeneralSetting;
export { GeneralSetting };
