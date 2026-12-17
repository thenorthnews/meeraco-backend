import mongoose from 'mongoose';
import { Branch, Lead } from '../../models/index.js';

const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata (+05:30)

/**
 * Convert a Date into IST wall-clock components (year, monthIndex, day, dayOfWeek).
 */
const getIstParts = (date = new Date()) => {
  const istShifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: istShifted.getUTCFullYear(),
    month: istShifted.getUTCMonth(),
    day: istShifted.getUTCDate(),
    dayOfWeek: istShifted.getUTCDay() // 0 = Sun, 1 = Mon, ... 6 = Sat
  };
};

/**
 * Create a UTC Date corresponding to IST wall-clock time (year, month, day, hh, mm, ss, ms).
 */
const istDate = (year, month, day, hh = 0, mm = 0, ss = 0, ms = 0) =>
  new Date(Date.UTC(year, month, day, hh, mm, ss, ms) - IST_OFFSET_MS);

/**
 * Resolve Asia/Kolkata date boundaries for range = today | yesterday | thisWeek | thisMonth | all
 * (or explicit startDate / endDate).
 * Week runs Mon 00:00 -> Sun 23:59:59.999 IST.
 */
export const getIstDateBoundaries = (range = 'all', { startDate, endDate } = {}) => {
  if (startDate && endDate) {
    const start = new Date(`${startDate}T00:00:00.000+05:30`);
    const end = new Date(`${endDate}T23:59:59.999+05:30`);
    return { start, end };
  }
  if (startDate || endDate) {
    const parseIst = (val, isEnd) => {
      if (!val) return null;
      const str = String(val).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        const [y, m, d] = str.split('-').map(Number);
        return isEnd ? istDate(y, m - 1, d, 23, 59, 59, 999) : istDate(y, m - 1, d, 0, 0, 0, 0);
      }
      const parsed = new Date(str);
      return isNaN(parsed.getTime()) ? null : parsed;
    };
    const start = parseIst(startDate, false) || new Date(0);
    const end = parseIst(endDate, true) || new Date();
    if (start && end) return { start, end };
  }

  const { year, month, day, dayOfWeek } = getIstParts(new Date());
  const startOfToday = istDate(year, month, day, 0, 0, 0, 0);
  const endOfToday = istDate(year, month, day, 23, 59, 59, 999);

  switch (String(range || 'all').trim()) {
    case 'today':
      return { start: startOfToday, end: endOfToday };
    case 'yesterday':
      return {
        start: istDate(year, month, day - 1, 0, 0, 0, 0),
        end: istDate(year, month, day - 1, 23, 59, 59, 999)
      };
    case 'thisWeek':
    case 'week': {
      // Monday 00:00 -> Sunday 23:59:59.999 IST
      const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const monDay = day + diffToMonday;
      return {
        start: istDate(year, month, monDay, 0, 0, 0, 0),
        end: istDate(year, month, monDay + 6, 23, 59, 59, 999)
      };
    }
    case 'thisMonth':
    case 'month':
      return {
        start: istDate(year, month, 1, 0, 0, 0, 0),
        end: istDate(year, month + 1, 0, 23, 59, 59, 999)
      };
    case 'custom': {
      if (!startDate || !endDate) return null;
      const start = new Date(`${startDate}T00:00:00.000+05:30`);
      const end = new Date(`${endDate}T23:59:59.999+05:30`);
      return { start, end };
    }
    case 'all':
    default:
      return null;
  }
};

/**
 * Resolve effective scope & role permissions for a user.
 */
export const resolveUserScopeAccess = (user, requestedScope) => {
  const roleCode = (
    user?.role?.code ||
    user?.role?.name ||
    (typeof user?.role === 'string' ? user.role : '') ||
    user?.roleName ||
    user?.roleId?.name ||
    ''
  ).toString().toLowerCase();

  const isAdmin = roleCode.includes('admin') || roleCode.includes('super') || roleCode.includes('owner');
  const isManager = roleCode.includes('manager') || roleCode.includes('head');

  const userRole = user?.roleId || {};
  const fromList = Array.isArray(userRole.permissionsList) ? userRole.permissionsList : [];
  const fromObj = (userRole.simplifiedPermissions && typeof userRole.simplifiedPermissions === 'object')
    ? Object.keys(userRole.simplifiedPermissions).filter(k => Boolean(userRole.simplifiedPermissions[k]))
    : [];
  const hasExplicitConfig = Boolean(
    userRole.simplifiedPermissions && typeof userRole.simplifiedPermissions === 'object' && Object.keys(userRole.simplifiedPermissions).length > 0
  ) || fromList.length > 0;

  const canViewOtherLeads = isAdmin || (
    hasExplicitConfig
      ? (fromList.includes('view_all_leads') || fromObj.includes('view_all_leads'))
      : isManager
  );

  const normalizedReq = String(requestedScope || '').trim().toLowerCase();
  let effectiveScope;
  if (normalizedReq === 'my' || normalizedReq === 'me') {
    effectiveScope = 'my';
  } else if (normalizedReq === 'team') {
    effectiveScope = canViewOtherLeads ? 'team' : 'my';
  } else {
    // Default when scope omitted: role-based (Admin / Manager / view_all_leads -> team, else my)
    effectiveScope = canViewOtherLeads ? 'team' : 'my';
  }

  return { isAdmin, isManager, canViewOtherLeads, effectiveScope };
};

/**
 * Build MongoDB leadIds / followUp scope filter matching scope (my|team) & branchId.
 */
export const buildFollowUpScopeFilter = async ({ user, scope, branchId, leadId }) => {
  const { isAdmin, effectiveScope } = resolveUserScopeAccess(user, scope);

  let branchObjectId = null;
  if (branchId && branchId !== 'All' && branchId !== 'all') {
    if (mongoose.Types.ObjectId.isValid(branchId)) {
      branchObjectId = new mongoose.Types.ObjectId(branchId);
    } else {
      const bMatch = await Branch.findOne({ $or: [{ name: branchId }, { code: branchId }] }).select('_id').lean();
      if (bMatch) branchObjectId = bMatch._id;
    }
  }

  const conditions = [];
  if (leadId && mongoose.Types.ObjectId.isValid(leadId)) {
    conditions.push({ leadId: new mongoose.Types.ObjectId(leadId) });
  }

  if (user) {
    const currentUserId = user._id || user.id;
    const userObjId = mongoose.Types.ObjectId.isValid(currentUserId)
      ? new mongoose.Types.ObjectId(currentUserId)
      : currentUserId;
    const userBranchId = user.branchId?._id || (mongoose.Types.ObjectId.isValid(user.branchId) ? new mongoose.Types.ObjectId(user.branchId) : null);

    if (effectiveScope === 'my' && userObjId) {
      const myLeadFilter = {
        assignedToId: userObjId,
        ...(branchObjectId ? { branchId: branchObjectId } : {})
      };
      const myLeads = await Lead.find(myLeadFilter).select('_id').lean();
      const myLeadIds = myLeads.map(l => l._id);
      conditions.push({
        $or: [
          { assignedToId: userObjId },
          ...(myLeadIds.length > 0 ? [{ leadId: { $in: myLeadIds } }] : [])
        ]
      });
    } else if (branchObjectId) {
      const branchLeads = await Lead.find({ branchId: branchObjectId }).select('_id').lean();
      conditions.push({ leadId: { $in: branchLeads.map(l => l._id) } });
    } else if (!isAdmin) {
      const managedBranches = await Branch.find({
        $or: [{ managerId: userObjId }, { headId: userObjId }, { managers: userObjId }]
      }).select('_id').lean();
      const rawIds = [
        ...managedBranches.map(b => String(b._id)),
        ...(Array.isArray(user.branches) ? user.branches.map(b => String(b?._id || b?.id || b)) : []),
        ...(Array.isArray(user.branchIds) ? user.branchIds.map(b => String(b?._id || b?.id || b)) : []),
        ...(userBranchId ? [String(userBranchId)] : [])
      ].filter(id => mongoose.Types.ObjectId.isValid(id));
      const uniqueBranchIds = [...new Set(rawIds)].map(id => new mongoose.Types.ObjectId(id));
      const branchLeads = uniqueBranchIds.length > 0
        ? await Lead.find({ branchId: { $in: uniqueBranchIds } }).select('_id').lean()
        : [];
      const branchLeadIds = branchLeads.map(l => l._id);
      conditions.push({
        $or: [
          { createdById: userObjId },
          ...(branchLeadIds.length > 0 ? [{ leadId: { $in: branchLeadIds } }] : [])
        ]
      });
    }
  } else if (branchObjectId) {
    const branchLeads = await Lead.find({ branchId: branchObjectId }).select('_id').lean();
    conditions.push({ leadId: { $in: branchLeads.map(l => l._id) } });
  }

  return conditions;
};

/**
 * Build MongoDB date condition for follow-ups matching `followUpAt` OR `doneAt` within `istRange`.
 */
export const buildFollowUpDateCondition = (istRange) => {
  if (!istRange) return null;
  return {
    $or: [
      { followUpAt: { $gte: istRange.start, $lte: istRange.end } },
      { doneAt: { $gte: istRange.start, $lte: istRange.end } },
      { followUpAt: { $lt: new Date() }, doneAt: null, status: { $nin: ['Completed', 'completed', 'Done', 'done'] } }
    ]
  };
};

/**
 * Classify a follow-up relative to `now` in Asia/Kolkata:
 * - done: status completed/done or doneAt != null
 * - overdue: not done AND followUpAt < now
 * - today: not done AND followUpAt >= now AND followUpAt <= endOfToday (IST)
 * - upcoming: not done AND followUpAt > endOfToday (IST)
 */
export const classifyFollowUpBucket = (f, now = new Date(), endOfTodayIst = null) => {
  const st = String(f.status || '').trim().toLowerCase();
  if (st === 'completed' || st === 'done' || f.doneAt != null) {
    return 'done';
  }
  const endToday = endOfTodayIst || getIstDateBoundaries('today').end;
  const due = new Date(f.followUpAt);
  if (due < now) return 'overdue';
  if (due <= endToday) return 'today';
  return 'upcoming';
};

/**
 * Summarize an array of follow-ups into { total, today, upcoming, overdue, done, pending }.
 */
export const summarizeFollowUps = (followUps = [], now = new Date()) => {
  const endToday = getIstDateBoundaries('today').end;
  let today = 0;
  let upcoming = 0;
  let overdue = 0;
  let done = 0;

  for (const f of followUps) {
    const bucket = classifyFollowUpBucket(f, now, endToday);
    if (bucket === 'done') done += 1;
    else if (bucket === 'overdue') overdue += 1;
    else if (bucket === 'today') today += 1;
    else upcoming += 1;
  }

  const pending = overdue + today + upcoming;
  const total = done + pending;

  return { total, today, upcoming, overdue, done, pending };
};
