import Joi from 'joi';

export const updateGeneralSettingsSchema = Joi.object({
  companyName: Joi.string().trim().min(2).max(150).messages({
    'string.empty': 'Company name is required',
    'string.min': 'Company name must be at least 2 characters'
  }),
  organizationName: Joi.string().trim().allow('', null),
  registeredAddress: Joi.string().trim().min(5).max(300).messages({
    'string.empty': 'Registered address is required',
    'string.min': 'Registered address must be at least 5 characters'
  }),
  headOfficeAddress: Joi.string().allow('', null),
  companyPhone: Joi.string().trim().pattern(/^\d{10}$/).allow('', null).optional().messages({
    'string.pattern.base': 'Company official phone number must be a valid 10-digit number'
  }),
  companyEmail: Joi.string().trim().email({ tlds: { allow: false } }).allow('', null).optional().messages({
    'string.email': 'Company official email must be a valid email address'
  }),
  gstin: Joi.string().trim().allow('', null).optional(),
  defaultGstPct: Joi.number().min(0).max(28).optional(),
  pnbBank: Joi.object().unknown(true).optional(),
  hdfcBank: Joi.object().unknown(true).optional(),
  autoCapitalizeNames: Joi.boolean().optional(),
  pan: Joi.string().allow('', null),
  cin: Joi.string().allow('', null),
  logoUrl: Joi.string().allow('', null),
  financialYearStart: Joi.string().allow('', null),
  fiscalYearStart: Joi.string().allow('', null),
  dateFormat: Joi.string().allow('', null),
  currency: Joi.string().allow('', null),
  smtpHost: Joi.string().allow('', null),
  smtpPort: Joi.alternatives().try(Joi.number(), Joi.string()).allow('', null),
  smtpUser: Joi.string().allow('', null),
  smtpFrom: Joi.string().allow('', null),
  smtpPass: Joi.string().allow('', null),
  supportEmail: Joi.string().email({ tlds: { allow: false } }).allow('', null),
  supportPhone: Joi.string().allow('', null),
  brandTagline: Joi.string().allow('', null),
  website: Joi.string().allow('', null)
}).min(1);

