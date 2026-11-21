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
  gstin: Joi.string().trim().pattern(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/).messages({
    'string.empty': 'GSTIN is required',
    'string.pattern.base': 'Enter a valid 15-character GSTIN (e.g. 07AABCM1234C1Z5)'
  }),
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

