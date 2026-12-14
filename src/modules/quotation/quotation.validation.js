import Joi from 'joi';

const quotationItemSchema = Joi.object({
  productId: Joi.alternatives().try(Joi.string(), Joi.object()).allow('', null),
  itemType: Joi.string().valid('Genset', 'Accessory', 'Service', 'AMC').default('Genset'),
  description: Joi.string().trim().required().messages({
    'any.required': 'Item description is required'
  }),
  kva: Joi.number().positive().allow(null),
  quantity: Joi.number().integer().positive().default(1),
  mrp: Joi.number().min(0).optional(),
  unitPrice: Joi.number().min(0).optional(),
  discountPercent: Joi.number().min(0).max(100).optional(),
  discountPct: Joi.number().min(0).max(100).default(0),
  discountAmount: Joi.number().min(0).optional(),
  gstPercent: Joi.number().min(0).max(28).optional(),
  gstPct: Joi.number().min(0).max(28).default(18),
  gstAmount: Joi.number().min(0).optional(),
  amount: Joi.number().min(0).optional(),
  netAmount: Joi.number().min(0).optional()
}).unknown(true);

export const createQuotationSchema = Joi.object({
  leadId: Joi.alternatives().try(Joi.string(), Joi.object()).allow('', null),
  customerId: Joi.alternatives().try(Joi.string(), Joi.object()).allow('', null),
  branchId: Joi.alternatives().try(Joi.string(), Joi.object()).allow('', null),
  clientState: Joi.string().allow('', null),
  deliveryTimeline: Joi.string().allow('', null),
  paymentTerms: Joi.string().allow('', null),
  siteLoadCalculation: Joi.string().allow('', null).optional(),
  loadPhase: Joi.string().allow('', null).optional(),
  suggestedKva: Joi.string().allow('', null).optional(),
  finalisedKva: Joi.string().allow('', null).optional(),
  validityDays: Joi.number().min(0).allow('', null).default(30),
  warrantyMonths: Joi.number().integer().min(0).default(24),
  freightAmount: Joi.number().min(0).default(0),
  validUntil: Joi.date().iso().allow(null),
  status: Joi.string().valid('Draft', 'Pending Approval', 'Approved', 'Sent', 'Accepted', 'Rejected', 'Expired').default('Draft'),
  items: Joi.array().items(quotationItemSchema).min(1).required().messages({
    'array.min': 'At least one line item is required in the quotation',
    'any.required': 'Quotation items are required'
  })
}).unknown(true);

export const updateQuotationStatusSchema = Joi.object({
  status: Joi.string().valid('Draft', 'Pending Approval', 'Approved', 'Sent', 'Accepted', 'Rejected', 'Expired').required().messages({
    'any.only': 'Status must be one of Draft, Pending Approval, Approved, Sent, Accepted, Rejected, Expired',
    'any.required': 'Status is required'
  }),
  notes: Joi.string().allow('', null),
  reason: Joi.string().allow('', null),
  leadId: Joi.alternatives().try(Joi.string(), Joi.object()).allow('', null)
});

