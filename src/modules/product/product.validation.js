import Joi from 'joi';

const optionalSpecFields = {
  powerRating: Joi.string().trim().allow('', null).optional(),
  electricPowerKwe: Joi.string().trim().allow('', null).optional(),
  ratedCurrentA: Joi.string().trim().allow('', null).optional(),
  dgSizeMm: Joi.string().trim().allow('', null).optional(),
  heightMm: Joi.string().trim().allow('', null).optional(),
  dgWeightKg: Joi.string().trim().allow('', null).optional(),
  fuelTankCapacityL: Joi.string().trim().allow('', null).optional(),
  batteryCapacityAh: Joi.string().trim().allow('', null).optional(),
  systemDcVoltageV: Joi.string().trim().allow('', null).optional(),
  engineModel: Joi.string().trim().allow('', null).optional(),
  engineRatedKwHp: Joi.string().trim().allow('', null).optional(),
  aspiration: Joi.string().trim().allow('', null).optional(),
  cylindersConfig: Joi.string().trim().allow('', null).optional(),
  boreXStrokeMm: Joi.string().trim().allow('', null).optional(),
  displacementL: Joi.string().trim().allow('', null).optional(),
  compressionRatio: Joi.string().trim().allow('', null).optional(),
  lubeOilCapacityL: Joi.string().trim().allow('', null).optional(),
  coolantCapacityL: Joi.string().trim().allow('', null).optional(),
  governingClass: Joi.string().trim().allow('', null).optional(),
  governorUsed: Joi.string().trim().allow('', null).optional(),
  oilChangePeriod: Joi.string().trim().allow('', null).optional(),
  lubeOilSpec: Joi.string().trim().allow('', null).optional(),
  generatorController: Joi.string().trim().allow('', null).optional()
};

export const createProductSchema = Joi.object({
  code: Joi.string().trim().uppercase().allow('', null).optional(),
  kind: Joi.string().valid('Genset', 'Accessory', 'Service charge', 'Service', 'SparePart').default('Genset').optional(),
  name: Joi.string().trim().required().messages({
    'string.empty': 'Product name is required',
    'any.required': 'Product name is required'
  }),
  kva: Joi.number().positive().allow(null, 0, ''),
  engineMake: Joi.string().allow('', null).default('Leypower Meeraco'),
  alternatorMake: Joi.string().allow('', null).default('Stamford'),
  fuel: Joi.string().allow('', null).default('Diesel'),
  phase: Joi.string().allow('', null).default('Three'),
  specs: Joi.string().allow('', null).default(''),
  price: Joi.number().min(0).allow(null, '').default(0),
  basePrice: Joi.number().min(0).allow(null, '').default(0),
  discountPct: Joi.number().min(0).max(100).default(10),
  gstPct: Joi.number().min(0).max(28).default(18),
  active: Joi.boolean().default(true),
  ...optionalSpecFields
}).unknown(true);

export const updateProductSchema = Joi.object({
  code: Joi.string().trim().uppercase().allow('', null).optional(),
  kind: Joi.string().valid('Genset', 'Accessory', 'Service charge', 'Service', 'SparePart').optional(),
  name: Joi.string().trim().optional(),
  kva: Joi.number().positive().allow(null, 0, '').optional(),
  engineMake: Joi.string().allow('', null).optional(),
  alternatorMake: Joi.string().allow('', null).optional(),
  fuel: Joi.string().allow('', null).optional(),
  phase: Joi.string().allow('', null).optional(),
  specs: Joi.string().allow('', null).optional(),
  price: Joi.number().min(0).allow(null, '').optional(),
  basePrice: Joi.number().min(0).allow(null, '').optional(),
  discountPct: Joi.number().min(0).max(100).optional(),
  gstPct: Joi.number().min(0).max(28).optional(),
  active: Joi.boolean().optional(),
  ...optionalSpecFields
}).unknown(true);

