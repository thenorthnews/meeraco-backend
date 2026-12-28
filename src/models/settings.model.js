import mongoose from 'mongoose';

const generalSettingSchema = new mongoose.Schema({
  companyName: { type: String, default: 'Meera And Company Limited' },
  companyPhone: { type: String, default: '' },
  companyEmail: { type: String, default: '' },
  logoUrl: { type: String, default: null },
  registeredAddress: { type: String, default: null },
  gstin: { type: String, default: null },
  authorizedSignatoryName: { type: String, default: '' },
  signatureUrl: { type: String, default: null },
  defaultGstPct: { type: Number, default: 18 },
  autoCapitalizeNames: { type: Boolean, default: true },
  financialYearStart: { type: String, default: '04-01' },
  pnbBank: {
    bankName: { type: String, default: 'PUNJAB NATIONAL BANK' },
    beneficiaryName: { type: String, default: 'MEERA & COMPANY LIMITED' },
    accountType: { type: String, default: 'CURRENT ACCOUNT' },
    accountNo: { type: String, default: '0765002100434556' },
    branch: { type: String, default: 'BHARAT NAGAR CHOWK' },
    city: { type: String, default: 'LUDHIANA, PUNJAB' },
    ifsc: { type: String, default: 'PUNB0076500' }
  },
  hdfcBank: {
    bankName: { type: String, default: 'HDFC BANK' },
    beneficiaryName: { type: String, default: 'MEERA & COMPANY LIMITED' },
    accountType: { type: String, default: 'CURRENT ACCOUNT' },
    accountNo: { type: String, default: '50200124122981' },
    branch: { type: String, default: 'ANSAL PLAZA, FEROZEPUR ROAD' },
    city: { type: String, default: 'LUDHIANA, PUNJAB' },
    ifsc: { type: String, default: 'HDFC0001380' }
  }
}, {
  timestamps: true
});

const GeneralSetting = mongoose.models.GeneralSetting || mongoose.model('GeneralSetting', generalSettingSchema);

export default GeneralSetting;
export { GeneralSetting };
