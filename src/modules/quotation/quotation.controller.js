import { ok, created, badRequest, notFound, serverError, paginated } from '../../helpers/response.helper.js';
import * as quotationService from './quotation.service.js';
import { createQuotationSchema, updateQuotationStatusSchema } from './quotation.validation.js';
import { paginationQuerySchema, idParamSchema } from '../../validations/common.validation.js';
import { enqueueQuotationEmail } from '../../queues/email.queue.js';

export const getQuotations = async (req, res) => {
  try {
    const { error: queryErr } = paginationQuerySchema.validate(req.query, { abortEarly: false, stripUnknown: false });
    if (queryErr) {
      return badRequest(res, queryErr.details.map(d => d.message).join(', '));
    }

    const { status, customerId, leadId, branchId, scope, search, range, startDate, endDate, page = 1, limit = 50 } = req.query;
    const result = await quotationService.fetchQuotations({
      status,
      customerId,
      leadId,
      branchId,
      scope,
      search,
      range,
      startDate,
      endDate,
      page,
      limit,
      user: req.user
    });

    return paginated(res, {
      items: result.quotations,
      total: result.total,
      page: result.pageNum,
      limit: result.limitNum,
      counts: result.statusCounts,
      meta: { statusCounts: result.statusCounts },
      message: 'Quotations fetched successfully'
    });
  } catch (error) {
    return serverError(res, 'Failed to fetch quotations', error);
  }
};

export const getQuotationById = async (req, res) => {
  try {
    const quote = await quotationService.fetchQuotationById(req.params.id, req.user);
    return ok(res, 'Quotation fetched successfully', quote);
  } catch (error) {
    if (error.statusCode === 403) return res.status(403).json({ success: false, statusCode: 403, message: error.message });
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to fetch quotation', error);
  }
};

export const createQuotation = async (req, res) => {
  try {
    const { error, value } = createQuotationSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const quotation = await quotationService.createNewQuotation(value, req.user);
    return created(res, 'Quotation generated successfully', quotation);
  } catch (error) {
    if (error.statusCode === 409) {
      return res.status(409).json({
        success: false,
        statusCode: 409,
        message: error.message,
        ...(error.regeneratedTo ? { regeneratedTo: error.regeneratedTo } : {})
      });
    }
    if (error.statusCode === 422) {
      return res.status(422).json({
        success: false,
        statusCode: 422,
        message: error.message
      });
    }
    if (error.statusCode === 403) {
      return res.status(403).json({ success: false, statusCode: 403, message: error.message });
    }
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to create quotation', error);
  }
};

export const updateQuotation = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const updated = await quotationService.updateQuotationContent(req.params.id, req.body, req.user);
    return ok(res, 'Quotation revised & saved successfully', updated);
  } catch (error) {
    if (error.statusCode === 400) return badRequest(res, error.message);
    if (error.statusCode === 403) return res.status(403).json({ success: false, statusCode: 403, message: error.message });
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to update quotation', error);
  }
};

export const reviseQuotation = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const revised = await quotationService.reviseQuotation(req.params.id, req.body || {}, req.user);
    return created(res, 'New quotation revision created successfully', revised);
  } catch (error) {
    if (error.statusCode === 400) return badRequest(res, error.message);
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to create quotation revision', error);
  }
};

export const updateQuotationStatus = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const { error: bodyErr, value } = updateQuotationStatusSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (bodyErr) {
      return badRequest(res, bodyErr.details.map(d => d.message).join(', '));
    }

    const updated = await quotationService.changeQuotationStatus(req.params.id, value.status, value.notes, req.user, value.leadId);
    return ok(res, `Quotation status updated to '${value.status}'`, updated);
  } catch (error) {
    if (error.statusCode === 403) return res.status(403).json({ success: false, statusCode: 403, message: error.message });
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to update quotation status', error);
  }
};

export const deleteQuotation = async (req, res) => {
  try {
    const result = await quotationService.removeQuotation(req.params.id, req.user);
    return ok(res, 'Quotation deleted successfully', result);
  } catch (error) {
    if (error.statusCode === 403) return res.status(403).json({ success: false, statusCode: 403, message: error.message });
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to delete quotation', error);
  }
};

export const emailQuotation = async (req, res) => {
  try {
    const { error: paramErr } = idParamSchema.validate(req.params, { abortEarly: false });
    if (paramErr) {
      return badRequest(res, paramErr.details.map(d => d.message).join(', '));
    }

    const result = await enqueueQuotationEmail({
      quotationId: req.params.id,
      payload: req.body,
      user: req.user,
    });
    const recipient = req.body?.to || 'client';
    return ok(res, `Quotation email queued for ${recipient}`, result);
  } catch (error) {
    if (error.statusCode === 400) return badRequest(res, error.message);
    if (error.statusCode === 404) return notFound(res, error.message);
    return serverError(res, 'Failed to email quotation', error);
  }
};
