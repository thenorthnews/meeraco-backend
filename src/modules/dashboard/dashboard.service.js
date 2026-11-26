import mongoose from 'mongoose';
import { Lead, Quotation, Branch, User, SuperAdmin, LeadActivity, FollowUp } from '../../models/index.js';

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
  const [rawLeads, rawBranches, rawUsers, superAdmins, rawQuotes, recentActivities] = await Promise.all([
    Lead.find(leadQuery)
      .populate('branchId', 'name code')
      .populate('assignedToId', 'name email mobile')
      .populate('assignedById', 'name email mobile')
      .populate('createdById', 'name email mobile')
      .sort({ createdAt: -1 })
      .lean(),
    Branch.find({ active: { $ne: false } }).select('name code active').lean(),
    User.find({ active: { $ne: false } }).select('name email mobile branchId roleId').lean(),
    SuperAdmin.find().select('name email mobile').lean(),
    Quotation.find(branchObjectId ? { branchId: branchObjectId } : {}).sort({ createdAt: -1 }).lean(),
    LeadActivity.find().sort({ createdAt: -1 }).limit(20).lean()
  ]);

  const defaultOwnerName = superAdmins[0]?.name?.replace(/sxsxsxdcdc/gi, '')?.replace(/\(Owner\)/gi, '')?.trim() || user?.name || 'Meera Rao';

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
      return { start: startOfWeek, end: endOfToday };
    }
    case 'thisMonth':
    case 'month': {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      return { start: startOfMonth, end: endOfToday };
    }
    case 'all':
    default:
      return null;
  }
};

/**
 * Fetch Dashboard Summary matching GET /dashboard/summary spec
 */
export const fetchDashboardSummary = async ({ range = 'all', scope = 'me', branchId, user }) => {
  const roleCode = (user?.role?.code || user?.role?.name || user?.role || user?.roleName || '').toString().toLowerCase();
  const isAdmin = roleCode.includes('admin') || roleCode.includes('owner');
  const isManager = roleCode.includes('manager') || roleCode.includes('head');

  // Enforce scope: scope=team is everyone's, for admins and managers only.
  // If a sales executive requests team, fallback to me.
  const effectiveScope = scope === 'team' && (isAdmin || isManager) ? 'team' : 'me';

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

  if (effectiveScope === 'me' && currentUserId) {
    baseLeadQuery.$or = [
      { assignedToId: currentUserId },
      { createdById: currentUserId }
    ];
  } else {
    // team scope
    if (branchObjectId) {
      baseLeadQuery.branchId = branchObjectId;
    } else if (isManager && !isAdmin && user?.branchId) {
      baseLeadQuery.branchId = user.branchId;
    }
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

  // Quotes queries
  const quoteQuery = {};
  if (effectiveScope === 'me' && currentUserId) {
    quoteQuery.$or = [
      { createdById: currentUserId },
      { leadId: { $in: Array.from(scopedLeadIdSet).map(id => new mongoose.Types.ObjectId(id)) } }
    ];
  } else if (branchObjectId) {
    quoteQuery.branchId = branchObjectId;
  }

  // Follow-ups query setup
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  const followUpQuery = {};
  if (effectiveScope === 'me' && currentUserId) {
    followUpQuery.$or = [
      { createdById: currentUserId },
      { leadId: { $in: Array.from(scopedLeadIdSet).map(id => new mongoose.Types.ObjectId(id)) } }
    ];
  } else if (branchObjectId || (isManager && !isAdmin && user?.branchId)) {
    followUpQuery.leadId = { $in: Array.from(scopedLeadIdSet).map(id => new mongoose.Types.ObjectId(id)) };
  }

  // Fetch quotes and follow-ups in parallel with lean projection
  const [rawQuotes, rawFollowUps] = await Promise.all([
    Quotation.find(quoteQuery)
      .select('quoteNumber leadId status approvalStatus grandTotal subtotal createdById createdAt')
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

  const quotesSent = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'sent').length;
  const quotesAccepted = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'accepted').length;
  const quotesReadyToSend = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'approved' || (q.approvalStatus || '').toLowerCase() === 'approved').length;
  const quotesPendingApproval = rawQuotes.filter(q => (q.status || '').toLowerCase() === 'pending approval' || (q.approvalStatus || '').toLowerCase() === 'pending').length;
  const quotedValue = rawQuotes
    .filter(q => ['sent', 'accepted', 'approved'].includes((q.status || '').toLowerCase()))
    .reduce((sum, q) => sum + (Number(q.grandTotal || q.subtotal) || 0), 0);

  let followUpsToday = 0;
  let followUpsOverdue = 0;
  let followUpsDone = 0;

  rawFollowUps.forEach(f => {
    const isDone = f.status === 'Completed' || f.doneAt != null;
    if (isDone) {
      followUpsDone += 1;
    } else {
      const fDate = new Date(f.followUpAt);
      if (fDate < startOfToday) {
        followUpsOverdue += 1;
      } else if (fDate <= endOfToday) {
        followUpsToday += 1;
      }
    }
  });

  // Funnel
  const funnelStages = ['New', 'Contacted', 'Qualified', 'Negotiation', 'Won'];
  const funnel = funnelStages.map(stg => {
    const count = allScopedLeads.filter(l => (l.stage || '').toLowerCase() === stg.toLowerCase()).length;
    return { stage: stg, count };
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
      won: 0
    });
  });

  allScopedLeads.forEach(l => {
    const b = l.branchId;
    const bid = b?._id?.toString() || (l.branchId ? l.branchId.toString() : 'unassigned');
    const bname = b?.name || 'Unassigned';
    if (!brMap.has(bid)) {
      brMap.set(bid, { id: bid, name: bname, count: 0, won: 0 });
    }
    const item = brMap.get(bid);
    item.count += 1;
    if (isWonStage(l.stage)) {
      item.won += 1;
    }
  });
  const byBranch = Array.from(brMap.values())
    .map(b => ({
      id: b.id,
      name: b.name,
      label: b.name,
      count: b.count,
      won: b.won
    }))
    .sort((a, b) => b.count - a.count);

  // Monthly (Past 6 months)
  const monthly = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth();
    const monthKey = `${y}-${String(m + 1).padStart(2, '0')}`;

    const mLeads = allScopedLeads.filter(l => {
      const ld = new Date(l.createdAt);
      return ld.getFullYear() === y && ld.getMonth() === m;
    });

    monthly.push({
      month: monthKey,
      leads: mLeads.length,
      won: mLeads.filter(l => isWonStage(l.stage)).length
    });
  }

  // Attention: overdueFollowUps, uncontactedLeads, pendingApprovals
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const formatDateSub = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    return `${dt.getDate()} ${months[dt.getMonth()]}`;
  };

  const overdueFollowUps = rawFollowUps
    .filter(f => f.status !== 'Completed' && !f.doneAt && new Date(f.followUpAt) < startOfToday)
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

  // Latest 5 quotes with only essential keys
  const quotes = rawQuotes.slice(0, 5).map(q => ({
    _id: q._id.toString(),
    quoteNumber: q.quoteNumber,
    leadId: q.leadId?.toString() || null,
    status: q.status || 'Draft',
    grandTotal: Number(q.grandTotal || q.subtotal) || 0,
    createdAt: q.createdAt
  }));

  return {
    openLeads,
    pipelineCount,
    newLeads,
    won,
    wonValue,
    lost,
    notQualified,
    winRate,
    quotesSent,
    quotesAccepted,
    quotedValue,
    quotesReadyToSend,
    quotesPendingApproval,
    uncontacted,
    followUps: {
      today: followUpsToday,
      overdue: followUpsOverdue,
      done: followUpsDone
    },
    funnel,
    bySource,
    bySalesperson,
    byBranch,
    monthly,
    attention: {
      overdueFollowUps,
      uncontactedLeads,
      pendingApprovals
    },
    quotes
  };
};

