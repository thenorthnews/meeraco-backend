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
  bankAccounts: {
    type: [{
      bankName: { type: String, default: '' },
      beneficiaryName: { type: String, default: '' },
      accountType: { type: String, default: '' },
      accountNo: { type: String, default: '' },
      branch: { type: String, default: '' },
      city: { type: String, default: '' },
      ifsc: { type: String, default: '' }
    }],
    default: [
      {
        bankName: 'PUNJAB NATIONAL BANK',
        beneficiaryName: 'MEERA & COMPANY LIMITED',
        accountType: 'CURRENT ACCOUNT',
        accountNo: '0765002100434556',
        branch: 'BHARAT NAGAR CHOWK',
        city: 'LUDHIANA, PUNJAB',
        ifsc: 'PUNB0076500'
      },
      {
        bankName: 'HDFC BANK',
        beneficiaryName: 'MEERA & COMPANY LIMITED',
        accountType: 'CURRENT ACCOUNT',
        accountNo: '50200124122981',
        branch: 'ANSAL PLAZA, FEROZEPUR ROAD',
        city: 'LUDHIANA, PUNJAB',
        ifsc: 'HDFC0001380'
      }
    ]
  }
}, {
  timestamps: true
});

const GeneralSetting = mongoose.models.GeneralSetting || mongoose.model('GeneralSetting', generalSettingSchema);

export default GeneralSetting;
export { GeneralSetting };
