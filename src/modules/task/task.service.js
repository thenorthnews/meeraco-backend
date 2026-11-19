import mongoose from 'mongoose';
import { Task, Lead, Customer, User } from '../../models/index.js';
import { recordActivity } from '../lead/lead.service.js';

export const fetchTasks = async ({ leadId, customerId, status, ownerId, user = null }) => {
  const query = {};

  if (leadId && mongoose.Types.ObjectId.isValid(leadId)) {
    query.leadId = leadId;
  }
  if (customerId && mongoose.Types.ObjectId.isValid(customerId)) {
    query.customerId = customerId;
  }
  if (status) {
    query.status = status;
  }
  if (ownerId && mongoose.Types.ObjectId.isValid(ownerId)) {
    query.ownerId = ownerId;
  }

  const tasks = await Task.find(query)
    .populate('leadId', 'name company phone city state stage')
    .populate('customerId', 'companyName name phone')
    .populate('ownerId', 'name email role')
    .sort({ dueAt: 1 })
    .lean();

  return tasks.map(t => {
    const leadObj = t.leadId;
    const custObj = t.customerId;
    const ownerObj = t.ownerId;

    return {
      _id: t._id.toString(),
      id: t._id.toString(),
      type: t.type || 'Call',
      title: t.title,
      notes: t.notes || '',
      dueAt: t.dueAt ? new Date(t.dueAt).toISOString() : null,
      doneAt: t.doneAt ? new Date(t.doneAt).toISOString() : null,
      outcome: t.outcome || '',
      status: t.status || 'Pending',
      leadId: leadObj?._id ? leadObj._id.toString() : (t.leadId ? String(t.leadId) : null),
      lead: leadObj ? {
        id: leadObj._id.toString(),
        name: leadObj.name,
        company: leadObj.company,
        phone: leadObj.phone,
        stage: leadObj.stage
      } : null,
      customerId: custObj?._id ? custObj._id.toString() : (t.customerId ? String(t.customerId) : null),
      customer: custObj ? {
        id: custObj._id.toString(),
        name: custObj.name || custObj.companyName
      } : null,
      ownerId: ownerObj?._id ? ownerObj._id.toString() : (t.ownerId ? String(t.ownerId) : null),
      owner: ownerObj ? {
        id: ownerObj._id.toString(),
        name: ownerObj.name
      } : null,
      createdAt: t.createdAt ? new Date(t.createdAt).toISOString() : new Date().toISOString()
    };
  });
};

export const fetchTaskById = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid task ID');
    error.statusCode = 400;
    throw error;
  }

  const task = await Task.findById(id)
    .populate('leadId', 'name company phone stage')
    .populate('customerId', 'companyName name')
    .populate('ownerId', 'name email')
    .lean();

  if (!task) {
    const error = new Error('Task not found');
    error.statusCode = 404;
    throw error;
  }

  return {
    ...task,
    _id: task._id.toString(),
    id: task._id.toString()
  };
};

export const createNewTask = async (data, user = null) => {
  let effectiveOwnerId = data.ownerId || null;

  // If leadId is provided, get owner from lead if not specified
  if (data.leadId && mongoose.Types.ObjectId.isValid(data.leadId)) {
    const lead = await Lead.findById(data.leadId).select('assignedToId ownerId name company');
    if (lead) {
      if (!effectiveOwnerId) {
        effectiveOwnerId = lead.assignedToId || lead.ownerId;
      }
    }
  }

  if (!effectiveOwnerId && user) {
    effectiveOwnerId = user._id || user.id;
  }

  const task = await Task.create({
    leadId: data.leadId && mongoose.Types.ObjectId.isValid(data.leadId) ? data.leadId : null,
    customerId: data.customerId && mongoose.Types.ObjectId.isValid(data.customerId) ? data.customerId : null,
    ownerId: effectiveOwnerId && mongoose.Types.ObjectId.isValid(effectiveOwnerId) ? effectiveOwnerId : null,
    createdById: user?._id || user?.id || null,
    type: data.type || 'Call',
    title: data.title.trim(),
    notes: data.notes ? data.notes.trim() : '',
    dueAt: new Date(data.dueAt),
    status: 'Pending'
  });

  // Log activity on lead if linked
  if (task.leadId) {
    try {
      await recordActivity({
        leadId: task.leadId,
        type: 'FOLLOW_UP_ADDED',
        title: `Follow-up scheduled: ${task.type}`,
        description: `${task.title} (Due: ${new Date(task.dueAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })})`,
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up note:', err.message);
    }
  }

  return {
    _id: task._id.toString(),
    id: task._id.toString(),
    type: task.type,
    title: task.title,
    notes: task.notes,
    dueAt: task.dueAt.toISOString(),
    status: task.status,
    leadId: task.leadId ? task.leadId.toString() : null,
    customerId: task.customerId ? task.customerId.toString() : null,
    ownerId: task.ownerId ? task.ownerId.toString() : null,
    createdAt: task.createdAt.toISOString()
  };
};

export const updateTaskContent = async (id, data, user = null) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid task ID');
    error.statusCode = 400;
    throw error;
  }

  const task = await Task.findById(id);
  if (!task) {
    const error = new Error('Task not found');
    error.statusCode = 404;
    throw error;
  }

  if (data.type) task.type = data.type;
  if (data.title) task.title = data.title.trim();
  if (data.notes !== undefined) task.notes = data.notes.trim();
  if (data.dueAt) task.dueAt = new Date(data.dueAt);
  if (data.status) task.status = data.status;
  if (data.outcome !== undefined) task.outcome = data.outcome;
  if (data.doneAt !== undefined) task.doneAt = data.doneAt ? new Date(data.doneAt) : null;

  await task.save();

  return {
    _id: task._id.toString(),
    id: task._id.toString(),
    type: task.type,
    title: task.title,
    notes: task.notes,
    dueAt: task.dueAt.toISOString(),
    doneAt: task.doneAt ? task.doneAt.toISOString() : null,
    outcome: task.outcome,
    status: task.status,
    leadId: task.leadId ? task.leadId.toString() : null,
    customerId: task.customerId ? task.customerId.toString() : null
  };
};

export const completeTaskWithOutcome = async (id, outcome, user = null) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid task ID');
    error.statusCode = 400;
    throw error;
  }

  const task = await Task.findById(id);
  if (!task) {
    const error = new Error('Task not found');
    error.statusCode = 404;
    throw error;
  }

  task.outcome = String(outcome || '').trim();
  task.doneAt = new Date();
  task.status = 'Completed';

  await task.save();

  // Log activity on lead if linked
  if (task.leadId) {
    try {
      await recordActivity({
        leadId: task.leadId,
        type: 'FOLLOW_UP_COMPLETED',
        title: `Follow-up completed: ${task.type}`,
        description: `${task.title} · Outcome: ${task.outcome}`,
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up complete note:', err.message);
    }
  }

  return {
    _id: task._id.toString(),
    id: task._id.toString(),
    status: task.status,
    doneAt: task.doneAt.toISOString(),
    outcome: task.outcome
  };
};

export const removeTask = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid task ID');
    error.statusCode = 400;
    throw error;
  }

  const task = await Task.findByIdAndDelete(id);
  if (!task) {
    const error = new Error('Task not found');
    error.statusCode = 404;
    throw error;
  }

  return { message: 'Task deleted successfully' };
};
