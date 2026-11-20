import Joi from 'joi';

export const createFollowUpSchema = Joi.object({
  leadId: Joi.string().allow('', null),
  type: Joi.string().valid('Call', 'Visit', 'Meeting', 'Email', 'Follow-up', 'Other').default('Call'),
  title: Joi.string().trim().required().messages({
    'any.required': 'Follow-up title is required'
  }),
  followNotes: Joi.string().allow('', null),
  notes: Joi.string().allow('', null),
  followUpAt: Joi.date().iso().required().messages({
    'any.required': 'Follow-up date and time is required'
  })
}).unknown(false);

export const updateFollowUpSchema = Joi.object({
  leadId: Joi.string().allow('', null),
  type: Joi.string().valid('Call', 'Visit', 'Meeting', 'Email', 'Follow-up', 'Other'),
  title: Joi.string().trim(),
  followNotes: Joi.string().allow('', null),
  notes: Joi.string().allow('', null),
  followUpAt: Joi.date().iso(),
  doneAt: Joi.date().iso().allow(null),
  outcome: Joi.string().allow('', null),
  status: Joi.string().valid('Pending', 'Completed', 'Overdue', 'Cancelled')
}).unknown(false);

export const completeFollowUpSchema = Joi.object({
  outcome: Joi.string().trim().required().messages({
    'any.required': 'Outcome is required to complete follow-up'
  })
});
