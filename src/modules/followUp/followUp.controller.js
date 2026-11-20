import { ok, created, badRequest, notFound, serverError, paginated } from '../../helpers/response.helper.js';
import * as followUpService from './followUp.service.js';
import { createFollowUpSchema, updateFollowUpSchema, completeFollowUpSchema } from './followUp.validation.js';

export const getFollowUps = async (req, res) => {
  try {
    const { leadId, status, page, limit, search, type } = req.query;
    console.log("🚀 ~ getFollowUps ~ status:", status);
    console.log("🚀 ~ getFollowUps ~ leadId:", leadId);
    console.log("🚀 ~ getFollowUps ~ page:", page, "limit:", limit);
    const result = await followUpService.fetchFollowUps({
      leadId,
      status,
      page: page !== undefined ? Number(page) : undefined,
      limit: limit !== undefined ? Number(limit) : undefined,
      search,
      type,
      user: req.user
    });

    if (page !== undefined || limit !== undefined) {
      return paginated(res, {
        items: result.items,
        total: result.total,
        page: result.page,
        limit: result.limit,
        message: 'Follow-ups fetched successfully'
      });
    }

    return ok(res, 'Follow-ups fetched successfully', result.items || result);
  } catch (error) {
    return serverError(res, 'Failed to fetch follow-ups', error);
  }
};

export const getFollowUpCounts = async (req, res) => {
  try {
    const { leadId } = req.query;
    const counts = await followUpService.fetchFollowUpCounts({
      leadId,
      user: req.user
    });
    return ok(res, 'Follow-up counts fetched successfully', counts);
  } catch (error) {
    return serverError(res, 'Failed to fetch follow-up counts', error);
  }
};

export const getFollowUpById = async (req, res) => {
  try {
    const followUp = await followUpService.fetchFollowUpById(req.params.id);
    return ok(res, 'Follow-up fetched successfully', followUp);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to fetch follow-up', error);
  }
};

export const createFollowUp = async (req, res) => {
  try {
    const { error, value } = createFollowUpSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const followUp = await followUpService.createNewFollowUp(value, req.user);
    return created(res, 'Follow-up created successfully', followUp);
  } catch (error) {
    return serverError(res, 'Failed to create follow-up', error);
  }
};

export const updateFollowUp = async (req, res) => {
  try {
    const { error, value } = updateFollowUpSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const followUp = await followUpService.updateFollowUpContent(req.params.id, value, req.user);
    return ok(res, 'Follow-up updated successfully', followUp);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to update follow-up', error);
  }
};

export const completeFollowUp = async (req, res) => {
  try {
    const { error, value } = completeFollowUpSchema.validate(req.body, { abortEarly: false });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const followUp = await followUpService.completeFollowUpWithOutcome(req.params.id, value.outcome, req.user);
    return ok(res, 'Follow-up completed successfully', followUp);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to complete follow-up', error);
  }
};

export const deleteFollowUp = async (req, res) => {
  try {
    const result = await followUpService.removeFollowUp(req.params.id, req.user);
    return ok(res, result.message);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to delete follow-up', error);
  }
};
