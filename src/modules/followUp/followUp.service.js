import mongoose from 'mongoose';
import { FollowUp, Lead, User } from '../../models/index.js';
import { recordActivity } from '../lead/lead.service.js';
import { notifyEvent, NOTIFICATION_TYPE } from '../notification/notification.service.js';
import {
  getIstDateBoundaries,
  buildFollowUpScopeFilter,
  buildFollowUpDateCondition,
  classifyFollowUpBucket,
  summarizeFollowUps
} from './followUp.helper.js';

export const fetchFollowUps = async ({
  leadId,
  status,
  range = 'all',
  scope,
  branchId,
  startDate,
  endDate,
  page,
  limit,
  search,
  type,
  user = null
}) => {
  const now = new Date();
  const istToday = getIstDateBoundaries('today');
  const istRange = getIstDateBoundaries(range, { startDate, endDate });

  const baseFilter = await buildFollowUpScopeFilter({ user, scope, branchId, leadId });
  if (type) baseFilter.push({ type });
  const dateCond = buildFollowUpDateCondition(istRange);
  if (dateCond) {
    baseFilter.push(dateCond);
  }
  if (search && search.trim()) {
    const term = search.trim();
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    const matchedLeads = await Lead.find({
      $or: [
        { name: rx },
        { company: rx },
        { phone: rx },
        { leadNumber: rx }
      ]
    }).select('_id').lean();
    const matchedLeadIds = matchedLeads.map(l => l._id);

    baseFilter.push({
      $or: [
        { title: rx },
        { followNotes: rx },
        { notes: rx },
        { type: rx },
        ...(matchedLeadIds.length ? [{ leadId: { $in: matchedLeadIds } }] : [])
      ]
    });
  }

  const baseQuery = baseFilter.length > 0 ? { $and: baseFilter } : {};
  const s = status ? String(status).trim().toLowerCase() : '';
  const isDoneFilter = s === 'completed' || s === 'done';
  const sort = isDoneFilter ? { doneAt: -1, updatedAt: -1, followUpAt: -1 } : { followUpAt: 1 };

  // Fetch matching set in server-controlled order so counts and list share the exact same rule
  const allMatching = await FollowUp.find(baseQuery)
    .populate({
      path: 'leadId',
      select: 'name company phone city state stage assignedToId ownerId',
      populate: { path: 'assignedToId', select: 'name' }
    })
    .sort(sort)
    .lean();

  const tabCounts = summarizeFollowUps(allMatching, now);

  let filteredItems = allMatching;
  if (s && s !== 'all') {
    const targetBucket = isDoneFilter ? 'done' : s;
    if (['done', 'overdue', 'today', 'upcoming'].includes(targetBucket)) {
      filteredItems = allMatching.filter(f => classifyFollowUpBucket(f, now, istToday.end) === targetBucket);
    } else {
      filteredItems = allMatching.filter(f => String(f.status || '').toLowerCase() === s);
    }
  }

  const total = filteredItems.length;
  const currentPage = Math.max(1, Number(page) || 1);
  const currentLimit = limit !== undefined ? Math.max(1, Number(limit) || 10) : null;
  const followUps = currentLimit
    ? filteredItems.slice((currentPage - 1) * currentLimit, currentPage * currentLimit)
    : filteredItems;

  const formattedItems = followUps.map(f => {
    const leadObj = f.leadId;
    const noteText = f.followNotes || f.notes || '';

    return {
      _id: f._id.toString(),
      type: f.type || 'Call',
      followNotes: noteText,
      notes: noteText,
      followUpAt: f.followUpAt ? new Date(f.followUpAt).toISOString() : null,
      doneAt: f.doneAt ? new Date(f.doneAt).toISOString() : null,
      outcome: f.outcome || '',
      status: f.status || 'Pending',
      leadId: leadObj?._id ? leadObj._id.toString() : (f.leadId ? String(f.leadId) : null),
      lead: leadObj ? {
        id: leadObj._id.toString(),
        name: leadObj.name,
        company: leadObj.company,
        phone: leadObj.phone,
        city: leadObj.city || '',
        state: leadObj.state || '',
        stage: leadObj.stage || '',
        assignedTo: leadObj.assignedToId?.name || leadObj.assignedTo || 'Unassigned'
      } : null,
      createdAt: f.createdAt ? new Date(f.createdAt).toISOString() : new Date().toISOString()
    };
  });

  if (currentLimit) {
    return {
      items: formattedItems,
      total,
      counts: tabCounts,
      page: currentPage,
      limit: currentLimit,
      totalPages: Math.ceil(total / currentLimit) || 1
    };
  }

  return {
    items: formattedItems,
    total,
    counts: tabCounts,
    page: 1,
    limit: total,
    totalPages: 1
  };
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

  return {
    _id: followUp._id.toString(),
    type: followUp.type,
    followNotes: noteText,
    notes: noteText,
    followUpAt: followUp.followUpAt ? new Date(followUp.followUpAt).toISOString() : null,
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
  const targetDate = new Date(data.followUpAt || new Date());
  if (isNaN(targetDate.getTime()) || targetDate.getTime() < Date.now() - 60000) {
    const error = new Error('Follow-up date and time cannot be in the past');
    error.statusCode = 400;
    throw error;
  }
  const type = data.type || 'Call';
  const validLeadId = data.leadId && mongoose.Types.ObjectId.isValid(data.leadId) ? data.leadId : null;
  const linkedLead = validLeadId
    ? await Lead.findById(validLeadId).select('name company assignedToId').lean()
    : null;
  const creatorId = user?._id || user?.id || null;
  const explicitAssignee = data.assignedToId || data.assignedTo;
  const assignedToId = (explicitAssignee && mongoose.Types.ObjectId.isValid(explicitAssignee))
    ? explicitAssignee
    : (linkedLead?.assignedToId || creatorId || null);

  const followUp = await FollowUp.create({
    leadId: validLeadId,
    createdById: creatorId,
    assignedToId,
    type,
    title: (data.title || '').trim() || `${type} Follow-up`,
    followNotes: noteText,
    followUpAt: targetDate,
    status: 'Pending'
  });

  // Log activity on lead if linked
  if (followUp.leadId) {
    try {
      await recordActivity({
        leadId: followUp.leadId,
        followUpId: followUp._id,
        type: 'FOLLOW_UP',
        title: followUp.type,
        description: noteText,
        followType: followUp.type,
        followUpAt: targetDate,
        followNotes: noteText,
        status: 'Pending',
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up note:', err.message);
    }

    // Notify ONLY the assigned user of scheduled follow-up (skip if acting user === assignedTo)
    const targetAssigneeId = assignedToId ? String(assignedToId) : null;
    const actorId = creatorId ? String(creatorId) : null;
    if (targetAssigneeId && targetAssigneeId !== actorId) {
      const creatorName = user?.name || 'Manager';
      const formattedDate = targetDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
      await notifyEvent(NOTIFICATION_TYPE.FOLLOWUP_SCHEDULED, {
        userId: targetAssigneeId,
        excludeUserId: actorId,
        followUpId: followUp._id.toString(),
        leadId: linkedLead?._id ? linkedLead._id.toString() : '',
        leadLabel: linkedLead?.name || linkedLead?.company || 'Lead',
        followUpType: type,
        formattedDate,
        actorName: creatorName,
        noteText
      });
    }
  }

  return {
    _id: followUp._id.toString(),
    type: followUp.type,
    followNotes: followUp.followNotes,
    followUpAt: followUp.followUpAt.toISOString(),
    status: followUp.status,
    leadId: followUp.leadId ? followUp.leadId.toString() : null,
    assignedToId: followUp.assignedToId ? followUp.assignedToId.toString() : null,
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
  if (data.title !== undefined) followUp.title = (data.title || '').trim();
  if (data.followNotes !== undefined || data.notes !== undefined) {
    const noteVal = (data.followNotes !== undefined ? data.followNotes : data.notes || '').trim();
    followUp.followNotes = noteVal;
  }
  if (data.followUpAt) {
    const nextDate = new Date(data.followUpAt);
    if (isNaN(nextDate.getTime()) || nextDate.getTime() < Date.now() - 60000) {
      const error = new Error('Follow-up date and time cannot be in the past');
      error.statusCode = 400;
      throw error;
    }
    followUp.followUpAt = nextDate;
  }
  if (data.status) followUp.status = data.status;
  if (data.outcome !== undefined) followUp.outcome = (data.outcome || '').trim();
  if (data.doneAt !== undefined) followUp.doneAt = data.doneAt ? new Date(data.doneAt) : null;
  const updatedAssignee = data.assignedToId || data.assignedTo;
  if (updatedAssignee && mongoose.Types.ObjectId.isValid(updatedAssignee)) {
    followUp.assignedToId = updatedAssignee;
  }

  await followUp.save();

  const linkedLeadForUpdate = followUp.leadId
    ? await Lead.findById(followUp.leadId).select('name company assignedToId').lean()
    : null;

  if (followUp.leadId) {
    try {
      const noteVal = (data.followNotes !== undefined ? data.followNotes : data.notes !== undefined ? data.notes : followUp.followNotes || '').trim();

      await recordActivity({
        leadId: followUp.leadId,
        followUpId: followUp._id,
        type: 'FOLLOW_UP',
        title: followUp.type,
        description: noteVal,
        followType: followUp.type,
        followUpAt: followUp.followUpAt,
        followNotes: noteVal,
        status: followUp.status,
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up update:', err.message);
    }
  }

  // Notify ONLY the assigned user on follow-up update (skip if acting user === assignedTo)
  const updateActorId = user?._id || user?.id ? String(user._id || user.id) : null;
  const updateTargetId = followUp.assignedToId
    ? String(followUp.assignedToId)
    : (linkedLeadForUpdate?.assignedToId ? String(linkedLeadForUpdate.assignedToId) : null);
  if (updateTargetId && updateTargetId !== updateActorId && followUp.status !== 'Completed') {
    const formattedDate = followUp.followUpAt
      ? new Date(followUp.followUpAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
      : '';
    await notifyEvent(NOTIFICATION_TYPE.FOLLOWUP_SCHEDULED, {
      userId: updateTargetId,
      excludeUserId: updateActorId,
      isRescheduled: true,
      followUpId: followUp._id.toString(),
      leadId: followUp.leadId ? followUp.leadId.toString() : '',
      leadLabel: linkedLeadForUpdate?.name || linkedLeadForUpdate?.company || 'Lead',
      followUpType: followUp.type,
      formattedDate,
      actorName: user?.name || 'User',
      noteText: followUp.followNotes || ''
    });
  }

  return {
    _id: followUp._id.toString(),
    type: followUp.type,
    followNotes: followUp.followNotes,
    followUpAt: followUp.followUpAt.toISOString(),
    doneAt: followUp.doneAt ? followUp.doneAt.toISOString() : null,
    outcome: followUp.outcome,
    status: followUp.status,
    leadId: followUp.leadId ? followUp.leadId.toString() : null,
    assignedToId: followUp.assignedToId ? followUp.assignedToId.toString() : null,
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

  if (outcome && typeof outcome === 'string') {
    followUp.outcome = outcome.trim();
  }
  followUp.doneAt = new Date();
  followUp.status = 'Completed';

  await followUp.save();

  if (followUp.leadId) {
    try {
      const noteVal = (followUp.followNotes || followUp.notes || '').trim();
      await recordActivity({
        leadId: followUp.leadId,
        type: 'FOLLOW_UP',
        title: followUp.type,
        description: noteVal,
        followType: followUp.type,
        followUpAt: followUp.followUpAt,
        followNotes: noteVal,
        ...(followUp.outcome ? { outcome: followUp.outcome } : {}),
        status: 'Completed',
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up completion:', err.message);
    }
  }

  return {
    _id: followUp._id.toString(),
    type: followUp.type,
    followNotes: followUp.followNotes,
    followUpAt: followUp.followUpAt.toISOString(),
    doneAt: followUp.doneAt.toISOString(),
    outcome: followUp.outcome,
    status: followUp.status,
    leadId: followUp.leadId ? followUp.leadId.toString() : null,
    assignedToId: followUp.assignedToId ? followUp.assignedToId.toString() : null,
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

  if (followUp.leadId) {
    try {
      const noteVal = (followUp.followNotes || followUp.notes || '').trim();
      await recordActivity({
        leadId: followUp.leadId,
        type: 'FOLLOW_UP',
        title: followUp.type,
        description: noteVal,
        followType: followUp.type,
        followUpAt: followUp.followUpAt,
        followNotes: noteVal,
        status: 'Deleted',
        user
      });
    } catch (err) {
      console.warn('Lead activity log on follow-up removal:', err.message);
    }
  }

  return { success: true, message: 'Follow-up removed successfully' };
};
