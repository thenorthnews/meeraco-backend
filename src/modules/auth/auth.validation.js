import Joi from 'joi';

export const loginSchema = Joi.object({
  email: Joi.string().email({ tlds: { allow: false } }).required().messages({
    'string.email': 'Please provide a valid email address',
    'any.required': 'Email is required'
  }),
  password: Joi.string().min(6).required().messages({
    'string.min': 'Password must be at least 6 characters long',
    'any.required': 'Password is required'
  }),
  deviceToken: Joi.string().trim().allow('', null).optional(),
  deviceId: Joi.string().trim().allow('', null).optional(),
  platform: Joi.string().trim().lowercase().valid('web', 'android', 'ios').optional()
});
