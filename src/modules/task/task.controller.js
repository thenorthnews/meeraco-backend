import { ok, created, badRequest, notFound, serverError } from '../../helpers/response.helper.js';
import * as taskService from './task.service.js';
import { createTaskSchema, updateTaskSchema, completeTaskSchema } from './task.validation.js';

export const getTasks = async (req, res) => {
  try {
    const { leadId, customerId, status, ownerId } = req.query;
    const tasks = await taskService.fetchTasks({
      leadId,
      customerId,
      status,
      ownerId,
      user: req.user
    });
    return ok(res, 'Tasks fetched successfully', tasks);
  } catch (error) {
    return serverError(res, 'Failed to fetch tasks', error);
  }
};

export const getTaskById = async (req, res) => {
  try {
    const task = await taskService.fetchTaskById(req.params.id);
    return ok(res, 'Task fetched successfully', task);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to fetch task', error);
  }
};

export const createTask = async (req, res) => {
  try {
    const { error, value } = createTaskSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const task = await taskService.createNewTask(value, req.user);
    return created(res, 'Follow-up task created successfully', task);
  } catch (error) {
    return serverError(res, 'Failed to create follow-up task', error);
  }
};

export const updateTask = async (req, res) => {
  try {
    const { error, value } = updateTaskSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const task = await taskService.updateTaskContent(req.params.id, value, req.user);
    return ok(res, 'Task updated successfully', task);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to update task', error);
  }
};

export const completeTask = async (req, res) => {
  try {
    const { error, value } = completeTaskSchema.validate(req.body, { abortEarly: false });
    if (error) {
      return badRequest(res, error.details.map(d => d.message).join(', '));
    }

    const task = await taskService.completeTaskWithOutcome(req.params.id, value.outcome, req.user);
    return ok(res, 'Follow-up completed successfully', task);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to complete task', error);
  }
};

export const deleteTask = async (req, res) => {
  try {
    const result = await taskService.removeTask(req.params.id);
    return ok(res, result.message);
  } catch (error) {
    if (error.statusCode === 404) return notFound(res, error.message);
    if (error.statusCode === 400) return badRequest(res, error.message);
    return serverError(res, 'Failed to delete task', error);
  }
};
