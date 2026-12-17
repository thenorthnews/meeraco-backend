import mongoose from 'mongoose';
import { Lead, Quotation, Branch, User, LeadActivity, FollowUp } from '../../models/index.js';
import {
  getIstDateBoundaries,
  resolveUserScopeAccess,
  buildFollowUpScopeFilter,
  buildFollowUpDateCondition,
  summarizeFollowUps
} from '../followUp/followUp.helper.js';

/**
 * Compute Period Date Range
 */
const getPeriodStartDate = (period) => {
  const now = new Date();
  switch (period) {
    case 'today':
      return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    case 'week':
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    case 'month':
      return new Date(now.getFullYear(), now.getMonth(), 1);
    case 'quarter':
      return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    case 'year':
      return new Date(now.getFullYear(), 0, 1);
    case 'all':
      return null;
    default:
      return new Date(now.getFullYear(), 0, 1);
  }
};

/**
 * Fetch Comprehensive Dashboard Data
 */
export const fetchDashboardData = async ({ period = 'year', branchId, user }) => {
  const fromDate = getPeriodStartDate(period);
  const leadQuery = {};

  if (fromDate) {
    leadQuery.createdAt = { $gte: fromDate };
  }

  // Branch filter resolution
  let branchObjectId = null;
  if (branchId && branchId !== 'All' && branchId !== 'all') {
    if (mongoose.Types.ObjectId.isValid(branchId)) {
      branchObjectId = new mongoose.Types.ObjectId(branchId);
    } else {
      const bMatch = await Branch.findOne({ $or: [{ name: branchId }, { code: branchId }] });
      if (bMatch) branchObjectId = bMatch._id;
    }
  }

  if (branchObjectId) {
    leadQuery.branchId = branchObjectId;
  }

  // Role Scoping
  if (user && user.role) {
    const roleCode = (user.role.code || user.role.name || '').toLowerCase();
    if (roleCode.includes('executive')) {
      leadQuery.assignedToId = user._id || user.id;
    } else if (roleCode.includes('manager') && !branchObjectId) {
      if (user.branchId) {
        leadQuery.$or = [{ branchId: user.branchId }, { assignedToId: user._id || user.id }];
      } else {
        leadQuery.assignedToId = user._id || user.id;
      }
    }
  }

  // Fetch leads and supporting records
  const currentUserRawId = user?._id || user?.id;
  const currentUserObjId = currentUserRawId && mongoose.Types.ObjectId.isValid(currentUserRawId)
    ? new mongoose.Types.ObjectId(currentUserRawId)
    : null;
  const dashQuoteFilter = {
    ...(branchObjectId ? { branchId: branchObjectId } : {}),
    ...(currentUserObjId
      ? { $or: [{ status: { $not: /^\s*draft\s*$/i } }, { status: /^\s*draft\s*$/i, createdById: currentUserObjId }] }
      : { status: { $not: /^\s*draft\s*$/i } })
  };

  const [rawLeads, rawBranches, rawUsers, rawQuotes, recentActivities] = await Promise.all([
    Lead.find(leadQuery)
      .populate('branchId', 'name code')
      .populate('assignedToId', 'name email mobile')
      .populate('assignedById', 'name email mobile')
      .populate('createdById', 'name email mobile')
      .sort({ createdAt: -1 })
      .lean(),
    Branch.find({ active: { $ne: false } }).select('name code active').lean(),
    User.find({ active: { $ne: false } }).select('name email mobile branchId roleId').lean(),
    Quotation.find(dashQuoteFilter).sort({ createdAt: -1 }).lean(),
    LeadActivity.find().sort({ createdAt: -1 }).limit(20).lean()
  ]);

  const defaultOwnerName = user?.name || 'Meera Rao';

  // Format leads for frontend consistency
  const leads = rawLeads.map(l => {
    const val = Number(l.estimatedValue || l.value) || 0;
    const aTo = l.assignedToId?.name || defaultOwnerName;
    const aBy = l.assignedById?.name || l.createdById?.name || defaultOwnerName;
    const brName = l.branchId?.name || '';
    const brId = l.branchId?._id?.toString() || (l.branchId ? l.branchId.toString() : '');

    return {
      _id: l._id.toString(),
      leadNumber: l.leadNumber,
      name: l.name || l.contactPerson || 'Unnamed',
      company: l.company || '',
      phone: l.phone || '',
      email: l.email || '',
      stage: l.stage || 'New',
      priority: l.priority || 'Warm',
      source: l.source || 'Website',
      status: l.status || 'Active',
      value: val,
      estimatedValue: val,
      kva: l.kva || null,
      quantity: l.quantity || 1,
      branchId: brId,
      branch: brName,
      assignedToId: l.assignedToId?._id?.toString() || (l.assignedToId ? l.assignedToId.toString() : null),
      assignedTo: aTo,
      assignedById: l.assignedById?._id?.toString() || (l.assignedById ? l.assignedById.toString() : null),
      assignedBy: aBy,
      notes: l.notes || [],
      stageHistory: l.stageHistory || [],
      createdAt: l.createdAt,
      updatedAt: l.updatedAt
    };
  });

  const leadIdSet = new Set(leads.map(l => l._id));
  const quotes = rawQuotes.filter(q => {
    const qLeadId = q.leadId?.toString();
    return qLeadId && leadIdSet.has(qLeadId);
  }).map(q => ({
    _id: q._id.toString(),
    quoteNumber: q.quoteNumber,
    leadId: q.leadId?.toString(),
    status: q.status || 'Draft',
    subtotal: q.subtotal || 0,
    grandTotal: q.grandTotal || 0,
    total: q.grandTotal || q.subtotal || 0,
    items: q.items || [],
    createdAt: q.createdAt,
    updatedAt: q.updatedAt
  }));

  // KPI Calculations
  const now = new Date();
  const openLeads = leads.filter(l => !['won', 'lost', 'closed'].includes((l.stage || '').toLowerCase()));
  const wonLeads = leads.filter(l => (l.stage || '').toLowerCase() === 'won');
  const lostLeads = leads.filter(l => (l.stage || '').toLowerCase() === 'lost');

  const totalLeads = leads.length;
  const openLeadsCount = openLeads.length;
  const wonCount = wonLeads.length;
  const lostCount = lostLeads.length;

  const pipelineValue = openLeads.reduce((s, l) => s + (l.value || 0), 0);
  const wonValue = wonLeads.reduce((s, l) => s + (l.value || 0), 0);
  const totalValue = leads.reduce((s, l) => s + (l.value || 0), 0);

  const decidedCount = wonCount + lostCount;
  const winRate = decidedCount > 0 ? Math.round((wonCount / decidedCount) * 100) : 0;

  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const newThisMonth = leads.filter(l => new Date(l.createdAt) >= startOfMonth).length;

  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const newLast7Days = leads.filter(l => new Date(l.createdAt) >= sevenDaysAgo).length;

  // Average Lead Age (in days for open leads)
  let avgLeadAge = 0;
  if (openLeads.length > 0) {
    const totalAgeMs = openLeads.reduce((s, l) => s + (now.getTime() - new Date(l.createdAt).getTime()), 0);
    avgLeadAge = Math.round(totalAgeMs / (openLeads.length * 24 * 60 * 60 * 1000));
  }

  // Pipeline by Stage
  const stageMap = new Map();
  leads.forEach(l => {
    const stg = l.stage || 'New';
    if (!stageMap.has(stg)) {
      stageMap.set(stg, { stage: stg, count: 0, value: 0 });
    }
    const item = stageMap.get(stg);
    item.count += 1;
    item.value += l.value;
  });
  const pipelineByStage = Array.from(stageMap.values()).map(s => ({
    ...s,
    percentage: totalLeads > 0 ? Math.round((s.count / totalLeads) * 100) : 0
  }));

  // Sourced Pipeline
  const sourceMap = new Map();
  leads.forEach(l => {
    const src = l.source || 'Website';
    if (!sourceMap.has(src)) {
      sourceMap.set(src, { source: src, count: 0, value: 0, wonCount: 0, wonValue: 0 });
    }
    const item = sourceMap.get(src);
    item.count += 1;
    item.value += l.value;
    if ((l.stage || '').toLowerCase() === 'won') {
      item.wonCount += 1;
      item.wonValue += l.value;
    }
  });
  const sourcedPipeline = Array.from(sourceMap.values()).map(s => ({
    ...s,
    winRate: s.count > 0 ? Math.round((s.wonCount / s.count) * 100) : 0
  }));

  // Performers by Salesperson
  const userMap = new Map();
  leads.forEach(l => {
    const uname = l.assignedTo || 'Unassigned';
    if (!userMap.has(uname)) {
      userMap.set(uname, {
        id: l.assignedToId || uname,
        name: uname,
        totalLeads: 0,
        openLeads: 0,
        wonLeads: 0,
        lostLeads: 0,
        wonValue: 0,
        pipelineValue: 0
      });
    }
    const u = userMap.get(uname);
    u.totalLeads += 1;
    const stgLower = (l.stage || '').toLowerCase();
    if (stgLower === 'won') {
      u.wonLeads += 1;
      u.wonValue += l.value;
    } else if (stgLower === 'lost') {
      u.lostLeads += 1;
    } else {
      u.openLeads += 1;
      u.pipelineValue += l.value;
    }
  });
  const performersBySalesperson = Array.from(userMap.values()).map(u => {
    const decided = u.wonLeads + u.lostLeads;
    return {
      ...u,
      winRate: decided > 0 ? Math.round((u.wonLeads / decided) * 100) : 0
    };
  }).sort((a, b) => b.wonValue - a.wonValue || b.totalLeads - a.totalLeads);

  // Performers by Branch
  const branchPerfMap = new Map();
  leads.forEach(l => {
    const bname = l.branch || 'Unassigned';
    if (!branchPerfMap.has(bname)) {
      branchPerfMap.set(bname, {
        id: l.branchId || bname,
        name: bname,
        totalLeads: 0,
        openLeads: 0,
        wonLeads: 0,
        lostLeads: 0,
        wonValue: 0,
        pipelineValue: 0
      });
    }
    const b = branchPerfMap.get(bname);
    b.totalLeads += 1;
    const stgLower = (l.stage || '').toLowerCase();
    if (stgLower === 'won') {
      b.wonLeads += 1;
      b.wonValue += l.value;
    } else if (stgLower === 'lost') {
      b.lostLeads += 1;
    } else {
      b.openLeads += 1;
      b.pipelineValue += l.value;
    }
  });
  const performersByBranch = Array.from(branchPerfMap.values()).map(b => {
    const decided = b.wonLeads + b.lostLeads;
    return {
      ...b,
      winRate: decided > 0 ? Math.round((b.wonLeads / decided) * 100) : 0
    };
  }).sort((a, b) => b.wonValue - a.wonValue || b.totalLeads - a.totalLeads);

  // Monthly Lead Trend (Last 12 months)
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlyTrend = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth();
    const key = `${y}-${String(m + 1).padStart(2, '0')}`;
    const label = `${monthNames[m]} ${String(y).slice(-2)}`;

    const monthLeads = leads.filter(l => {
      const ld = new Date(l.createdAt);
      return ld.getFullYear() === y && ld.getMonth() === m;
    });

    const mTotal = monthLeads.length;
    const mWon = monthLeads.filter(l => (l.stage || '').toLowerCase() === 'won');
    const mLost = monthLeads.filter(l => (l.stage || '').toLowerCase() === 'lost');
    const mOpen = monthLeads.filter(l => !['won', 'lost', 'closed'].includes((l.stage || '').toLowerCase()));

    monthlyTrend.push({
      key,
      label,
      total: mTotal,
      won: mWon.length,
      lost: mLost.length,
      open: mOpen.length,
      wonValue: mWon.reduce((s, l) => s + l.value, 0),
      openValue: mOpen.reduce((s, l) => s + l.value, 0)
    });
  }

  // Quotation Statistics
  const quotationStats = {
    totalQuotes: quotes.length,
    draftQuotes: quotes.filter(q => q.status === 'Draft').length,
    sentQuotes: quotes.filter(q => q.status === 'Sent').length,
    acceptedQuotes: quotes.filter(q => q.status === 'Accepted').length,
    rejectedQuotes: quotes.filter(q => q.status === 'Rejected').length,
    totalQuoteValue: quotes.reduce((s, q) => s + (q.grandTotal || q.subtotal || 0), 0)
  };

  return {
    period,
    branchId: branchId || null,
    kpis: {
      totalLeads,
      openLeadsCount,
      pipelineValue,
      wonCount,
      lostCount,
      wonValue,
      totalValue,
      winRate,
      newThisMonth,
      newLast7Days,
      avgLeadAge
    },
    pipelineByStage,
    sourcedPipeline,
    performersBySalesperson,
    performersByBranch,
    monthlyTrend,
    quotationStats,
    branches: rawBranches.map(b => ({
      _id: b._id.toString(),
      name: b.name,
      code: b.code
    })),
    recentActivities: recentActivities.map(a => ({
      _id: a._id.toString(),
      leadId: a.leadId?.toString(),
      type: a.type,
      title: a.title,
      description: a.description,
      performedBy: a.performedBy,
      createdAt: a.createdAt
    })),
    leads,
    quotes
  };
};

/**
 * Compute date boundaries for summary range
 */
export const getSummaryDateBoundaries = (range) => {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  switch (range) {
    case 'today':
      return { start: startOfToday, end: endOfToday };
    case 'yesterday': {
      const startOfYesterday = new Date(startOfToday.getTime() - 24 * 60 * 60 * 1000);
      const endOfYesterday = new Date(startOfToday.getTime() - 1);
      return { start: startOfYesterday, end: endOfYesterday };
    }
    case 'thisWeek':
    case 'week': {
      const day = startOfToday.getDay();
      const diff = startOfToday.getDate() - day + (day === 0 ? -6 : 1);
      const startOfWeek = new Date(now.getFullYear(), now.getMonth(), diff, 0, 0, 0, 0);
      const endOfWeek = new Date(startOfWeek.getFullYear(), startOfWeek.getMonth(), startOfWeek.getDate() + 6, 23, 59, 59, 999);
      return { start: startOfWeek, end: endOfWeek };
    }
    case 'thisMonth':
    case 'month': {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      return { start: startOfMonth, end: endOfMonth };
    }
    case 'all':
    default:
      return null;
  }
};

/**
 * Fetch Dashboard Summary matching GET /dashboard/summary spec
 */
export const fetchDashboardSummary = async ({ range = 'all', startDate, endDate, scope = 'me', branchId, user }) => {
  const roleCode = (user?.role?.code || user?.role?.name || user?.role || user?.roleName || '').toString().toLowerCase();
  const isAdmin = roleCode.includes('admin') || roleCode.includes('owner');
  const isManager = roleCode.includes('manager') || roleCode.includes('head');
  const isExecutive = roleCode.includes('executive');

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

  // Enforce scope: scope=team is allowed for Admin or any role with view_all_leads permission.
  const effectiveScope = scope === 'team' && canViewOtherLeads ? 'team' : 'me';

  let branchObjectId = null;
  if (branchId && branchId !== 'All' && branchId !== 'all') {
    if (mongoose.Types.ObjectId.isValid(branchId)) {
      branchObjectId = new mongoose.Types.ObjectId(branchId);
    } else {
      const bMatch = await Branch.findOne({ $or: [{ name: branchId }, { code: branchId }] });
      if (bMatch) branchObjectId = bMatch._id;
    }
  }

  const baseLeadQuery = {};
  const currentUserId = user?._id || user?.id;
  let allowedBranchIdSet = null;
  if (!isAdmin) {
    const managedBranches = await Branch.find({
      $or: [
        { managerId: user?._id },
        { headId: user?._id },
        { managers: user?._id }
      ]
    }).select('_id').lean();
    const rawIds = [
      ...managedBranches.map(b => String(b._id)),
      ...(Array.isArray(user?.branches) ? user.branches.map(b => String(b?._id || b?.id || b)) : []),
      ...(Array.isArray(user?.branchIds) ? user.branchIds.map(b => String(b?._id || b?.id || b)) : []),
      ...(user?.branchId ? [String(user.branchId?._id || user.branchId)] : [])
    ].filter(id => mongoose.Types.ObjectId.isValid(id));
    allowedBranchIdSet = new Set(rawIds);
  }

  if (isExecutive && currentUserId) {
    baseLeadQuery.assignedToId = currentUserId;
    if (allowedBranchIdSet && allowedBranchIdSet.size > 0) {
      baseLeadQuery.branchId = { $in: [...allowedBranchIdSet].map(id => new mongoose.Types.ObjectId(id)) };
    }
  } else if (effectiveScope === 'me' && currentUserId) {
    baseLeadQuery.assignedToId = currentUserId;
    if (branchObjectId) {
      baseLeadQuery.branchId = branchObjectId;
    } else if (!isAdmin && allowedBranchIdSet && allowedBranchIdSet.size > 0) {
      baseLeadQuery.branchId = { $in: [...allowedBranchIdSet].map(id => new mongoose.Types.ObjectId(id)) };
    }
  } else {
    // team scope
    if (branchObjectId) {
      baseLeadQuery.branchId = branchObjectId;
    } else if (!isAdmin && allowedBranchIdSet && allowedBranchIdSet.size > 0) {
      baseLeadQuery.branchId = { $in: [...allowedBranchIdSet].map(id => new mongoose.Types.ObjectId(id)) };
    }
  }

  const activeIstRange = getIstDateBoundaries(range, { startDate, endDate });
  if (activeIstRange) {
    baseLeadQuery.createdAt = { $gte: activeIstRange.start, $lte: activeIstRange.end };
  }

  // Fetch all leads for this scope and active branches in parallel with lean projection
  const [allScopedLeads, allBranches] = await Promise.all([
    Lead.find(baseLeadQuery)
      .select('stage estimatedValue value source name branchId assignedToId createdAt')
      .populate('assignedToId', 'name email mobile')
      .populate('branchId', 'name code')
      .sort({ createdAt: -1 })
      .lean(),
    Branch.find({ active: { $ne: false } }).select('name code').lean()
  ]);

  const scopedLeadIdSet = new Set(allScopedLeads.map(l => l._id.toString()));

  // Leads within selected date range
  const dateRange = getSummaryDateBoundaries(range);
  const leadsInRange = dateRange
    ? allScopedLeads.filter(l => {
        const ct = new Date(l.createdAt);
        return ct >= dateRange.start && ct <= dateRange.end;
      })
    : allScopedLeads;

  // Helpers to classify stages
  const isWonStage = (s) => (s || '').toLowerCase().includes('won');
  const isLostStage = (s) => (s || '').toLowerCase().includes('lost');
  const isNotQualifiedStage = (s) => {
    const st = (s || '').toLowerCase();
    return st.includes('not qualif') || st.includes('non qualif') || st.includes('disqualif');
  };
  const isOpenStage = (s) => !isWonStage(s) && !isLostStage(s) && !isNotQualifiedStage(s) && (s || '').toLowerCase() !== 'closed';

  // Open leads and pipeline count: active pipeline leads
  const openLeadsList = allScopedLeads.filter(l => isOpenStage(l.stage));
  const openLeads = openLeadsList.length;
  const pipelineCount = openLeads;

  // New leads created within the selected range (if 'all', count of all scoped leads)
  const newLeads = leadsInRange.length;

  // Won / Lost / Not qualified within the range (or all if range is 'all')
  const wonLeads = leadsInRange.filter(l => isWonStage(l.stage));
  const lostLeads = leadsInRange.filter(l => isLostStage(l.stage));
  const notQualifiedLeads = leadsInRange.filter(l => isNotQualifiedStage(l.stage));

  const won = wonLeads.length;
  const lost = lostLeads.length;
  const notQualified = notQualifiedLeads.length;
  const wonValue = wonLeads.reduce((sum, l) => sum + (Number(l.estimatedValue || l.value) || 0), 0);

  const decided = won + lost + notQualified;
  const winRate = decided > 0 ? Math.round((won / decided) * 100) : (won + lost > 0 ? Math.round((won / (won + lost)) * 100) : 0);

  // Uncontacted leads: stage is 'New'
  const uncontactedLeadsList = allScopedLeads.filter(l => (l.stage || 'New').toLowerCase() === 'new');
  const uncontacted = uncontactedLeadsList.length;

  // Quotes queries (exclude superseded & regenerated revisions and match team/branch scope)
  const scopedLeadObjectIds = Array.from(scopedLeadIdSet)
    .filter(id => mongoose.Types.ObjectId.isValid(id))
    .map(id => new mongoose.Types.ObjectId(id));
  const currentUserObjId = currentUserId && mongoose.Types.ObjectId.isValid(currentUserId)
    ? new mongoose.Types.ObjectId(currentUserId)
    : null;
  let quoteAndClauses = [];
  if (isExecutive) {
    // Executive sees all quotations linked to their assigned non-deleted leads (regardless of creator/branch)
    const execLeadDocs = currentUserObjId
      ? await Lead.find({ isDeleted: { $ne: true }, assignedToId: currentUserObjId }).select('_id').lean()
      : [];
    const execAssignedLeadIds = execLeadDocs.map(l => l._id);
    quoteAndClauses = [
      { leadId: { $in: execAssignedLeadIds } },
      currentUserObjId
        ? { $or: [{ status: { $not: /^\s*draft\s*$/i } }, { status: /^\s*draft\s*$/i, createdById: currentUserObjId }] }
        : { status: { $not: /^\s*draft\s*$/i } }
    ];
    if (branchObjectId) {
      quoteAndClauses.push({ branchId: branchObjectId });
    }
  } else {
    quoteAndClauses = [
      { isSuperseded: { $ne: true } },
      { $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }] },
      currentUserObjId
        ? { $or: [{ status: { $not: /^\s*draft\s*$/i } }, { status: /^\s*draft\s*$/i, createdById: currentUserObjId }] }
        : { status: { $not: /^\s*draft\s*$/i } }
    ];
    if (effectiveScope === 'me' && currentUserId) {
      quoteAndClauses.push({ createdById: currentUserId });
      if (branchObjectId) {
        quoteAndClauses.push({ branchId: branchObjectId });
      }
    } else if (branchObjectId) {
      quoteAndClauses.push({ branchId: branchObjectId });
    } else if (!isAdmin && currentUserId) {
      quoteAndClauses.push({
        $or: [
          { createdById: currentUserId },
          ...(scopedLeadObjectIds.length > 0 ? [{ leadId: { $in: scopedLeadObjectIds } }] : [])
        ]
      });
    }
    if (!isAdmin && allowedBranchIdSet && allowedBranchIdSet.size > 0 && !branchObjectId) {
      quoteAndClauses.push({ branchId: { $in: [...allowedBranchIdSet].map(id => new mongoose.Types.ObjectId(id)) } });
    }
  }
  quoteAndClauses.push({ isDeleted: { $ne: true } });
  quoteAndClauses.push({ isSuperseded: { $ne: true } });
  quoteAndClauses.push({ $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }] });
  if (activeIstRange) {
    quoteAndClauses.push({ createdAt: { $gte: activeIstRange.start, $lte: activeIstRange.end } });
  }
  const quoteQuery = { $and: quoteAndClauses };

  const now = new Date();
  const istRange = getIstDateBoundaries(range, { startDate, endDate });

  const followUpScopeConditions = await buildFollowUpScopeFilter({ user, scope, branchId });
  const dateCond = buildFollowUpDateCondition(istRange);
  if (dateCond) {
    followUpScopeConditions.push(dateCond);
  }
  const followUpQuery = followUpScopeConditions.length > 0 ? { $and: followUpScopeConditions } : {};

  // Fetch quotes and follow-ups in parallel with lean projection
  const [rawQuotes, rawFollowUps] = await Promise.all([
    Quotation.find(quoteQuery)
      .select('quoteNumber leadId status approvalStatus grandTotal subtotal createdById createdAt')
      .populate('leadId', 'name company')
      .populate('createdById', 'name email')
      .sort({ createdAt: -1 })
      .lean(),
    FollowUp.find(followUpQuery)
      .select('leadId status doneAt followUpAt type title')
      .populate('leadId', 'name company phone')
      .populate('createdById', 'name')
      .sort({ followUpAt: 1 })
      .lean()
  ]);

  const nonRejectedQuotes = rawQuotes.filter(q => String(q.status || '').toLowerCase() !== 'rejected');
  const activeLeadIds = new Set(nonRejectedQuotes.map(q => String(q.leadId?._id || q.leadId || '')));
  const standaloneRejectedLeads = new Set(
    rawQuotes
      .filter(q => String(q.status || '').toLowerCase() === 'rejected' && !activeLeadIds.has(String(q.leadId?._id || q.leadId || '')))
      .map(q => String(q.leadId?._id || q.leadId || ''))
  );

  const quotesTotal = rawQuotes.length;
  const quotesSent = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'sent').length;
  const quotesAccepted = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'accepted').length;
  const quotesReadyToSend = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'approved').length;
  const quotesPendingApproval = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'pending approval' || (q.approvalStatus || '').toLowerCase() === 'pending').length;
  const quotedValue = rawQuotes
    .filter(q => ['sent', 'accepted', 'approved'].includes((q.status || '').toLowerCase()))
    .reduce((sum, q) => sum + (Number(q.grandTotal || q.subtotal) || 0), 0);

  const followUpsSummary = summarizeFollowUps(rawFollowUps, now);

  // Funnel
  const funnelStages = ['New', 'Contacted', 'Qualified', 'Negotiation', 'Won'];
  const funnel = funnelStages.map(stg => {
    const stageLeads = allScopedLeads.filter(l => (l.stage || '').toLowerCase() === stg.toLowerCase());
    const count = stageLeads.length;
    const value = stageLeads.reduce((s, l) => s + (Number(l.estimatedValue || l.value) || 0), 0);
    return { stage: stg, count, value };
  });

  // By Source
  const sourceMap = new Map();
  allScopedLeads.forEach(l => {
    const src = l.source || 'Website';
    if (!sourceMap.has(src)) {
      sourceMap.set(src, { label: src, count: 0, won: 0 });
    }
    const item = sourceMap.get(src);
    item.count += 1;
    if (isWonStage(l.stage)) {
      item.won += 1;
    }
  });
  const bySource = Array.from(sourceMap.values()).sort((a, b) => b.count - a.count);

  // By Salesperson
  const spMap = new Map();
  allScopedLeads.forEach(l => {
    const u = l.assignedToId;
    const uid = u?._id?.toString() || (l.assignedToId ? l.assignedToId.toString() : 'unassigned');
    const uname = u?.name || 'Unassigned';
    if (!spMap.has(uid)) {
      spMap.set(uid, { id: uid, label: uname, count: 0, won: 0, revenue: 0 });
    }
    const item = spMap.get(uid);
    item.count += 1;
    if (isWonStage(l.stage)) {
      item.won += 1;
      item.revenue += (Number(l.estimatedValue || l.value) || 0);
    }
  });
  const bySalesperson = Array.from(spMap.values()).sort((a, b) => b.count - a.count);

  // By Branch (Regional Volume & Conversion) - uses allBranches already fetched in parallel
  const brMap = new Map();
  (allBranches || []).forEach(b => {
    brMap.set(b._id.toString(), {
      id: b._id.toString(),
      name: b.name,
      count: 0,
      won: 0,
      revenue: 0
    });
  });

  allScopedLeads.forEach(l => {
    const b = l.branchId;
    const bid = b?._id?.toString() || (l.branchId ? l.branchId.toString() : 'unassigned');
    const bname = b?.name || 'Unassigned';
    if (!brMap.has(bid)) {
      brMap.set(bid, { id: bid, name: bname, count: 0, won: 0, revenue: 0 });
    }
    const item = brMap.get(bid);
    item.count += 1;
    if (isWonStage(l.stage)) {
      item.won += 1;
      item.revenue += (Number(l.estimatedValue || l.value) || 0);
    }
  });
  const byBranch = Array.from(brMap.values())
    .filter(b => {
      if (isAdmin) return true;
      if (branchObjectId) return String(b.id) === String(branchObjectId);
      if (allowedBranchIdSet && allowedBranchIdSet.size > 0) return allowedBranchIdSet.has(String(b.id));
      return true;
    })
    .map(b => ({
      id: b.id,
      name: b.name,
      label: b.name,
      count: b.count,
      won: b.won,
      revenue: b.revenue
    }))
    .sort((a, b) => b.count - a.count);

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Monthly (Past 12 months)
  const monthly = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth();
    const monthKey = `${y}-${String(m + 1).padStart(2, '0')}`;

    const mLeads = allScopedLeads.filter(l => {
      const ld = new Date(l.createdAt);
      return ld.getFullYear() === y && ld.getMonth() === m;
    });

    const wonLeads = mLeads.filter(l => isWonStage(l.stage));
    const lostCount = mLeads.filter(l => String(l.stage || '').toLowerCase() === 'lost').length;
    const openCount = Math.max(0, mLeads.length - wonLeads.length - lostCount);
    const wonValue = wonLeads.reduce((s, l) => s + (Number(l.estimatedValue || l.value) || 0), 0);

    monthly.push({
      month: monthKey,
      label: months[m],
      leads: mLeads.length,
      total: mLeads.length,
      won: wonLeads.length,
      lost: lostCount,
      open: openCount,
      wonValue
    });
  }

  // Attention: overdueFollowUps, uncontactedLeads, pendingApprovals
  const formatDateSub = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    return `${dt.getDate()} ${months[dt.getMonth()]}`;
  };

  const overdueFollowUps = rawFollowUps
    .filter(f => !['completed', 'done'].includes(String(f.status || '').toLowerCase()) && !f.doneAt && new Date(f.followUpAt) < now)
    .slice(0, 10)
    .map(f => {
      const leadName = f.leadId?.name || f.title || 'Untitled';
      const fType = f.type || 'Call';
      return {
        leadId: f.leadId?._id?.toString() || (f.leadId ? f.leadId.toString() : null),
        title: leadName,
        subtitle: `${fType} · due ${formatDateSub(f.followUpAt)}`
      };
    });

  const uncontactedLeads = uncontactedLeadsList
    .slice(0, 10)
    .map(l => {
      const diffMs = Math.max(0, now.getTime() - new Date(l.createdAt).getTime());
      const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
      return {
        leadId: l._id.toString(),
        title: l.name || 'Unnamed',
        subtitle: `New · ${days} ${days === 1 ? 'day' : 'days'}`
      };
    });

  const pendingApprovals = rawQuotes
    .filter(q => (q.status || '').toLowerCase() === 'pending approval' || (q.approvalStatus || '').toLowerCase() === 'pending')
    .slice(0, 10)
    .map(q => ({
      quoteId: q._id.toString(),
      title: q.quoteNumber || 'Quotation',
      subtitle: `by ${q.createdById?.name || 'Meera Rao'}`
    }));

  // Latest 5 quotes with essential keys + lead name/company
  const leadLookup = new Map(allScopedLeads.map(l => [l._id.toString(), l]));
  const mappedQuotes = rawQuotes.map(q => {
    const qLeadId = q.leadId?._id?.toString() || q.leadId?.toString() || null;
    const matchedLead = (q.leadId && typeof q.leadId === 'object' && q.leadId.name)
      ? q.leadId
      : (qLeadId ? leadLookup.get(qLeadId) : null);
    return {
      _id: q._id.toString(),
      quoteNumber: q.quoteNumber,
      leadId: qLeadId,
      leadName: matchedLead?.name || '',
      company: matchedLead?.company || matchedLead?.name || '',
      status: q.status || 'Draft',
      grandTotal: Number(q.grandTotal || q.subtotal) || 0,
      createdAt: q.createdAt
    };
  });

  return {
    openLeads,
    pipelineCount,
    newLeads: uncontacted,
    won,
    wonValue,
    lost,
    notQualified,
    winRate,
    quotesTotal,
    quotesSent,
    quotesAccepted,
    quotedValue,
    quotesReadyToSend,
    quotesPendingApproval,
    uncontacted,
    followUps: followUpsSummary,
    funnel,
    bySource,
    bySalesperson,
    byBranch,
    monthly,
    pendingApprovals: quotesPendingApproval,
    pendingApprovalQuotes: mappedQuotes.filter(q => String(q.status || '').toLowerCase() === 'pending approval'),
    sentQuotes: mappedQuotes.filter(q => String(q.status || '').toLowerCase() === 'sent'),
    quotes: []
  };
};

