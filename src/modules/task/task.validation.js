import Joi from 'joi';

export const createTaskSchema = Joi.object({
  leadId: Joi.string().allow('', null),
  customerId: Joi.string().allow('', null),
  type: Joi.string().valid('Call', 'Visit', 'Meeting', 'Email', 'Follow-up', 'Other').default('Call'),
  title: Joi.string().trim().required().messages({
    'any.required': 'Follow-up task title is required'
  }),
  notes: Joi.string().allow('', null),
  dueAt: Joi.date().iso().required().messages({
    'any.required': 'Follow-up date and time is required'
  }),
  ownerId: Joi.string().allow('', null)
}).unknown(true);

export const updateTaskSchema = Joi.object({
  type: Joi.string().valid('Call', 'Visit', 'Meeting', 'Email', 'Follow-up', 'Other'),
  title: Joi.string().trim(),
  notes: Joi.string().allow('', null),
  dueAt: Joi.date().iso(),
  doneAt: Joi.date().iso().allow(null),
  outcome: Joi.string().allow('', null),
  status: Joi.string().valid('Pending', 'Completed', 'Overdue', 'Cancelled')
}).unknown(true);

export const completeTaskSchema = Joi.object({
  outcome: Joi.string().trim().required().messages({
    'any.required': 'Outcome is required to complete follow-up'
  })
});
