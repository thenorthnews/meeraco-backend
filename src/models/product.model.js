import mongoose from 'mongoose';

const productSchema = new mongoose.Schema({
  code: { type: String, unique: true, sparse: true, trim: true },
  kind: {
    type: String,
    enum: ['Genset', 'Accessory', 'Service charge', 'Service', 'SparePart'],
    default: 'Genset',
    trim: true
  },
  name: { type: String, required: true, trim: true },
  kva: { type: Number, default: null },
  powerRating: { type: String, default: '', trim: true },
  electricPowerKwe: { type: String, default: '', trim: true },
  ratedCurrentA: { type: String, default: '', trim: true },
  engineMake: { type: String, default: 'Leypower Meeraco', trim: true },
  alternatorMake: { type: String, default: 'Stamford', trim: true },
  fuel: { type: String, default: 'Diesel', trim: true },
  phase: { type: String, default: 'Three', trim: true },
  specs: { type: String, default: '', trim: true },
  // DG set physical & electrical specs
  dgSizeMm: { type: String, default: '', trim: true },
  heightMm: { type: String, default: '', trim: true },
  dgWeightKg: { type: String, default: '', trim: true },
  fuelTankCapacityL: { type: String, default: '', trim: true },
  batteryCapacityAh: { type: String, default: '', trim: true },
  systemDcVoltageV: { type: String, default: '', trim: true },
  // Engine specs
  engineModel: { type: String, default: '', trim: true },
  engineRatedKwHp: { type: String, default: '', trim: true },
  aspiration: { type: String, default: '', trim: true },
  cylindersConfig: { type: String, default: '', trim: true },
  boreXStrokeMm: { type: String, default: '', trim: true },
  displacementL: { type: String, default: '', trim: true },
  compressionRatio: { type: String, default: '', trim: true },
  lubeOilCapacityL: { type: String, default: '', trim: true },
  coolantCapacityL: { type: String, default: '', trim: true },
  // Controller & service specs
  governingClass: { type: String, default: '', trim: true },
  governorUsed: { type: String, default: '', trim: true },
  oilChangePeriod: { type: String, default: '', trim: true },
  lubeOilSpec: { type: String, default: '', trim: true },
  generatorController: { type: String, default: '', trim: true },
  price: { type: Number, default: 0 },
  basePrice: { type: Number, default: 0 },
  discountPct: { type: Number, default: 10 },
  gstPct: { type: Number, default: 18 },
  active: { type: Boolean, default: true }
}, {
  timestamps: true
});

// Sync price and basePrice automatically before saving
productSchema.pre('save', function (next) {
  if (this.price && !this.basePrice) {
    this.basePrice = this.price;
  } else if (this.basePrice && !this.price) {
    this.price = this.basePrice;
  }
  if (typeof next === 'function') {
    return next();
  }
});

const Product = mongoose.models.Product || mongoose.model('Product', productSchema);

export default Product;
export { Product };
