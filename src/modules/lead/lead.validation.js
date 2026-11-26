import Joi from 'joi';

const optionalNumber = Joi.alternatives().try(
  Joi.number(),
  Joi.string().regex(/^[0-9.]*$/).allow('', null)
).allow(null);

const phoneRegex = /^\d{10}$/;

export const createLeadSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).required().messages({
    'string.empty': 'Contact name is required',
    'string.min': 'Contact name must be at least 2 characters',
    'any.required': 'Contact name is required'
  }),
  phone: Joi.string().trim().pattern(phoneRegex).required().messages({
    'string.empty': 'Mobile number is required',
    'string.pattern.base': 'Mobile number must be a valid 10-digit number',
    'any.required': 'Mobile number is required'
  }),
  email: Joi.string().trim().email({ tlds: { allow: false } }).required().messages({
    'string.empty': 'Email address is required',
    'string.email': 'Email must be a valid email address',
    'any.required': 'Email address is required'
  }),
  company: Joi.string().trim().min(2).max(150).required().messages({
    'string.empty': 'Company name is required',
    'string.min': 'Company name must be at least 2 characters',
    'any.required': 'Company name is required'
  }),
  companyName: Joi.string().trim().allow('', null).optional(),
  contactPerson: Joi.string().trim().allow('', null).optional(),
  title: Joi.string().trim().allow('', null).optional(),

  state: Joi.string().trim().required().messages({
    'string.empty': 'State is required',
    'any.required': 'State is required'
  }),
  district: Joi.string().trim().required().messages({
    'string.empty': 'District is required',
    'any.required': 'District is required'
  }),
  siteLocation: Joi.string().trim().min(2).required().messages({
    'string.empty': 'Site location is required',
    'string.min': 'Site location must be at least 2 characters',
    'any.required': 'Site location is required'
  }),
  address: Joi.string().allow('', null).optional(),
  city: Joi.string().allow('', null).optional(),
  pincode: Joi.string().allow('', null).optional(),

  productId: Joi.string().trim().required().messages({
    'string.empty': 'Genset model is required',
    'any.required': 'Genset model is required'
  }),
  kva: Joi.alternatives().try(
    Joi.number().positive(),
    Joi.string().trim().regex(/^[0-9.]+$/)
  ).required().messages({
    'string.empty': 'Genset kVA is required',
    'any.required': 'Genset kVA is required'
  }),
  quantity: Joi.alternatives().try(
    Joi.number().integer().min(1),
    Joi.string().trim().regex(/^[0-9]+$/)
  ).required().messages({
    'string.empty': 'Quantity is required',
    'any.required': 'Quantity is required'
  }),
  value: Joi.alternatives().try(
    Joi.number().positive(),
    Joi.string().trim().regex(/^[0-9.]+$/)
  ).required().messages({
    'string.empty': 'Estimated value is required',
    'any.required': 'Estimated value is required'
  }),
  estimatedValue: Joi.alternatives().try(
    Joi.number().positive(),
    Joi.string().trim().regex(/^[0-9.]+$/)
  ).optional(),
  expectedClose: Joi.date().iso().required().messages({
    'date.base': 'Expected close date is required',
    'any.required': 'Expected close date is required'
  }),

  source: Joi.string().trim().required().messages({
    'string.empty': 'Lead source is required',
    'any.required': 'Lead source is required'
  }),
  priority: Joi.string().valid('Hot', 'Warm', 'Cold').required().messages({
    'string.empty': 'Priority is required',
    'any.only': 'Priority must be Hot, Warm, or Cold',
    'any.required': 'Priority is required'
  }),
  stage: Joi.string().valid('New', 'Contacted', 'Qualified', 'Negotiation', 'Won', 'Lost', 'ProposalSent').default('New'),
  branchId: Joi.string().trim().required().messages({
    'string.empty': 'Branch is required',
    'any.required': 'Branch is required'
  }),
  assignedTo: Joi.string().trim().required().messages({
    'string.empty': 'Assigned To is required',
    'any.required': 'Assigned To is required'
  }),
  assignedToId: Joi.string().allow('', null).optional(),
  assignedBy: Joi.string().allow('', null).optional(),
  assignedById: Joi.string().allow('', null).optional(),
  ownerId: Joi.string().allow('', null).optional(),
  notes: Joi.string().trim().min(2).required().messages({
    'string.empty': 'Notes are required',
    'string.min': 'Notes must be at least 2 characters',
    'any.required': 'Notes are required'
  }),
  createdById: Joi.string().allow('', null).optional(),
  createdBy: Joi.string().allow('', null).optional(),
  createdByName: Joi.string().allow('', null).optional(),
  customerId: Joi.string().allow('', null).optional()
}).unknown(true);

export const updateLeadSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).allow('', null),
  contactPerson: Joi.string().trim().allow('', null),
  company: Joi.string().trim().allow('', null),
  companyName: Joi.string().trim().allow('', null),
  phone: Joi.string().trim().pattern(phoneRegex).allow('', null),
  email: Joi.string().trim().email({ tlds: { allow: false } }).allow('', null),
  city: Joi.string().trim().allow('', null),
  state: Joi.string().trim().allow('', null),
  district: Joi.string().trim().allow('', null),
  pincode: Joi.string().allow('', null),
  siteLocation: Joi.string().allow('', null),

  source: Joi.string().allow('', null),
  priority: Joi.string().allow('', null),
  stage: Joi.string().allow('', null),
  active: Joi.boolean().allow(null),

  productId: Joi.string().allow('', null),
  kva: optionalNumber,
  quantity: optionalNumber,
  estimatedValue: optionalNumber,
  value: optionalNumber,
  expectedClose: Joi.date().iso().allow('', null),

  branchId: Joi.string().allow('', null),
  assignedToId: Joi.string().allow('', null),
  assignedTo: Joi.string().allow('', null),
  assignedById: Joi.string().allow('', null),
  assignedBy: Joi.string().allow('', null),
  notes: Joi.any().allow('', null)
}).unknown(true);

export const updateLeadStageSchema = Joi.object({
  stage: Joi.string().trim().optional(),
  status: Joi.string().trim().optional(),
  notes: Joi.any().allow('', null),
  lossReason: Joi.string().allow('', null),
  lostReason: Joi.string().allow('', null)
}).or('stage', 'status').unknown(true);

export const reassignLeadSchema = Joi.object({
  assignedToId: Joi.string().allow('', null),
  assignedTo: Joi.string().allow('', null),
  reason: Joi.string().allow('', null)
});

export const publicEnquirySchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).required().messages({
    'string.empty': 'Your name is required',
    'string.min': 'Name must be at least 2 characters',
    'any.required': 'Your name is required'
  }),
  phone: Joi.string().trim().pattern(phoneRegex).required().messages({
    'string.empty': 'Mobile number is required',
    'string.pattern.base': 'Please enter a valid 10-digit mobile number',
    'any.required': 'Mobile number is required'
  }),
  company: Joi.string().trim().allow('', null).optional(),
  email: Joi.string().trim().email({ tlds: { allow: false } }).allow('', null).optional(),
  state: Joi.string().trim().allow('', null).optional(),
  district: Joi.string().trim().allow('', null).optional(),
  city: Joi.string().trim().allow('', null).optional(),
  kva: Joi.alternatives().try(Joi.number(), Joi.string()).allow('', null).optional(),
  siteLocation: Joi.string().trim().allow('', null).optional(),
  notes: Joi.string().trim().allow('', null).optional()
}).unknown(true);
