import mongoose from 'mongoose';
import { FollowUp, Lead, User } from '../../models/index.js';
import { recordActivity } from '../lead/lead.service.js';
import { sendNotification } from '../notification/notification.service.js';

export const fetchFollowUps = async ({
  leadId,
  status,
  page,
  limit,
  search,
  type,
  user = null
}) => {
  const andConditions = [];

  if (leadId && mongoose.Types.ObjectId.isValid(leadId)) {
    andConditions.push({ leadId });
  }

  if (type) {
    andConditions.push({ type });
  }

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  let sort = { followUpAt: 1 };

  if (status) {
    const s = String(status).toLowerCase().trim();

    if (s === 'today') {
      andConditions.push({
        status: { $ne: 'Completed' },
        doneAt: null,
        followUpAt: { $gte: startOfToday, $lte: endOfToday }
      });
    } else if (s === 'upcoming') {
      andConditions.push({
        status: { $ne: 'Completed' },
        doneAt: null,
        followUpAt: { $gt: endOfToday }
      });
    } else if (s === 'overdue') {
      andConditions.push({
        status: { $ne: 'Completed' },
        doneAt: null,
        followUpAt: { $lt: startOfToday }
      });
    } else if (s === 'completed' || s === 'done') {
      andConditions.push({
        $or: [{ status: 'Completed' }, { doneAt: { $ne: null } }]
      });
      sort = { doneAt: -1, updatedAt: -1, followUpAt: -1 };
    } else if (s !== 'all') {
      andConditions.push({ status });
    }
  }

  if (search && search.trim()) {
    const term = search.trim();
    andConditions.push({
      $or: [
        { title: { $regex: term, $options: 'i' } },
        { followNotes: { $regex: term, $options: 'i' } },
        { notes: { $regex: term, $options: 'i' } }
      ]
    });
  }

  const finalQuery = andConditions.length > 0 ? { $and: andConditions } : {};

  // Build base condition without status to calculate counts for all tabs
  const baseFilter = [];
  if (leadId && mongoose.Types.ObjectId.isValid(leadId)) baseFilter.push({ leadId });
  if (type) baseFilter.push({ type });
  if (search && search.trim()) {
    const term = search.trim();
    baseFilter.push({
      $or: [
        { title: { $regex: term, $options: 'i' } },
        { followNotes: { $regex: term, $options: 'i' } },
        { notes: { $regex: term, $options: 'i' } }
      ]
    });
  }

  // Build tab query helper matching finalQuery pattern exactly for accurate counts
  const makeTabQuery = (tabConditions) => {
    const list = [...baseFilter, ...tabConditions];
    return list.length > 0 ? { $and: list } : {};
  };

  const [total, todayCount, upcomingCount, overdueCount, completedCount] = await Promise.all([
    FollowUp.countDocuments(finalQuery),
    FollowUp.countDocuments(makeTabQuery([
      { status: { $ne: 'Completed' } },
      { doneAt: null },
      { followUpAt: { $gte: startOfToday, $lte: endOfToday } }
    ])),
    FollowUp.countDocuments(makeTabQuery([
      { status: { $ne: 'Completed' } },
      { doneAt: null },
      { followUpAt: { $gt: endOfToday } }
    ])),
    FollowUp.countDocuments(makeTabQuery([
      { status: { $ne: 'Completed' } },
      { doneAt: null },
      { followUpAt: { $lt: startOfToday } }
    ])),
    FollowUp.countDocuments(makeTabQuery([
      { $or: [{ status: 'Completed' }, { doneAt: { $ne: null } }] }
    ]))
  ]);

  const tabCounts = {
    today: todayCount,
    upcoming: upcomingCount,
    overdue: overdueCount,
    done: completedCount
  };

  let mongooseQuery = FollowUp.find(finalQuery)
    .populate({
      path: 'leadId',
      select: 'name company phone city state stage assignedToId ownerId',
      populate: { path: 'assignedToId', select: 'name' }
    })
    .sort(sort);

  const currentPage = Math.max(1, Number(page) || 1);
  const currentLimit = limit !== undefined ? Math.max(1, Number(limit) || 10) : null;

  if (currentLimit) {
    mongooseQuery = mongooseQuery.skip((currentPage - 1) * currentLimit).limit(currentLimit);
  }

  const followUps = await mongooseQuery.lean();

  const formattedItems = followUps.map(f => {
    const leadObj = f.leadId;
    const noteText = f.followNotes || f.notes || '';

    return {
      _id: f._id.toString(),
      type: f.type || 'Call',
      followNotes: noteText,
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
  const type = data.type || 'Call';

  const followUp = await FollowUp.create({
    leadId: data.leadId && mongoose.Types.ObjectId.isValid(data.leadId) ? data.leadId : null,
    createdById: user?._id || user?.id || null,
    type,
    title: (data.title || '').trim() || `${type} Follow-up`,
    followNotes: noteText,
    notes: noteText,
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

    // Notify assigned sales executive of scheduled follow-up
    try {
      const linkedLead = await Lead.findById(followUp.leadId).select('name company assignedToId').lean();
      if (linkedLead?.assignedToId) {
        const creatorName = user?.name || 'Manager';
        const formattedDate = targetDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        await sendNotification({
          userId: linkedLead.assignedToId,
          title: `⏰ Follow-Up Scheduled (${type})`,
          message: `${type} scheduled for "${linkedLead.name || linkedLead.company || 'Lead'}" on ${formattedDate} by ${creatorName}.${noteText ? ` Note: ${noteText}` : ''}`,
          type: 'followup_scheduled',
          entityId: followUp._id.toString(),
          entityType: 'lead',
          link: `/leads/${linkedLead._id}`
        });
      }
    } catch (err) {
      console.warn('Failed to send follow-up notification:', err.message);
    }
  }

  return {
    _id: followUp._id.toString(),
    type: followUp.type,
    followNotes: followUp.followNotes,
    followUpAt: followUp.followUpAt.toISOString(),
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
  if (data.title !== undefined) followUp.title = (data.title || '').trim();
  if (data.followNotes !== undefined || data.notes !== undefined) {
    const noteVal = (data.followNotes !== undefined ? data.followNotes : data.notes || '').trim();
    followUp.followNotes = noteVal;
    followUp.notes = noteVal;
  }
  if (data.followUpAt) {
    followUp.followUpAt = new Date(data.followUpAt);
  }
  if (data.status) followUp.status = data.status;
  if (data.outcome !== undefined) followUp.outcome = (data.outcome || '').trim();
  if (data.doneAt !== undefined) followUp.doneAt = data.doneAt ? new Date(data.doneAt) : null;

  await followUp.save();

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

  return {
    _id: followUp._id.toString(),
    type: followUp.type,
    followNotes: followUp.followNotes,
    followUpAt: followUp.followUpAt.toISOString(),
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
