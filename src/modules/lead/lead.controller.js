import { ok, created, badRequest, notFound, forbidden, serverError, paginated } from '../../helpers/response.helper.js';
import { enqueueLeadEmail } from '../../queues/email.queue.js';
import * as leadService from './lead.service.js';
import { createLeadSchema, updateLeadSchema, updateLeadStageSchema, reassignLeadSchema, publicEnquirySchema } from './lead.validation.js';
import { idParamSchema } from '../../validations/common.validation.js';

/**
 * Common Error Handler for Lead Controller
 */
const handleLeadError = (res, error, defaultMsg) => {
  if (error.statusCode === 400) return badRequest(res, error.message);
  if (error.statusCode === 403) return forbidden(res, error.message);
  if (error.statusCode === 404) return notFound(res, error.message);
  return serverError(res, defaultMsg, error);
};

export const lookupLeadByPhone = async (req, res) => {
  try {
    const companySearch = req.query.companySearch;
    if (companySearch !== undefined) {
      const suggestions = await leadService.searchCompanySuggestions(companySearch, req.query.limit);
      return ok(res, 'Company suggestions fetched', suggestions);
    }

    const company = req.query.company || '';
    if (company) {
      const record = await leadService.lookupContactByCompany(company, req.user);
      return ok(res, record ? 'Existing company found' : 'No existing company found', record);
    }

    const phone = req.query.phone || req.query.mobile || '';
    const record = await leadService.lookupContactByPhone(phone, req.user);
    return ok(res, record ? 'Existing contact found' : 'No existing contact found', record);
  } catch (error) {
    return serverError(res, 'Failed to lookup existing contact', error);
  }
};

export const getLeads = async (req, res) => {
  try {
    const { stage, status, quotationStatus, source, priority, branchId, customerId, date, range, startDate, endDate, search, scope, page = 1, limit = 10 } = req.query;
    const targetStatus = status || stage;
    const result = await leadService.fetchLeads({
      stage: targetStatus,
      status: targetStatus,
      quotationStatus,
      source,
      priority,
      branchId,
      customerId,
      date,
      range,
      startDate,
      endDate,
      search,
      scope,
      page,
      limit,
      user: req.user
    });
    console.log("🚀 getLeads:", result)

    return paginated(res, {
      items: result.leads,
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
      counts: result.counts,
      message: 'Leads fetched successfully'
    });
  } catch (error) {
    return serverError(res, 'Failed to fetch leads', error);
  }
};

export const getLeadById = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const lead = await leadService.fetchLeadById(req.params.id, req.user);
    return ok(res, 'Lead details fetched successfully', lead);
  } catch (error) {
    return handleLeadError(res, error, 'Failed to fetch lead');
  }
};

export const getLeadActivities = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const { page = 1, limit = 5, filter, type } = req.query;

    const result = await leadService.fetchLeadActivities(req.params.id, {
      page: Number(page) || 1,
      limit: Number(limit) || 5,
      filter: filter || type
    });

    return paginated(res, {
      items: result.items,
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
      message: 'Lead activities fetched successfully'
    });
  } catch (error) {
    return serverError(res, 'Failed to fetch lead activities', error);
  }
};

export const createLead = async (req, res) => {
  try {
    console.log('[CREATE LEAD PAYLOAD]', req.body);
    const { error, value } = createLeadSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const lead = await leadService.createNewLead(value, req.user);
    return created(res, 'Lead created successfully', lead);
  } catch (error) {
    console.log("error l erroread",error)
    return handleLeadError(res, error, 'Failed to create lead');
  }
};

export const updateLead = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const { error, value } = updateLeadSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const updated = await leadService.updateLeadDetails(req.params.id, value, req.user);
    return ok(res, 'Lead updated successfully', updated);
  } catch (error) {
    return handleLeadError(res, error, 'Failed to update lead');
  }
};

export const updateLeadStage = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const { error: bodyErr, value } = updateLeadStageSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (bodyErr) {
      return badRequest(res, bodyErr.details.map(d => d.message).join(', '));
    }

    const targetStatus = value.status || value.stage;
    value.stage = targetStatus;
    value.status = targetStatus;

    const updated = await leadService.updateStage(req.params.id, value, req.user);
    return ok(res, `Lead status updated to '${targetStatus}'`, updated);
  } catch (error) {
    return handleLeadError(res, error, 'Failed to update lead status');
  }
};

export const reassignLead = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const { error: bodyErr, value } = reassignLeadSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (bodyErr) {
      return badRequest(res, bodyErr.details.map(d => d.message).join(', '));
    }

    const updated = await leadService.reassign(req.params.id, value, req.user);
    return ok(res, 'Lead reassigned successfully', updated);
  } catch (error) {
    return handleLeadError(res, error, 'Failed to reassign lead');
  }
};

export const deleteLead = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const result = await leadService.deleteLead(req.params.id, req.user);
    return ok(res, 'Lead deleted successfully', result);
  } catch (error) {
    return handleLeadError(res, error, 'Failed to delete lead');
  }
};

export const submitEnquiry = async (req, res) => {
  try {
    const { error, value } = publicEnquirySchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const result = await leadService.submitPublicEnquiry(value);
    return created(res, 'Thank you! Your enquiry has been submitted successfully.', result);
  } catch (error) {
    return handleLeadError(res, error, 'Failed to submit enquiry');
  }
};

export const sendLeadEmailController = async (req, res) => {
  try {
    const toEmail = String(req.body?.to || '').trim();
    if (!toEmail) {
      return badRequest(res, 'Recipient email address is required');
    }
    const result = await enqueueLeadEmail({
      toEmail,
      cc: req.body?.cc,
      subject: req.body?.subject,
      message: req.body?.message,
    });
    return ok(res, `Email queued for ${toEmail}`, result);
  } catch (error) {
    return serverError(res, 'Failed to queue lead email', error);
  }
};
