import Joi from 'joi';

export const createBranchSchema = Joi.object({
  code: Joi.string().trim().uppercase().allow('', null).optional(),
  name: Joi.string().trim().min(2).max(100).required().messages({
    'string.empty': 'Branch name is required',
    'any.required': 'Branch name is required'
  }),
  state: Joi.string().trim().required().messages({
    'any.required': 'State is required'
  }),
  city: Joi.string().trim().required().messages({
    'any.required': 'City is required'
  }),
  address: Joi.string().allow('', null).optional(),
  gstin: Joi.string().allow('', null).optional(),
  phone: Joi.string().allow('', null).optional(),
  email: Joi.string().email({ tlds: { allow: false } }).allow('', null).optional(),
  managerId: Joi.string().allow('', null).optional(),
  active: Joi.boolean().optional()
});
