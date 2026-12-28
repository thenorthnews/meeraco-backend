import Joi from 'joi';

const phoneRegex = /^\d{10}$/;

export const createBranchSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).required().messages({
    'string.empty': 'Branch name is required',
    'string.min': 'Branch name must be at least 2 characters',
    'string.max': 'Branch name cannot exceed 100 characters',
    'any.required': 'Branch name is required'
  }),
  code: Joi.string().trim().uppercase().min(2).max(10).required().messages({
    'string.empty': 'Branch code is required',
    'string.min': 'Branch code must be at least 2 characters',
    'string.max': 'Branch code cannot exceed 10 characters',
    'any.required': 'Branch code is required'
  }),
  managerId: Joi.string().trim().allow('', null).optional(),
  state: Joi.string().trim().required().messages({
    'string.empty': 'State is required',
    'any.required': 'State is required'
  }),
  states: Joi.array().items(Joi.string().trim()).optional(),
  cities: Joi.array().items(Joi.string().trim()).optional(),
  areas: Joi.array().items(Joi.object({
    state: Joi.string().trim().required(),
    districts: Joi.array().items(Joi.string().trim()).default([])
  })).optional(),
  gstin: Joi.string().trim().required().messages({
    'string.empty': 'GSTIN is required',
    'any.required': 'GSTIN is required'
  }),
  city: Joi.string().trim().required().messages({
    'string.empty': 'City / District is required',
    'any.required': 'City / District is required'
  }),
  address: Joi.string().trim().min(3).required().messages({
    'string.empty': 'Office address is required',
    'string.min': 'Office address must be at least 3 characters',
    'any.required': 'Office address is required'
  }),
  phone: Joi.string().trim().pattern(phoneRegex).required().messages({
    'string.empty': 'Phone number is required',
    'string.pattern.base': 'Phone number must be a valid 10-digit number',
    'any.required': 'Phone number is required'
  }),
  email: Joi.string().trim().email({ tlds: { allow: false } }).required().messages({
    'string.empty': 'Official email is required',
    'string.email': 'Official email must be a valid email address',
    'any.required': 'Official email is required'
  }),
  gstin: Joi.string().allow('', null).optional(),
  active: Joi.boolean().optional()
});

export const updateBranchSchema = createBranchSchema;
