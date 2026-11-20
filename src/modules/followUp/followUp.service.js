import mongoose from 'mongoose';
import { FollowUp, Lead, User } from '../../models/index.js';
import { recordActivity } from '../lead/lead.service.js';

export const fetchFollowUps = async ({ leadId, status, user = null }) => {
  const query = {};

  if (leadId && mongoose.Types.ObjectId.isValid(leadId)) {
    query.leadId = leadId;
  }
  if (status) {
    query.status = status;
  }

  const followUps = await FollowUp.find(query)
    .populate('leadId', 'name company phone city state stage assignedToId ownerId')
    .sort({ followUpAt: 1, dueAt: 1 })
    .lean();

  return followUps.map(f => {
    const leadObj = f.leadId;
    const noteText = f.followNotes || f.notes || '';
    const atTime = f.followUpAt || f.dueAt ? new Date(f.followUpAt || f.dueAt).toISOString() : null;

    return {
      _id: f._id.toString(),
      id: f._id.toString(),
      type: f.type || 'Call',
      title: f.title,
      followNotes: noteText,
      notes: noteText,
      followUpAt: atTime,
      dueAt: atTime,
      doneAt: f.doneAt ? new Date(f.doneAt).toISOString() : null,
      outcome: f.outcome || '',
      status: f.status || 'Pending',
      leadId: leadObj?._id ? leadObj._id.toString() : (f.leadId ? String(f.leadId) : null),
      lead: leadObj ? {
        id: leadObj._id.toString(),
        name: leadObj.name,
        company: leadObj.company,
        phone: leadObj.phone,
        stage: leadObj.stage
      } : null,
      createdAt: f.createdAt ? new Date(f.createdAt).toISOString() : new Date().toISOString()
    };
  });
};

export const fetchFollowUpById = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid follow-up ID');
    error.statusCode = 400;
    throw error;
  }

  const followUp = await FollowUp.findById(id)
    .populate('leadId', 'name company phone stage')
    .lean();

  if (!followUp) {
    const error = new Error('Follow-up not found');
    error.statusCode = 404;
    throw error;
  }

  const leadObj = followUp.leadId;
  const noteText = followUp.followNotes || followUp.notes || '';
  const atTime = followUp.followUpAt || followUp.dueAt ? new Date(followUp.followUpAt || followUp.dueAt).toISOString() : null;

  return {
    _id: followUp._id.toString(),
    id: followUp._id.toString(),
    type: followUp.type,
    title: followUp.title,
    followNotes: noteText,
    notes: noteText,
    followUpAt: atTime,
    dueAt: atTime,
    doneAt: followUp.doneAt ? new Date(followUp.doneAt).toISOString() : null,
    outcome: followUp.outcome || '',
    status: followUp.status || 'Pending',
    leadId: leadObj?._id ? leadObj._id.toString() : (followUp.leadId ? String(followUp.leadId) : null),
    lead: leadObj ? {
      id: leadObj._id.toString(),
      name: leadObj.name,
      company: leadObj.company,
      phone: leadObj.phone,
      stage: leadObj.stage
    } : null,
    createdAt: followUp.createdAt ? new Date(followUp.createdAt).toISOString() : new Date().toISOString()
  };
};

export const createNewFollowUp = async (data, user = null) => {
  const noteText = (data.followNotes || data.notes || '').trim();
  const targetDate = new Date(data.followUpAt || data.dueAt || new Date());

  const followUp = await FollowUp.create({
    leadId: data.leadId && mongoose.Types.ObjectId.isValid(data.leadId) ? data.leadId : null,
    createdById: user?._id || user?.id || null,
    type: data.type || 'Call',
    title: data.title.trim(),
    followNotes: noteText,
    notes: noteText,
    followUpAt: targetDate,
    dueAt: targetDate,
    status: 'Pending'
  });

  // Log activity on lead if linked
  if (followUp.leadId) {
    try {
      await recordActivity({
        leadId: followUp.leadId,
        type: 'FOLLOW_UP_ADDED',
        title: `Follow-up scheduled: ${followUp.type}`,
        description: `${followUp.title} (At: ${targetDate.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })})`,
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up note:', err.message);
    }
  }

  const atTime = followUp.followUpAt.toISOString();

  return {
    _id: followUp._id.toString(),
    id: followUp._id.toString(),
    type: followUp.type,
    title: followUp.title,
    followNotes: followUp.followNotes,
    notes: followUp.notes,
    followUpAt: atTime,
    dueAt: atTime,
    status: followUp.status,
    leadId: followUp.leadId ? followUp.leadId.toString() : null,
    createdAt: followUp.createdAt.toISOString()
  };
};

export const updateFollowUpContent = async (id, data, user = null) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid follow-up ID');
    error.statusCode = 400;
    throw error;
  }

  const followUp = await FollowUp.findById(id);
  if (!followUp) {
    const error = new Error('Follow-up not found');
    error.statusCode = 404;
    throw error;
  }

  if (data.type) followUp.type = data.type;
  if (data.title) followUp.title = data.title.trim();
  if (data.followNotes !== undefined || data.notes !== undefined) {
    const noteVal = (data.followNotes !== undefined ? data.followNotes : data.notes || '').trim();
    followUp.followNotes = noteVal;
    followUp.notes = noteVal;
  }
  if (data.followUpAt || data.dueAt) {
    const targetDate = new Date(data.followUpAt || data.dueAt);
    followUp.followUpAt = targetDate;
    followUp.dueAt = targetDate;
  }
  if (data.status) followUp.status = data.status;
  if (data.outcome !== undefined) followUp.outcome = (data.outcome || '').trim();
  if (data.doneAt !== undefined) followUp.doneAt = data.doneAt ? new Date(data.doneAt) : null;

  await followUp.save();

  const atTime = (followUp.followUpAt || followUp.dueAt).toISOString();

  return {
    _id: followUp._id.toString(),
    id: followUp._id.toString(),
    type: followUp.type,
    title: followUp.title,
    followNotes: followUp.followNotes,
    notes: followUp.notes,
    followUpAt: atTime,
    dueAt: atTime,
    doneAt: followUp.doneAt ? followUp.doneAt.toISOString() : null,
    outcome: followUp.outcome,
    status: followUp.status,
    leadId: followUp.leadId ? followUp.leadId.toString() : null,
    createdAt: followUp.createdAt.toISOString()
  };
};

export const completeFollowUpWithOutcome = async (id, outcome, user = null) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid follow-up ID');
    error.statusCode = 400;
    throw error;
  }

  const followUp = await FollowUp.findById(id);
  if (!followUp) {
    const error = new Error('Follow-up not found');
    error.statusCode = 404;
    throw error;
  }

  followUp.outcome = outcome.trim();
  followUp.doneAt = new Date();
  followUp.status = 'Completed';

  await followUp.save();

  if (followUp.leadId) {
    try {
      await recordActivity({
        leadId: followUp.leadId,
        type: 'FOLLOW_UP_COMPLETED',
        title: `Follow-up completed: ${followUp.type}`,
        description: `${followUp.title} · Outcome: ${followUp.outcome}`,
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up completion:', err.message);
    }
  }

  const atTime = (followUp.followUpAt || followUp.dueAt).toISOString();

  return {
    _id: followUp._id.toString(),
    id: followUp._id.toString(),
    type: followUp.type,
    title: followUp.title,
    followNotes: followUp.followNotes,
    notes: followUp.notes,
    followUpAt: atTime,
    dueAt: atTime,
    doneAt: followUp.doneAt.toISOString(),
    outcome: followUp.outcome,
    status: followUp.status,
    leadId: followUp.leadId ? followUp.leadId.toString() : null,
    createdAt: followUp.createdAt.toISOString()
  };
};

export const removeFollowUp = async (id, user = null) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error('Invalid follow-up ID');
    error.statusCode = 400;
    throw error;
  }

  const followUp = await FollowUp.findByIdAndDelete(id);
  if (!followUp) {
    const error = new Error('Follow-up not found');
    error.statusCode = 404;
    throw error;
  }

  return { success: true, message: 'Follow-up removed successfully' };
};
