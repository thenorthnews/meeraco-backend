import mongoose from 'mongoose';
import { Quotation, Lead, LeadActivity, Customer, User, Branch, Product } from '../../models/index.js';
import { getIO, emitCustomerCreated, emitCustomerUpdated } from '../../socket/socket.js';
import { recordActivity } from '../lead/lead.service.js';
import { notifyEvent, NOTIFICATION_TYPE } from '../notification/notification.service.js';
import { sendQuotationEmail } from '../../helpers/email.helper.js';
import { calculateQuotationPricing, normalizeQuotationRecord } from './quotationPricing.helper.js';
import { resolveManagerBranches } from '../../helpers/scopeQueryBuilder.js';
import { getIstDateBoundaries } from '../followUp/followUp.helper.js';

const isDraftStatus = (status) => /^\s*draft\s*$/i.test(String(status || '').trim());

const resolveUserObjId = (user) => {
  const raw = user?._id || user?.id || user?.userId || (typeof user === 'string' ? user : null);
  if (!raw) return null;
  return mongoose.Types.ObjectId.isValid(raw) ? new mongoose.Types.ObjectId(raw) : raw;
};

const toCleanObjectId = (val) => {
  if (!val) return null;
  const str = String(val?._id || val?.id || val).trim();
  return /^[0-9a-fA-F]{24}$/.test(str) ? new mongoose.Types.ObjectId(str) : null;
};

const isQuoteCreator = (quote, user) => {
  const uidStr = String(user?._id || user?.id || user?.userId || '');
  const rawCreator = quote?.createdById?._id || quote?.createdById?.id || quote?.createdById || quote?.createdBy?._id || quote?.createdBy?.id || (mongoose.Types.ObjectId.isValid(quote?.createdBy) ? quote.createdBy : '');
  const creatorStr = String(rawCreator || '');
  return Boolean(uidStr && creatorStr && uidStr === creatorStr);
};

export const generateQuoteNumber = async () => {
  const count = await Quotation.countDocuments();
  return `Q-${count + 1}`;
};

export const fetchQuotations = async ({ status, branchId, leadId, customerId, scope, search, range, startDate, endDate, page = 1, limit = 50, user = null }) => {
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Number(limit) || 50);
  const skip = (pageNum - 1) * limitNum;

  const andClauses = [
    { isDeleted: { $ne: true } },
    { isSuperseded: { $ne: true } },
    { $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }] }
  ];
  const cleanBranchObjId = toCleanObjectId(branchId);
  const cleanLeadObjId = toCleanObjectId(leadId);
  const cleanCustomerObjId = toCleanObjectId(customerId);
  if (branchId) andClauses.push({ branchId: cleanBranchObjId || branchId });
  if (leadId) andClauses.push({ leadId: cleanLeadObjId || leadId });
  if (customerId) andClauses.push({ customerId: cleanCustomerObjId || customerId });
  if (range) {
    const istRange = getIstDateBoundaries(range, { startDate, endDate });
    if (istRange?.start && istRange?.end) {
      andClauses.push({ createdAt: { $gte: istRange.start, $lte: istRange.end } });
    }
  }

  const userObjId = resolveUserObjId(user);
  let isMyOrExec = false;
  let isExecUser = false;
  // Strict Draft isolation: Draft quotations are private and visible ONLY to their creator
  andClauses.push(
    userObjId
      ? {
          $or: [
            { status: { $not: /^\s*draft\s*$/i } },
            { status: /^\s*draft\s*$/i, createdById: userObjId }
          ]
        }
      : { status: { $not: /^\s*draft\s*$/i } }
  );

  // Scope filtering (My vs Team) matching Leads permission rules (skip list-wide scope restriction when querying a specific leadId)
  if (user && !cleanLeadObjId) {

    const roleStr = String(
      (typeof user.role === 'string' ? user.role : user.role?.name || user.role?.code) ||
      user.roleName ||
      user.roleId?.name ||
      ''
    ).toLowerCase();
    const isTopAdmin = roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner');
    const isExecutive = roleStr.includes('executive');
    const permsList = Array.isArray(user.permissions)
      ? user.permissions
      : (Array.isArray(user.roleId?.permissionsList) ? user.roleId.permissionsList : []);
    const simplified = user.roleId?.simplifiedPermissions || user.simplifiedPermissions || {};
    const canViewOther = isTopAdmin || permsList.includes('view_all_leads') || Boolean(simplified.view_all_leads);
    const effectiveScope = isExecutive ? 'my' : (canViewOther ? (scope || 'team') : 'my');
    isMyOrExec = isExecutive || effectiveScope === 'my';
    isExecUser = isExecutive;

    if (isExecutive) {
      // Executive sees all quotations linked to leads assigned to them (regardless of who created the quote)
      const assignedLeadDocs = userObjId
        ? await Lead.find({ isDeleted: { $ne: true }, assignedToId: userObjId }).select('_id').lean()
        : [];
      const assignedLeadIds = assignedLeadDocs.map(l => l._id);
      andClauses.push({ leadId: { $in: assignedLeadIds } });
    } else if (effectiveScope === 'my') {
      andClauses.push({ createdById: userObjId });
      if (!isTopAdmin) {
        const managedBranches = await Branch.find({
          $or: [{ managerId: userObjId }, { headId: userObjId }, { managers: userObjId }]
        }).select('_id').lean();
        const managerBranchIds = [
          ...resolveManagerBranches(user),
          ...managedBranches.map(b => b._id)
        ];
        if (managerBranchIds.length > 0 && !branchId) {
          andClauses.push({ branchId: { $in: managerBranchIds } });
        }
      }
    } else if (!isTopAdmin) {
      const managedBranches = await Branch.find({
        $or: [{ managerId: userObjId }, { headId: userObjId }, { managers: userObjId }]
      }).select('_id').lean();
      const managerBranchIds = [
        ...resolveManagerBranches(user),
        ...managedBranches.map(b => b._id)
      ];
      if (managerBranchIds.length > 0 && !branchId) {
        andClauses.push({ branchId: { $in: managerBranchIds } });
      }
    }
  }

  if (search && search.trim()) {
    const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(escaped, 'i');
    const [matchedLeads, matchedCustomers] = await Promise.all([
      Lead.find({
        $or: [{ name: rx }, { company: rx }, { phone: rx }, { leadNumber: rx }]
      }).select('_id').lean(),
      Customer.find({
        $or: [{ name: rx }, { companyName: rx }, { 'contacts.mobile': rx }, { 'contacts.phone': rx }]
      }).select('_id').lean()
    ]);
    andClauses.push({
      $or: [
        { quoteNumber: rx },
        ...(matchedLeads.length ? [{ leadId: { $in: matchedLeads.map(l => l._id) } }] : []),
        ...(matchedCustomers.length ? [{ customerId: { $in: matchedCustomers.map(c => c._id) } }] : [])
      ]
    });
  }

  const baseQuery = andClauses.length > 0 ? { $and: andClauses } : {};
  const isRejectedFilter = String(status || '').trim().toLowerCase() === 'rejected';
  const queryClauses = [
    { isDeleted: { $ne: true } },
    ...(isRejectedFilter ? [] : [{ isSuperseded: { $ne: true } }]),
    ...andClauses,
    ...(isRejectedFilter || isExecUser ? [] : [{ $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }] }])
  ];
  if (status) {
    if (isDraftStatus(status)) {
      queryClauses.push({ status: /^\s*draft\s*$/i });
    } else {
      queryClauses.push({ status });
    }
  }
  const query = queryClauses.length > 0 ? { $and: queryClauses } : {};

  const [total, quotes, statusAgg] = await Promise.all([
    Quotation.countDocuments(query),
    Quotation.find(query)
      .populate({
        path: 'leadId',
        select: 'leadNumber name title company phone branchId assignedToId createdById assignedById',
        populate: [
          { path: 'branchId', select: 'name code' },
          { path: 'assignedToId', select: 'name email' },
          { path: 'createdById', select: 'name email' },
          { path: 'assignedById', select: 'name email' }
        ]
      })
      .populate('customerId', 'customerNumber name companyName email phone mobile address city state district gstin contacts')
      .populate('branchId', 'name code address city state gstin phone email')
      .populate({
        path: 'createdById',
        select: 'name email mobile avatar signature signatureUrl roleId',
        populate: { path: 'roleId', select: 'name code' }
      })
      .populate({
        path: 'approvedById',
        select: 'name email mobile avatar signature signatureUrl roleId',
        populate: { path: 'roleId', select: 'name code' }
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    Quotation.aggregate([
      {
        $match: isMyOrExec
          ? baseQuery
          : {
              $and: [
                ...andClauses,
                {
                  $or: [
                    { status: 'Rejected' },
                    {
                      isSuperseded: { $ne: true },
                      $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }]
                    }
                  ]
                }
              ]
            }
      },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ])
  ]);

  const statusCounts = {
    all: 0,
    'Draft': 0,
    'Pending Approval': 0,
    'Approved': 0,
    'Sent': 0,
    'Accepted': 0,
    'Rejected': 0,
    'Expired': 0
  };
  for (const row of statusAgg) {
    const rawKey = String(row._id || '').trim();
    const count = Number(row.count || 0);
    statusCounts.all += count;
    if (/^draft$/i.test(rawKey)) statusCounts['Draft'] += count;
    else if (/^pending\s*approval$/i.test(rawKey)) statusCounts['Pending Approval'] += count;
    else if (/^approved$/i.test(rawKey)) statusCounts['Approved'] += count;
    else if (/^sent$/i.test(rawKey)) statusCounts['Sent'] += count;
    else if (/^accepted$/i.test(rawKey)) statusCounts['Accepted'] += count;
    else if (/^rejected$/i.test(rawKey)) statusCounts['Rejected'] += count;
    else if (/^expired$/i.test(rawKey)) statusCounts['Expired'] += count;
  }

  const leadIdsForChain = quotes.map(q => q.leadId?._id || q.leadId).filter(Boolean);
  const chainDocs = leadIdsForChain.length > 0
    ? await Quotation.find({ leadId: { $in: leadIdsForChain } }).select('_id status regeneratedFromId regeneratedToId').lean()
    : [];
  const chainMap = new Map(chainDocs.map(d => [d._id.toString(), d]));

  return {
    statusCounts,
    quotations: quotes.map(q => {
      let prevCount = 0;
      let rejCount = 0;
      const seen = new Set([q._id.toString()]);
      let currPrev = q.regeneratedFromId ? q.regeneratedFromId.toString() : null;
      while (currPrev && !seen.has(currPrev)) {
        seen.add(currPrev);
        const prevDoc = chainMap.get(currPrev);
        if (!prevDoc) break;
        prevCount += 1;
        if (prevDoc.regeneratedToId && prevDoc.status === 'Rejected') rejCount += 1;
        currPrev = prevDoc.regeneratedFromId ? prevDoc.regeneratedFromId.toString() : null;
      }
      const normQ = normalizeQuotationRecord(q);
      const items = Array.isArray(normQ.items) ? normQ.items : [];
      const lineDisc = items.find(it => (it.discountPercent ?? it.discountPct ?? 0) > 0);
      const discountPct = lineDisc
        ? (lineDisc.discountPercent ?? lineDisc.discountPct ?? 0)
        : (normQ.discountPercent || 0);

      const branchObj = q.branchId || q.leadId?.branchId;
      const branchName = branchObj?.name || branchObj?.code || '—';
      const branchIdStr = branchObj?._id ? branchObj._id.toString() : (typeof q.branchId === 'string' ? q.branchId : (q.branchId ? q.branchId.toString() : null));

      const leadObj = q.leadId && typeof q.leadId === 'object' && q.leadId._id
        ? {
            _id: q.leadId._id.toString(),
            name: q.leadId.name || '',
            company: q.leadId.company || '',
            phone: q.leadId.phone || ''
          }
        : q.leadId;

      const phoneVal =
        q.leadId?.phone ||
        q.customerId?.contacts?.find(c => c?.primary)?.mobile ||
        q.customerId?.contacts?.[0]?.mobile ||
        '';

      const resolvedCreator = (q.createdById && typeof q.createdById === 'object' && q.createdById._id)
        ? q.createdById
        : (isDraftStatus(q.status)
          ? null
          : ((q.leadId?.assignedToId && typeof q.leadId.assignedToId === 'object' && q.leadId.assignedToId._id)
            ? q.leadId.assignedToId
            : ((q.leadId?.createdById && typeof q.leadId.createdById === 'object' && q.leadId.createdById._id)
              ? q.leadId.createdById
              : ((q.leadId?.assignedById && typeof q.leadId.assignedById === 'object' && q.leadId.assignedById._id)
                ? q.leadId.assignedById
                : null))));

      return {
        _id: q._id.toString(),
        quoteNumber: q.quoteNumber,
        number: q.quoteNumber,
        revision: Math.max(1, Number(q.revision) || 1),
        status: q.status,
        grandTotal: normQ.grandTotal,
        discountTotal: normQ.discountTotal || 0,
        discountPercent: normQ.discountPercent || discountPct || 0,
        discountPct: discountPct || 0,
        grossSubtotal: normQ.grossSubtotal || 0,
        subtotal: normQ.subtotal || 0,
        gstPercent: normQ.gstPercent ?? 18,
        gstAmount: normQ.gstAmount || 0,
        branchId: branchIdStr,
        branchName: branchName,
        branch: branchName,
        leadId: leadObj,
        leadName: q.leadId?.name || '',
        phone: phoneVal,
        createdBy: resolvedCreator?.name || q.preparedBy || '—',
        createdById: (q.createdById && typeof q.createdById === 'object' && q.createdById._id)
          ? {
              _id: q.createdById._id.toString(),
              name: q.createdById.name || '',
              email: q.createdById.email || '',
              mobile: q.createdById.mobile || '',
              roleName: q.createdById.roleId?.name || '',
              signatureUrl: q.createdById.signatureUrl || q.createdById.signature || ''
            }
          : (q.createdById ? q.createdById.toString() : null),
        approvedBy: q.approvedBy || q.approvedById?.name || (q.status === 'Approved' ? 'Sales Manager' : '—'),
        approvedById: (q.approvedById && typeof q.approvedById === 'object' && q.approvedById._id)
          ? {
              _id: q.approvedById._id.toString(),
              name: q.approvedById.name || '',
              email: q.approvedById.email || '',
              mobile: q.approvedById.mobile || '',
              roleName: q.approvedById.roleId?.name || '',
              signatureUrl: q.approvedById.signatureUrl || q.approvedById.signature || ''
            }
          : q.approvedById,
        approvalStatus: q.approvalStatus || (q.status === 'Approved' ? 'Approved' : (q.status === 'Draft' ? 'Draft' : 'Pending')),
        company: q.leadId?.company || q.customerId?.companyName || q.customerId?.name || '',
        paymentTerms: q.paymentTerms || '',
        deliveryTimeline: q.deliveryTimeline || '',
        validityDays: q.validityDays != null ? q.validityDays : 30,
        items,
        itemsCount: items.length,
        regeneratedFromId: q.regeneratedFromId ? q.regeneratedFromId.toString() : null,
        regeneratedToId: q.regeneratedToId ? q.regeneratedToId.toString() : null,
        previousQuotesCount: prevCount,
        rejectedCount: rejCount,
        parentQuotationId: q.parentQuotationId ? q.parentQuotationId.toString() : null,
        latestRevisionId: q.latestRevisionId ? q.latestRevisionId.toString() : null,
        revisionNumber: q.revisionNumber || Math.max(1, Number(q.revision) || 1),
        isSuperseded: Boolean(q.isSuperseded),
        createdAt: q.createdAt,
        revisions: normQ.revisions || []
      };
    }),
    total,
    pageNum,
    limitNum
  };
};

export const fetchQuotationById = async (id, user = null) => {
  let quote = null;
  const quotePopulateSpec = [
    { path: 'leadId' },
    { path: 'customerId' },
    { path: 'branchId' },
    {
      path: 'createdById',
      select: 'name email mobile avatar signature signatureUrl roleId',
      populate: { path: 'roleId', select: 'name code' }
    },
    {
      path: 'approvedById',
      select: 'name email mobile avatar signature signatureUrl roleId',
      populate: { path: 'roleId', select: 'name code' }
    }
  ];

  if (id && mongoose.Types.ObjectId.isValid(id)) {
    quote = await Quotation.findById(id)
      .populate(quotePopulateSpec)
      .lean();
  }

  if (!quote && id) {
    quote = await Quotation.findOne({
      $or: [
        { quoteNumber: id },
        { quoteNumber: new RegExp(`^${id}$`, 'i') }
      ]
    })
      .populate(quotePopulateSpec)
      .lean();
  }

  if (!quote || quote.isDeleted) {
    const error = new Error('Quotation not found');
    error.statusCode = 404;
    throw error;
  }

  if (isDraftStatus(quote.status) && !isQuoteCreator(quote, user)) {
    const error = new Error('Access denied: Draft quotations can only be viewed by their creator.');
    error.statusCode = 403;
    throw error;
  }

  const previousQuotes = [];
  const visitedPrevIds = new Set([quote._id.toString()]);
  let currPrevId = quote.regeneratedFromId ? quote.regeneratedFromId.toString() : null;

  const roleStr = String(
    (typeof user?.role === 'string' ? user.role : user?.role?.name || user?.role?.code) ||
    user?.roleName ||
    user?.roleId?.name ||
    ''
  ).toLowerCase();
  const isTopAdmin = roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner');
  const isExecutive = !isTopAdmin && roleStr.includes('executive');
  const userIdStr = String(user?._id || user?.id || '');

  if (user && isExecutive) {
    const leadAssignedId = String(quote.leadId?.assignedToId?._id || quote.leadId?.assignedToId || '');
    const isLeadDeleted = Boolean(quote.leadId?.isDeleted);
    const isAssignedLead = Boolean(!isLeadDeleted && userIdStr && leadAssignedId === userIdStr);
    if (!isAssignedLead) {
      const error = new Error('Access denied: You can only view quotations for leads assigned to you.');
      error.statusCode = 403;
      throw error;
    }
  }

  while (currPrevId) {
    if (visitedPrevIds.has(currPrevId)) break;
    visitedPrevIds.add(currPrevId);

    const prevQ = await Quotation.findById(currPrevId)
      .populate({
        path: 'createdById',
        select: 'name email mobile avatar signature signatureUrl roleId',
        populate: { path: 'roleId', select: 'name code' }
      })
      .populate({
        path: 'approvedById',
        select: 'name email mobile avatar signature signatureUrl roleId',
        populate: { path: 'roleId', select: 'name code' }
      })
      .lean();
    if (!prevQ) break;

    const canSeePrev = !user || isTopAdmin || roleStr.includes('manager') ||
      String(prevQ.createdById?._id || prevQ.createdById || '') === userIdStr ||
      String(quote.leadId?.assignedToId?._id || quote.leadId?.assignedToId || '') === userIdStr ||
      String(quote.leadId?.createdById?._id || quote.leadId?.createdById || '') === userIdStr;

    if (prevQ.status === 'Rejected') {
      if (canSeePrev) {
        const {
          regeneratedFrom: _rf,
          parentQuotationId: _pq,
          latestRevisionId: _lr,
          revisionNumber: _rn,
          isSuperseded: _is,
          revisions: _revs,
          __v: _v,
          leadId: _lid,
          customerId: _cid,
          branchId: _bid,
          ...prevClean
        } = prevQ;
        previousQuotes.push({
          ...prevClean,
          _id: prevQ._id.toString(),
          id: prevQ._id.toString(),
          regeneratedFromId: prevQ.regeneratedFromId ? prevQ.regeneratedFromId.toString() : null
        });
      } else {
        previousQuotes.push({
          id: prevQ._id.toString(),
          number: prevQ.quoteNumber,
          status: prevQ.status
        });
      }
    }

    currPrevId = prevQ.regeneratedFromId ? prevQ.regeneratedFromId.toString() : null;
  }

  let regeneratedTo = null;
  if (quote.regeneratedToId) {
    const nextQ = await Quotation.findById(quote.regeneratedToId).select('quoteNumber status').lean();
    if (nextQ) {
      regeneratedTo = {
        id: nextQ._id.toString(),
        number: nextQ.quoteNumber,
        status: nextQ.status
      };
    }
  }

  const {
    parentQuotationId: _pq,
    latestRevisionId: _lr,
    revisionNumber: _rn,
    isSuperseded: _is,
    __v: _v,
    ...cleanQuote
  } = quote;

  const leadRefId = quote.leadId?._id || quote.leadId || null;
  let relatedRejectedQuotations = [];
  if (leadRefId) {
    const rejDocs = await Quotation.find({
      leadId: leadRefId,
      status: 'Rejected'
    })
      .select('_id quoteNumber revision status grandTotal subtotal rejectionReason rejectedBy rejectedAt createdAt updatedAt createdById')
      .populate('createdById', 'name email')
      .sort({ createdAt: -1 })
      .lean();
    relatedRejectedQuotations = rejDocs.map(rq => ({
      _id: rq._id.toString(),
      id: rq._id.toString(),
      quoteNumber: rq.quoteNumber,
      number: rq.quoteNumber,
      revision: Math.max(1, Number(rq.revision) || 1),
      status: rq.status,
      grandTotal: rq.grandTotal ?? rq.subtotal ?? 0,
      rejectionReason: rq.rejectionReason || '',
      rejectedBy: rq.rejectedBy || '',
      rejectedAt: rq.rejectedAt || null,
      createdBy: rq.createdById?.name || '',
      createdAt: rq.createdAt,
      updatedAt: rq.updatedAt
    }));
  }

  return normalizeQuotationRecord({
    ...cleanQuote,
    _id: quote._id.toString(),
    createdBy: quote.createdById?.name || quote.preparedBy || '',
    approvedBy: quote.approvedBy || quote.approvedById?.name || '',
    regeneratedFromId: quote.regeneratedFromId ? quote.regeneratedFromId.toString() : null,
    regeneratedToId: quote.regeneratedToId ? quote.regeneratedToId.toString() : null,
    previousQuotes,
    relatedRejectedQuotations,
    regeneratedTo
  });
};

export const updateQuotationContent = async (id, data, user = null) => {
  let quote = null;

  // 1. Try finding by MongoDB ObjectId
  if (id && mongoose.Types.ObjectId.isValid(id)) {
    quote = await Quotation.findById(id);
  }

  // 2. Try finding by quoteNumber
  if (!quote && id) {
    quote = await Quotation.findOne({
      $or: [
        { quoteNumber: id },
        { quoteNumber: new RegExp(`^${id}$`, 'i') },
        { quoteNumber: new RegExp(id, 'i') }
      ]
    });
  }

  // 3. Try finding by leadId (excluding other users' private drafts)
  const effectiveLeadId = data.leadId || (id && mongoose.Types.ObjectId.isValid(id) ? id : null);
  if (!quote && effectiveLeadId && mongoose.Types.ObjectId.isValid(effectiveLeadId)) {
    const actorObjId = resolveUserObjId(user);
    quote = await Quotation.findOne({
      leadId: effectiveLeadId,
      ...(actorObjId
        ? { $or: [{ status: { $not: /^\s*draft\s*$/i } }, { status: /^\s*draft\s*$/i, createdById: actorObjId }] }
        : { status: { $not: /^\s*draft\s*$/i } })
    });
  }

  // Prevent any modifications if quotation is already WON / Accepted, Rejected, or Superseded
  if (quote && (quote.status === 'Accepted' || quote.approvalStatus === 'Accepted')) {
    const err = new Error('Quotation is already Won / Accepted and cannot be edited or revised.');
    err.statusCode = 400;
    throw err;
  }
  if (quote && (quote.status === 'Rejected' || quote.approvalStatus === 'Rejected' || quote.isSuperseded)) {
    const err = new Error('Rejected or superseded quotations are read-only. Please create a new revision instead.');
    err.statusCode = 400;
    throw err;
  }
  if (quote && isDraftStatus(quote.status) && !isQuoteCreator(quote, user)) {
    const err = new Error('Access denied: Only the creator can modify this draft quotation.');
    err.statusCode = 403;
    throw err;
  }

  const incomingItems = Array.isArray(data.lines) ? data.lines : (Array.isArray(data.items) ? data.items : []);
  const pricing = calculateQuotationPricing(incomingItems, data.gstPercent ?? data.gstPct ?? 18);
  const { items, grossSubtotal, subtotal, discountTotal, discountPercent, gstPercent, gstAmount, grandTotal } = pricing;

  // If quote does not exist, create new
  if (!quote) {
    let quoteNumber;
  if (oldQuote) {
    const baseQuoteNumber = String(oldQuote.quoteNumber || 'Q-1').replace(/^MEE-Q-0*(\d+)/i, 'Q-$1').replace(/-R\d+$/i, '');
    const matchRev = String(oldQuote.quoteNumber || '').match(/-R(\d+)$/i);
    const nextRevIdx = matchRev ? Number(matchRev[1]) + 1 : 1;
    quoteNumber = `${baseQuoteNumber}-R${nextRevIdx}`;
  } else {
    quoteNumber = await generateQuoteNumber();
  }

  const rawItems = incomingItems;
  if (rawItems.length === 0 || rawItems.some(it => !it?.productId && !it?.description)) {
    const err = new Error('At least one product is required to create a quotation.');
    err.statusCode = 422;
    throw err;
  }
    const cleanLeadRef = toCleanObjectId(effectiveLeadId);
    const cleanCustRef = toCleanObjectId(data.customerId);
    let branchId = toCleanObjectId(data.branchId);
    if (!branchId && cleanLeadRef) {
      const linkedLead = await Lead.findById(cleanLeadRef).select('branchId');
      if (linkedLead?.branchId) branchId = linkedLead.branchId;
    }
    quote = new Quotation({
      quoteNumber,
      leadId: cleanLeadRef,
      customerId: cleanCustRef,
      branchId,
      createdById: resolveUserObjId(user),
      revision: 1,
      status: data.status || 'Draft',
      paymentTerms: data.paymentTerms || '',
      deliveryTimeline: data.deliveryTimeline || '',
      validityDays: data.validityDays != null ? Number(data.validityDays) : 30
    });
  } else {
    if (!quote.createdById && (user?._id || user?.id)) {
      quote.createdById = user._id || user.id;
    }
    // If existing quote has no branchId, set from data or linked lead
    if (!quote.branchId) {
      let bId = data.branchId || null;
      if (!bId && effectiveLeadId) {
        const linkedLead = await Lead.findById(effectiveLeadId).select('branchId');
        if (linkedLead?.branchId) bId = linkedLead.branchId;
      }
      if (bId) quote.branchId = bId;
    }
    // If quote already exists, archive current snapshot in revisions before bumping
    if (!Array.isArray(quote.revisions)) quote.revisions = [];
    const currentRev = Math.max(1, Number(quote.revision) || 1);
    quote.revisions.unshift({
      revision: currentRev,
      subtotal: quote.subtotal || 0,
      discountTotal: quote.discountTotal || 0,
      grandTotal: quote.grandTotal || 0,
      status: quote.status || 'Draft',
      paymentTerms: quote.paymentTerms || '',
      deliveryTimeline: quote.deliveryTimeline || '',
      validityDays: quote.validityDays || 30,
      savedAt: quote.updatedAt || new Date(),
      by: user?.name || 'Sales Executive',
      items: quote.items || []
    });

    // Bump revision (1-based: 1 -> 2 -> 3 ...)
    quote.revision = currentRev + 1;
    if (data.status) {
      quote.status = data.status;
    } else if (quote.status === 'Rejected') {
      quote.status = 'Draft';
    }
  }

  quote.items = items;
  quote.grossSubtotal = grossSubtotal;
  quote.subtotal = subtotal;
  quote.discountTotal = discountTotal;
  quote.discountPercent = discountPercent;
  quote.gstPercent = gstPercent;
  quote.gstAmount = gstAmount;
  quote.igst = gstAmount;
  quote.grandTotal = grandTotal;
  if (data.paymentTerms !== undefined) quote.paymentTerms = data.paymentTerms;
  if (data.deliveryTimeline !== undefined) quote.deliveryTimeline = data.deliveryTimeline || '';
  if (data.validityDays !== undefined) quote.validityDays = Number(data.validityDays) || 30;
  if (data.siteLoadCalculation !== undefined) quote.siteLoadCalculation = data.siteLoadCalculation || '';
  if (data.loadPhase !== undefined) quote.loadPhase = data.loadPhase || '';
  if (data.suggestedKva !== undefined) quote.suggestedKva = data.suggestedKva || '';
  if (data.finalisedKva !== undefined) quote.finalisedKva = data.finalisedKva || '';
  quote.approvalStatus = quote.status === 'Pending Approval' ? 'Pending' : (quote.status === 'Approved' ? 'Approved' : (quote.status === 'Draft' ? 'Draft' : 'Pending'));
  quote.rejectionReason = ''; // Clear previous rejection reason upon revision
  quote.rejectedBy = null;
  quote.rejectedAt = null;

  await quote.save();

  // Synchronize with linked lead ONLY when quotation is non-draft (never leak a private Draft onto the shared Lead record)
  if (quote.leadId && !isDraftStatus(quote.status)) {
    const lead = await Lead.findById(quote.leadId);
    if (lead) {
      lead.estimatedValue = grandTotal;
      lead.quotationStatus = quote.status;
      lead.quotationNumber = quote.quoteNumber;
      lead.quotationId = quote._id;

      const firstLine = Array.isArray(quote.lines) && quote.lines.length > 0 ? quote.lines[0] : null;
      if (firstLine) {
        if (!lead.productId && firstLine.productId) {
          lead.productId = firstLine.productId;
        }
        if ((lead.kva === null || lead.kva === undefined) && firstLine.productId) {
          const prod = await Product.findById(firstLine.productId).select('kva').lean().catch(() => null);
          if (prod?.kva !== null && prod?.kva !== undefined) {
            lead.kva = prod.kva;
          }
        }
        if ((!lead.quantity || lead.quantity === 1) && firstLine.qty) {
          lead.quantity = Number(firstLine.qty) || 1;
        }
      }

      const userName = user?.name || 'Sales Executive';
      await recordActivity({
        leadId: lead._id,
        type: 'QUOTATION',
        title: quote.revision > 1 ? `Quotation Revised (Rev ${quote.revision})` : 'Quotation Saved',
        description: `Quotation ${quote.quoteNumber} (Rev ${quote.revision}) saved by ${userName}. Total: ₹${grandTotal.toLocaleString('en-IN')}`,
        user
      });

      await lead.save();

      const io = getIO();
      if (io) {
        io.emit('lead:updated', lead);
      }
    }
  }

  // If quotation is awaiting manager approval, notify based on actor role (never acting user)
  if (quote.status === 'Pending Approval' || quote.approvalStatus === 'Pending') {
    const linkedLead = quote.leadId ? await Lead.findById(quote.leadId).select('name company branchId assignedToId assignedById createdById') : null;
    const actorId = user?._id || user?.id ? String(user._id || user.id) : null;
    const submitterRole = String(user?.roleId?.name || user?.roleName || user?.role || '').toLowerCase();
    const isAdminActor = submitterRole.includes('admin') || submitterRole.includes('owner');
    const isManagerActor = !isAdminActor && submitterRole.includes('manager');
    const assignedIdStr = linkedLead?.assignedToId ? String(linkedLead.assignedToId?._id || linkedLead.assignedToId) : null;
    const assignedByIdStr = linkedLead?.assignedById ? String(linkedLead.assignedById?._id || linkedLead.assignedById) : null;
    const leadCreatedByIdStr = linkedLead?.createdById ? String(linkedLead.createdById?._id || linkedLead.createdById) : null;
    const actorManagerId = user?.managerId ? String(user.managerId?._id || user.managerId) : null;
    const roles = isAdminActor ? [] : (isManagerActor ? ['admin'] : ['admin', 'manager']);
    const recipients = Array.from(new Set(
      [
        ...((isAdminActor || isManagerActor) && assignedIdStr ? [assignedIdStr] : []),
        ...(!isAdminActor && !isManagerActor ? [actorManagerId, assignedByIdStr, leadCreatedByIdStr] : [])
      ].filter(idStr => idStr && idStr !== actorId)
    ));

    notifyEvent(NOTIFICATION_TYPE.QUOTATION_APPROVAL_NEEDED, {
      isManagerSubmitting: isManagerActor,
      roles,
      recipients,
      branchId: quote.branchId || linkedLead?.branchId,
      excludeUserId: actorId,
      excludeUserIds: actorId ? [actorId] : [],
      quoteId: quote._id.toString(),
      quoteNumber: quote.quoteNumber,
      leadId: linkedLead?._id?.toString(),
      leadLabel: linkedLead?.name || linkedLead?.company || 'Client',
      actorName: user?.name || 'Sales Rep'
    });
  }

  const io = getIO();
  if (io) {
    const creatorRoomId = quote.createdById ? String(quote.createdById._id || quote.createdById) : null;
    if (isDraftStatus(quote.status)) {
      if (creatorRoomId) {
        io.to(`user:${creatorRoomId}`).emit('quotation:updated', quote);
      }
    } else {
      io.emit('quotation:updated', quote);
    }
  }

  return {
    _id: quote._id.toString(),
    quoteNumber: quote.quoteNumber,
    revision: quote.revision,
    subtotal: quote.subtotal,
    discountTotal: quote.discountTotal,
    grandTotal: quote.grandTotal,
    status: quote.status,
    approvalStatus: quote.approvalStatus,
    paymentTerms: quote.paymentTerms || '',
    deliveryTimeline: quote.deliveryTimeline || '',
    validityDays: quote.validityDays != null ? quote.validityDays : 30,
    items: quote.items,
    revisions: quote.revisions || [],
    leadId: quote.leadId ? quote.leadId.toString() : null
  };
};

export const reviseQuotation = async (id, data = {}, user = null) => {
  let oldQuote = null;
  if (id && mongoose.Types.ObjectId.isValid(id)) {
    oldQuote = await Quotation.findById(id);
  }
  if (!oldQuote && id) {
    oldQuote = await Quotation.findOne({
      $or: [
        { quoteNumber: id },
        { quoteNumber: new RegExp(`^${id}$`, 'i') }
      ]
    });
  }
  if (!oldQuote) {
    const err = new Error('Quotation not found');
    err.statusCode = 404;
    throw err;
  }
  if (oldQuote.status === 'Accepted' || oldQuote.approvalStatus === 'Accepted') {
    const err = new Error('Accepted quotations cannot be revised.');
    err.statusCode = 400;
    throw err;
  }

  const nextRevisionNumber = Math.max(Number(oldQuote.revisionNumber) || 1, Number(oldQuote.revision) || 1) + 1;
  const baseNumber = String(oldQuote.quoteNumber || 'MEE-Q').replace(/-R\d+$/i, '');
  const newQuoteNumber = `${baseNumber}-R${nextRevisionNumber - 1}`;

  const rawItems = Array.isArray(data.lines) && data.lines.length > 0
    ? data.lines
    : (Array.isArray(data.items) && data.items.length > 0 ? data.items : (oldQuote.items || []));

  const pricing = calculateQuotationPricing(rawItems, data.gstPercent ?? data.gstPct ?? oldQuote.gstPercent ?? 18);
  const { items, grossSubtotal, subtotal, discountTotal, discountPercent, gstPercent, gstAmount, grandTotal } = pricing;
  const nextStatus = data.status || 'Draft';
  const nextApprovalStatus = nextStatus === 'Pending Approval'
    ? 'Pending'
    : (nextStatus === 'Approved' ? 'Approved' : 'Draft');

  const newQuote = await Quotation.create({
    quoteNumber: newQuoteNumber,
    leadId: data.leadId || oldQuote.leadId || null,
    customerId: data.customerId || oldQuote.customerId || null,
    branchId: data.branchId || oldQuote.branchId || null,
    createdById: user?._id || user?.id || oldQuote.createdById || null,
    parentQuotationId: oldQuote._id,
    revisionNumber: nextRevisionNumber,
    revision: nextRevisionNumber,
    isSuperseded: false,
    status: nextStatus,
    approvalStatus: nextApprovalStatus,
    rejectionReason: null,
    items,
    grossSubtotal,
    subtotal,
    discountTotal,
    discountPercent,
    gstPercent,
    gstAmount,
    igst: gstAmount,
    grandTotal,
    paymentTerms: data.paymentTerms !== undefined ? data.paymentTerms : (oldQuote.paymentTerms || ''),
    deliveryTimeline: data.deliveryTimeline !== undefined ? data.deliveryTimeline : (oldQuote.deliveryTimeline || ''),
    validityDays: data.validityDays !== undefined ? (Number(data.validityDays) || 7) : (oldQuote.validityDays || 7),
    siteLoadCalculation: data.siteLoadCalculation !== undefined ? data.siteLoadCalculation : (oldQuote.siteLoadCalculation || ''),
    loadPhase: data.loadPhase !== undefined ? data.loadPhase : (oldQuote.loadPhase || ''),
    suggestedKva: data.suggestedKva !== undefined ? data.suggestedKva : (oldQuote.suggestedKva || ''),
    finalisedKva: data.finalisedKva !== undefined ? data.finalisedKva : (oldQuote.finalisedKva || '')
  });

  oldQuote.isSuperseded = true;
  oldQuote.latestRevisionId = newQuote._id;
  await oldQuote.save();

  if (newQuote.status === 'Pending Approval' || newQuote.approvalStatus === 'Pending') {
    const linkedLead = newQuote.leadId
      ? await Lead.findById(newQuote.leadId).select('name company branchId assignedToId assignedById createdById').lean()
      : null;
    const actorId = user?._id || user?.id ? String(user._id || user.id) : null;
    const submitterRole = String(user?.roleId?.name || user?.roleName || user?.role || '').toLowerCase();
    const isAdminActor = submitterRole.includes('admin') || submitterRole.includes('owner');
    const isManagerActor = !isAdminActor && submitterRole.includes('manager');
    const assignedIdStr = linkedLead?.assignedToId ? String(linkedLead.assignedToId?._id || linkedLead.assignedToId) : null;
    const assignedByIdStr = linkedLead?.assignedById ? String(linkedLead.assignedById?._id || linkedLead.assignedById) : null;
    const leadCreatedByIdStr = linkedLead?.createdById ? String(linkedLead.createdById?._id || linkedLead.createdById) : null;
    const actorManagerId = user?.managerId ? String(user.managerId?._id || user.managerId) : null;
    const roles = isAdminActor ? [] : (isManagerActor ? ['admin'] : ['admin', 'manager']);
    const recipients = Array.from(new Set(
      [
        ...((isAdminActor || isManagerActor) && assignedIdStr ? [assignedIdStr] : []),
        ...(!isAdminActor && !isManagerActor ? [actorManagerId, assignedByIdStr, leadCreatedByIdStr] : [])
      ].filter(idStr => idStr && idStr !== actorId)
    ));

    notifyEvent(NOTIFICATION_TYPE.QUOTATION_APPROVAL_NEEDED, {
      isManagerSubmitting: isManagerActor,
      roles,
      recipients,
      branchId: newQuote.branchId || linkedLead?.branchId,
      excludeUserId: actorId,
      excludeUserIds: actorId ? [actorId] : [],
      quoteId: newQuote._id.toString(),
      quoteNumber: newQuote.quoteNumber,
      leadId: linkedLead?._id?.toString() || (newQuote.leadId ? newQuote.leadId.toString() : undefined),
      leadLabel: linkedLead?.name || linkedLead?.company || 'Client',
      actorName: user?.name || 'Sales Rep'
    });
  }

  const io = getIO();
  if (io) {
    io.emit('quotation:updated', oldQuote);
    const creatorRoomId = newQuote.createdById ? String(newQuote.createdById._id || newQuote.createdById) : null;
    if (isDraftStatus(newQuote.status)) {
      if (creatorRoomId) {
        io.to(`user:${creatorRoomId}`).emit('quotation:updated', newQuote);
      }
    } else {
      io.emit('quotation:updated', newQuote);
    }
  }

  return {
    _id: newQuote._id.toString(),
    id: newQuote._id.toString(),
    quoteNumber: newQuote.quoteNumber,
    parentQuotationId: oldQuote._id.toString(),
    revisionNumber: newQuote.revisionNumber,
    revision: newQuote.revision,
    subtotal: newQuote.subtotal,
    discountTotal: newQuote.discountTotal,
    grandTotal: newQuote.grandTotal,
    status: newQuote.status,
    approvalStatus: newQuote.approvalStatus,
    paymentTerms: newQuote.paymentTerms || '',
    deliveryTimeline: newQuote.deliveryTimeline || '',
    validityDays: newQuote.validityDays,
    items: newQuote.items,
    leadId: newQuote.leadId ? newQuote.leadId.toString() : null
  };
};

export const createNewQuotation = async (data, creator) => {
  let oldQuote = null;
  const rawRegenId = data.regeneratedFromId?._id || data.regeneratedFromId?.id || data.regeneratedFromId;
  const cleanRegenId = (rawRegenId && String(rawRegenId).trim() !== '' && String(rawRegenId) !== 'null' && String(rawRegenId) !== 'undefined')
    ? String(rawRegenId).trim()
    : null;
  if (cleanRegenId) {
    if (!mongoose.Types.ObjectId.isValid(cleanRegenId)) {
      const err = new Error('Invalid regeneratedFromId.');
      err.statusCode = 422;
      throw err;
    }
    oldQuote = await Quotation.findById(cleanRegenId);
    if (!oldQuote) {
      const err = new Error('Previous quotation not found');
      err.statusCode = 404;
      throw err;
    }
    const isExpired = oldQuote.status === 'Expired' ||
      (oldQuote.status === 'Sent' && oldQuote.validUntil && new Date(oldQuote.validUntil) < new Date());
    if (oldQuote.status !== 'Rejected' && !isExpired) {
      const err = new Error('Only rejected or expired quotes can be regenerated.');
      err.statusCode = 422;
      throw err;
    }
    if (oldQuote.regeneratedToId) {
      const existingNext = await Quotation.findById(oldQuote.regeneratedToId).select('quoteNumber').lean();
      const err = new Error(`Already regenerated as ${existingNext?.quoteNumber || oldQuote.regeneratedToId}.`);
      err.statusCode = 409;
      err.regeneratedTo = {
        id: oldQuote.regeneratedToId.toString(),
        number: existingNext?.quoteNumber || ''
      };
      throw err;
    }
    if (data.leadId && oldQuote.leadId && String(data.leadId) !== String(oldQuote.leadId)) {
      const err = new Error('leadId does not match the previous quotation lead.');
      err.statusCode = 422;
      throw err;
    }
  } else if (data.leadId && mongoose.Types.ObjectId.isValid(String(data.leadId))) {
    const latestRejectedForLead = await Quotation.findOne({
      leadId: new mongoose.Types.ObjectId(String(data.leadId)),
      status: 'Rejected',
      isSuperseded: { $ne: true },
      $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }]
    }).sort({ createdAt: -1 });
    if (latestRejectedForLead) {
      oldQuote = latestRejectedForLead;
    }
  }

  let quoteNumber;
  if (oldQuote) {
    const baseQuoteNumber = String(oldQuote.quoteNumber || 'Q-1').replace(/^MEE-Q-0*(\d+)/i, 'Q-$1').replace(/-R\d+$/i, '');
    const matchRev = String(oldQuote.quoteNumber || '').match(/-R(\d+)$/i);
    const nextRevIdx = matchRev ? Number(matchRev[1]) + 1 : 1;
    quoteNumber = `${baseQuoteNumber}-R${nextRevIdx}`;
  } else {
    quoteNumber = await generateQuoteNumber();
  }

  const rawItems = Array.isArray(data.items) ? data.items : [];
  if (rawItems.length === 0 || rawItems.some(it => !it?.productId && !it?.description)) {
    const err = new Error('At least one product is required to create a quotation.');
    err.statusCode = 422;
    throw err;
  }

  const cleanLeadObjId = toCleanObjectId(data.leadId);
  const cleanCustomerObjId = toCleanObjectId(data.customerId);
  let branchId = toCleanObjectId(data.branchId);
  if (!branchId && cleanLeadObjId) {
    const linkedLead = await Lead.findById(cleanLeadObjId).select('branchId');
    if (linkedLead?.branchId) branchId = linkedLead.branchId;
  }

  const creatorId = resolveUserObjId(creator);

  const pricing = calculateQuotationPricing(data.items || [], data.gstPercent ?? data.gstPct ?? 18);
  const { items, grossSubtotal, subtotal, discountTotal, discountPercent, gstPercent, gstAmount, grandTotal } = pricing;

  const paymentTerms = data.paymentTerms || '';
  const deliveryTimeline = data.deliveryTimeline || '';
  const validityDays = data.validityDays != null ? Number(data.validityDays) : 30;

  const nextRevision = oldQuote
    ? Math.max(1, Number(oldQuote.revisionNumber || oldQuote.revision) || 1) + 1
    : 1;

  const quote = await Quotation.create({
    quoteNumber,
    revision: nextRevision,
    revisionNumber: nextRevision,
    parentQuotationId: oldQuote ? (oldQuote.parentQuotationId || oldQuote._id) : null,
    leadId: cleanLeadObjId,
    customerId: cleanCustomerObjId,
    branchId,
    createdById: creatorId,
    grossSubtotal,
    subtotal,
    discountTotal,
    discountPercent,
    gstPercent,
    gstAmount,
    igst: gstAmount,
    grandTotal,
    paymentTerms,
    deliveryTimeline,
    validityDays,
    siteLoadCalculation: data.siteLoadCalculation || '',
    loadPhase: data.loadPhase || '',
    suggestedKva: data.suggestedKva || '',
    finalisedKva: data.finalisedKva || '',
    status: data.status || 'Draft',
    approvalStatus: (data.status === 'Draft' || !data.status) ? 'Draft' : (data.approvalStatus || (data.status === 'Approved' ? 'Approved' : 'Pending')),
    regeneratedFromId: oldQuote ? oldQuote._id : null,
    items
  });

  if (oldQuote) {
    oldQuote.regeneratedToId = quote._id;
    oldQuote.isSuperseded = true;
    oldQuote.latestRevisionId = quote._id;
    await oldQuote.save();
  }

  let syncedLead = null;
  if (quote.leadId) {
    try {
      const lead = await Lead.findById(quote.leadId);
      if (lead) {
        if (!isDraftStatus(quote.status)) {
          lead.estimatedValue = grandTotal;
          lead.quotationStatus = quote.status;
          lead.quotationNumber = quote.quoteNumber;
          lead.quotationId = quote._id;
          if (oldQuote) {
            lead.quotationRejectionReason = null;
            await recordActivity({
              leadId: lead._id,
              type: 'QUOTATION',
              title: 'Quotation Regenerated',
              description: `Quote ${quote.quoteNumber} regenerated from ${oldQuote.quoteNumber} by ${creator?.name || 'User'}`,
              user: creator
            });
          }
          await lead.save();
          syncedLead = lead;
        }
      }
    } catch (e) {
      console.warn('Lead sync on quote create note:', e.message);
    }
  }

  const io = getIO();
  if (io) {
    const creatorRoomId = quote.createdById ? String(quote.createdById._id || quote.createdById) : null;
    if (isDraftStatus(quote.status)) {
      if (creatorRoomId) {
        io.to(`user:${creatorRoomId}`).emit('quotation:updated', quote);
      }
    } else {
      io.emit('quotation:updated', quote);
      if (syncedLead) {
        io.emit('lead:updated', syncedLead);
      }
    }
    if (quote.status === 'Pending Approval' || quote.approvalStatus === 'Pending') {
      io.emit('quotation:status_changed', {
        quote,
        action: 'pending_approval',
        by: creator?.name || 'Sales Rep',
        leadId: quote.leadId ? quote.leadId.toString() : null
      });
    }
  }

  if (quote.status === 'Pending Approval' || quote.approvalStatus === 'Pending') {
    const submitterRole = String(creator?.roleId?.name || creator?.roleName || creator?.role || '').toLowerCase();
    const isAdminActor = submitterRole.includes('admin') || submitterRole.includes('owner');
    const isManagerSubmitting = !isAdminActor && submitterRole.includes('manager');
    const actorId = creator?._id || creator?.id ? String(creator._id || creator.id) : null;
    const assignedIdStr = syncedLead?.assignedToId ? String(syncedLead.assignedToId?._id || syncedLead.assignedToId) : null;
    const assignedByIdStr = syncedLead?.assignedById ? String(syncedLead.assignedById?._id || syncedLead.assignedById) : null;
    const leadCreatedByIdStr = syncedLead?.createdById ? String(syncedLead.createdById?._id || syncedLead.createdById) : null;
    const actorManagerId = creator?.managerId ? String(creator.managerId?._id || creator.managerId) : null;
    const roles = isAdminActor ? [] : (isManagerSubmitting ? ['admin'] : ['admin', 'manager']);
    const recipients = Array.from(new Set(
      [
        ...((isAdminActor || isManagerSubmitting) && assignedIdStr ? [assignedIdStr] : []),
        ...(!isAdminActor && !isManagerSubmitting ? [actorManagerId, assignedByIdStr, leadCreatedByIdStr] : [])
      ].filter(idStr => idStr && idStr !== actorId)
    ));

    notifyEvent(NOTIFICATION_TYPE.QUOTATION_APPROVAL_NEEDED, {
      isManagerSubmitting,
      roles,
      recipients,
      branchId: quote.branchId || syncedLead?.branchId,
      excludeUserId: actorId,
      excludeUserIds: actorId ? [actorId] : [],
      quoteId: quote._id.toString(),
      quoteNumber: quote.quoteNumber,
      leadId: syncedLead?._id?.toString() || (quote.leadId ? quote.leadId.toString() : undefined),
      leadLabel: syncedLead?.name || syncedLead?.company || 'Client',
      actorName: creator?.name || 'Sales Rep'
    });
  }

  return {
    _id: quote._id.toString(),
    quoteNumber: quote.quoteNumber,
    revision: quote.revision ?? 1,
    createdById: quote.createdById ? quote.createdById.toString() : null,
    grandTotal: quote.grandTotal,
    subtotal: quote.subtotal,
    discountTotal: quote.discountTotal,
    paymentTerms: quote.paymentTerms,
    deliveryTimeline: quote.deliveryTimeline,
    validityDays: quote.validityDays,
    status: quote.status,
    items: quote.items
  };
};

export const updateQuotationStatus = async (id, { status, reason, leadId = null }, user = null) => {
  const normalizedTargetStatus = String(status || '').trim().toLowerCase();

  let quote = null;

  // 1. Try finding by MongoDB ObjectId if valid
  if (id && mongoose.Types.ObjectId.isValid(id)) {
    quote = await Quotation.findById(id);
  }

  // 2. Try finding by quoteNumber or client custom ID
  if (!quote && id) {
    quote = await Quotation.findOne({
      $or: [
        { quoteNumber: id },
        { quoteNumber: new RegExp(`^${id}$`, 'i') },
        { quoteNumber: new RegExp(id, 'i') }
      ]
    });
  }

  // 3. Try finding by leadId if provided (excluding other users' private drafts)
  const rawLeadId = (leadId && typeof leadId === 'object') ? (leadId._id || leadId.id || null) : leadId;
  const effectiveLeadId = rawLeadId || (id && mongoose.Types.ObjectId.isValid(id) ? id : null);
  if (!quote && effectiveLeadId && mongoose.Types.ObjectId.isValid(effectiveLeadId)) {
    const actorObjId = resolveUserObjId(user);
    quote = await Quotation.findOne({
      leadId: effectiveLeadId,
      ...(actorObjId
        ? { $or: [{ status: { $not: /^\s*draft\s*$/i } }, { status: /^\s*draft\s*$/i, createdById: actorObjId }] }
        : { status: { $not: /^\s*draft\s*$/i } })
    });
  }

  // 4. If quotation record does not exist in MongoDB yet, create it for this lead
  if (!quote) {
    let lead = null;
    if (effectiveLeadId && mongoose.Types.ObjectId.isValid(effectiveLeadId)) {
      lead = await Lead.findById(effectiveLeadId);
    }
    if (!lead && id) {
      lead = await Lead.findOne({
        $or: [
          { quotationNumber: id },
          { 'activity.text': new RegExp(id, 'i') }
        ]
      });
    }

    if (lead) {
      const generatedNumber = (typeof id === 'string' && id.startsWith('MEE')) ? id : await generateQuoteNumber();
      quote = await Quotation.create({
        quoteNumber: generatedNumber,
        leadId: lead._id,
        branchId: lead.branchId,
        createdById: lead.assignedToId || user?._id || user?.id,
        status: status || 'Draft',
        subtotal: lead.estimatedValue || 0,
        grandTotal: lead.estimatedValue || 0,
        approvalStatus: status === 'Approved' ? 'Approved' : (status === 'Rejected' ? 'Rejected' : 'Pending')
      });
    }
  }

  if (!quote) {
    if (effectiveLeadId && mongoose.Types.ObjectId.isValid(effectiveLeadId)) {
      const lead = await Lead.findById(effectiveLeadId);
      if (lead) {
        lead.quotationStatus = status;
        if (status === 'Approved') {
          lead.stage = 'Negotiation';
        }
        await lead.save();
        return {
          id: id,
          _id: id,
          status,
          leadId: lead._id.toString()
        };
      }
    }
    const error = new Error('Quotation not found');
    error.statusCode = 404;
    throw error;
  }

  const userName = user?.name || 'Sales Manager';
  const userId = user?._id || user?.id || null;
  const actorRoleStr = String(user?.roleId?.name || user?.roleName || user?.role || '').toLowerCase();
  const isActorAdmin = actorRoleStr.includes('admin') || actorRoleStr.includes('owner');
  const isActorManager = !isActorAdmin && actorRoleStr.includes('manager');
  const targetRoles = isActorAdmin ? ['manager'] : (isActorManager ? ['admin'] : ['admin', 'manager']);
  const io = getIO();

  if (isDraftStatus(quote.status) && !isQuoteCreator(quote, user)) {
    const error = new Error('Access denied: Only the creator can submit or update this draft quotation.');
    error.statusCode = 403;
    throw error;
  }

  if (quote.status === 'Accepted' && status !== 'Accepted') {
    const error = new Error('Quotation is already Won / Accepted and its status cannot be changed.');
    error.statusCode = 422;
    throw error;
  }

  const isClientReject = normalizedTargetStatus === 'rejected' && String(quote.status || '').trim().toLowerCase() === 'sent';
  if ((normalizedTargetStatus === 'approved' || normalizedTargetStatus === 'rejected') && !isClientReject) {
    const roleStr = String(
      (typeof user?.role === 'string' ? user.role : user?.role?.name || user?.role?.code) ||
      user?.roleName ||
      user?.roleId?.name ||
      ''
    ).toLowerCase();
    const isTopAdmin = roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner');
    const permsList = Array.isArray(user?.permissions)
      ? user.permissions
      : (Array.isArray(user?.roleId?.permissionsList) ? user.roleId.permissionsList : []);
    const simplified = user?.roleId?.simplifiedPermissions || user?.simplifiedPermissions || {};
    const hasApprovePerm =
      isTopAdmin ||
      permsList.includes('approve_discounts') ||
      permsList.includes('approve_quotations') ||
      Boolean(simplified.approve_discounts) ||
      Boolean(simplified.approve_quotations);

    if (!hasApprovePerm) {
      const error = new Error('Access denied: You do not have permission to approve or reject quotations.');
      error.statusCode = 403;
      throw error;
    }
  }

  const prevStatus = quote.status;
  quote.status = status;

  if (status === 'Approved') {
    quote.approvalStatus = 'Approved';
    quote.approvedById = userId;
    quote.approvedBy = userName;
    quote.approvedAt = new Date();
    quote.rejectionReason = '';
  } else if (status === 'Sent') {
    quote.approvalStatus = 'Approved';
    quote.approvedById = userId;
    quote.approvedBy = userName;
    quote.approvedAt = quote.approvedAt || new Date();
    quote.sentAt = new Date();
    quote.sentBy = userName;
    quote.rejectionReason = '';
  } else if (status === 'Rejected') {
    quote.approvalStatus = 'Rejected';
    quote.rejectionReason = reason || 'Changes requested';
    quote.rejectedBy = userName;
    quote.rejectedAt = new Date();
  } else if (status === 'Pending Approval') {
    quote.approvalStatus = 'Pending';
  }

  await quote.save();

  // Synchronize with linked Lead and maintain proper audit trail
  if (quote.leadId) {
    const lead = await Lead.findById(quote.leadId);
    if (lead) {
      lead.quotationStatus = status;
      lead.quotationNumber = quote.quoteNumber;
      lead.quotationId = quote._id;

      if (!Array.isArray(lead.stageHistory)) lead.stageHistory = [];

      if (status === 'Sent') {
        lead.stage = 'Negotiation'; // Automatically advance stage to Negotiation ONLY when sent to client

        lead.stageHistory.unshift({
          stage: 'Negotiation',
          by: userName,
          at: new Date()
        });

        await recordActivity({
          leadId: lead._id,
          type: 'QUOTATION',
          title: 'Quotation Sent to Client',
          description: `Quotation ${quote.quoteNumber} sent to client by ${userName}. Lead moved to Negotiation.`,
          user
        });

        if (io) {
          io.emit('lead:stage_changed', { leadId: lead._id.toString(), stage: 'Negotiation', by: userName });
          io.emit('lead:updated', lead);
        }

        // Notify stakeholders based on actor role (never notify the acting user)
        if (prevStatus !== 'Sent') {
          const actorIdStr = userId ? String(userId?._id || userId) : null;
          const assignedIdStr = lead.assignedToId ? String(lead.assignedToId?._id || lead.assignedToId) : null;
          const creatorIdStr = quote.createdById ? String(quote.createdById?._id || quote.createdById) : null;

          let sentRoles = [];
          let sentRecipients = [];
          if (isActorAdmin) {
            // Admin -> notify only assigned user (fallback quote creator)
            sentRoles = [];
            sentRecipients = [assignedIdStr || creatorIdStr].filter(idStr => idStr && idStr !== actorIdStr);
          } else if (isActorManager) {
            // Manager -> notify Admin + assigned executive
            sentRoles = ['admin'];
            sentRecipients = [assignedIdStr, creatorIdStr].filter(idStr => idStr && idStr !== actorIdStr);
          } else {
            // Executive -> notify Manager + Admin + lead creator/assigner
            sentRoles = ['admin', 'manager'];
            const assignedByIdStr = lead.assignedById ? String(lead.assignedById?._id || lead.assignedById) : null;
            const leadCreatedByIdStr = lead.createdById ? String(lead.createdById?._id || lead.createdById) : null;
            sentRecipients = [assignedByIdStr, leadCreatedByIdStr].filter(idStr => idStr && idStr !== actorIdStr);
          }

          notifyEvent(NOTIFICATION_TYPE.QUOTATION_SENT, {
            roles: sentRoles,
            recipients: Array.from(new Set(sentRecipients)),
            branchId: quote.branchId || lead.branchId,
            excludeUserId: actorIdStr,
            excludeUserIds: actorIdStr ? [actorIdStr] : [],
            quoteId: quote._id.toString(),
            quoteNumber: quote.quoteNumber,
            leadId: lead._id.toString(),
            leadLabel: lead.name || lead.company,
            actorName: userName
          });
        }
      } else if (status === 'Approved') {
        // Quotation approved internally; lead remains in Qualified until sent to client
        await recordActivity({
          leadId: lead._id,
          type: 'QUOTATION',
          title: 'Quotation Approved by Manager',
          description: `Quotation ${quote.quoteNumber} approved by ${userName}. Ready to send to client.`,
          user
        });

        if (io) {
          io.emit('lead:updated', lead);
        }

        // Notify stakeholders excluding the acting user
        const actorIdStr = userId ? String(userId?._id || userId) : null;
        const recipientIds = Array.from(new Set(
          [quote.createdById, lead.assignedToId, lead.assignedById, lead.createdById]
            .filter(Boolean)
            .map(idVal => String(idVal?._id || idVal))
            .filter(idStr => !actorIdStr || idStr !== actorIdStr)
        ));
        notifyEvent(NOTIFICATION_TYPE.QUOTATION_APPROVED, {
          roles: targetRoles,
          recipients: recipientIds,
          branchId: quote.branchId || lead.branchId,
          excludeUserId: actorIdStr,
          excludeUserIds: actorIdStr ? [actorIdStr] : [],
          quoteId: quote._id.toString(),
          quoteNumber: quote.quoteNumber,
          leadId: lead._id.toString(),
          leadLabel: lead.name || lead.company,
          actorName: userName
        });
      } else if (status === 'Rejected') {
        let roleNameStr = user?.roleId?.name || user?.role || '';
        if (!roleNameStr && user?.roleId) {
          const rDoc = await Role.findById(user.roleId).select('name').lean();
          roleNameStr = rDoc?.name || '';
        }
        const rawRole = String(roleNameStr).toLowerCase();
        const rejectorRole = rawRole.includes('admin')
          ? 'Admin'
          : (rawRole.includes('executive') ? 'Executive' : 'Manager');
        await recordActivity({
          leadId: lead._id,
          type: 'QUOTATION',
          title: `Quotation Rejected by ${rejectorRole}`,
          description: `Quotation ${quote.quoteNumber} rejected by ${userName}: ${reason || 'Changes requested'}`,
          user
        });

        if (io) {
          io.emit('lead:updated', lead);
        }

        // Notify stakeholders excluding actor & actor's own admin/manager role
        const recipientIds = Array.from(new Set(
          [quote.createdById, lead.assignedToId, lead.createdById]
            .filter(Boolean)
            .map(idVal => String(idVal?._id || idVal))
        ));
        notifyEvent(NOTIFICATION_TYPE.QUOTATION_REJECTED, {
          roles: targetRoles,
          recipients: recipientIds,
          branchId: quote.branchId || lead.branchId,
          excludeUserId: userId ? String(userId) : null,
          quoteId: quote._id.toString(),
          quoteNumber: quote.quoteNumber,
          leadId: lead._id.toString(),
          leadLabel: lead.name || lead.company,
          actorName: userName,
          reason
        });
      } else if (status === 'Pending Approval') {
        const submitterRole = (user?.roleId?.name || user?.role || '').toLowerCase();
        const isManagerSubmitting = submitterRole.includes('manager');
        const approvalTarget = isManagerSubmitting ? 'Admin' : 'Sales Manager';

        await recordActivity({
          leadId: lead._id,
          type: 'QUOTATION',
          title: 'Quotation Submitted for Approval',
          description: `Quotation ${quote.quoteNumber} submitted for ${approvalTarget} approval by ${userName}.`,
          user
        });

        if (io) {
          io.emit('lead:updated', lead);
        }

        // Notify stakeholders based on actor role (never notify the acting user)
        if (prevStatus !== 'Pending Approval') {
          const actorIdStr = userId ? String(userId?._id || userId) : null;
          const assignedIdStr = lead.assignedToId ? String(lead.assignedToId?._id || lead.assignedToId) : null;
          const creatorIdStr = quote.createdById ? String(quote.createdById?._id || quote.createdById) : null;

          let approvalRoles = [];
          let approvalRecipients = [];
          if (isActorAdmin) {
            approvalRoles = [];
            approvalRecipients = [assignedIdStr || creatorIdStr].filter(idStr => idStr && idStr !== actorIdStr);
          } else if (isActorManager) {
            approvalRoles = ['admin'];
            approvalRecipients = [assignedIdStr, creatorIdStr].filter(idStr => idStr && idStr !== actorIdStr);
          } else {
            approvalRoles = ['admin', 'manager'];
            const actorManagerId = user?.managerId ? String(user.managerId?._id || user.managerId) : null;
            const assignedByIdStr = lead.assignedById ? String(lead.assignedById?._id || lead.assignedById) : null;
            const leadCreatedByIdStr = lead.createdById ? String(lead.createdById?._id || lead.createdById) : null;
            approvalRecipients = [actorManagerId, assignedByIdStr, leadCreatedByIdStr].filter(idStr => idStr && idStr !== actorIdStr);
          }

          notifyEvent(NOTIFICATION_TYPE.QUOTATION_APPROVAL_NEEDED, {
            isManagerSubmitting,
            roles: approvalRoles,
            recipients: Array.from(new Set(approvalRecipients)),
            branchId: quote.branchId || lead.branchId,
            excludeUserId: actorIdStr,
            excludeUserIds: actorIdStr ? [actorIdStr] : [],
            quoteId: quote._id.toString(),
            quoteNumber: quote.quoteNumber,
            leadId: lead._id.toString(),
            leadLabel: lead.name || lead.company,
            actorName: userName
          });
        }
      } else if (status === 'Accepted') {
        lead.stage = 'Won';
        lead.status = 'Converted';
        lead.stageHistory.unshift({ stage: 'Won', by: userName, at: new Date() });

        // Ensure customer exists and is linked
        if (!lead.customerId) {
          try {
            const compName = (lead.company || lead.name || '').trim();
            let targetBranchId = lead.branchId;
            if (!targetBranchId && lead.assignedToId) {
              const aUser = await User.findById(lead.assignedToId).select('branchId').lean();
              if (aUser?.branchId) targetBranchId = aUser.branchId;
            }
            const count = await Customer.countDocuments();
            const customerNumber = `CUST-${String(count + 1).padStart(4, '0')}`;
            const newCust = await Customer.create({
              customerNumber,
              name: compName,
              companyName: compName,
              type: lead.company ? 'Business' : 'Individual',
              segment: 'Industrial',
              source: 'Won deal',
              branchId: targetBranchId || null,
              ownerId: lead.assignedToId || null,
              city: lead.city || '',
              district: lead.district || '',
              state: lead.state || '',
              pincode: lead.pincode || '',
              active: true,
              contacts: [{
                name: lead.name || '',
                mobile: lead.phone || '',
                email: lead.email || '',
                primary: true
              }]
            });
            lead.customerId = newCust._id;
            try { emitCustomerCreated(newCust); } catch (e) {}
          } catch (err) {
            console.warn('Auto create customer on quote accept error:', err.message);
          }
        }

        // Ensure customer has the accepted quotation products
        if (lead.customerId) {
          try {
            const custDoc = await Customer.findById(lead.customerId);
            if (custDoc) {
              custDoc.source = 'Won deal';
              if (!custDoc.branchId && lead.branchId) {
                custDoc.branchId = lead.branchId;
              }
              if (!Array.isArray(custDoc.products)) custDoc.products = [];
              const existingKeys = new Set(custDoc.products.map(p => `${p.quoteNumber || ''}_${p.name}`));
              (quote.items || []).forEach(it => {
                const desc = it.description || 'Genset Equipment';
                const key = `${quote.quoteNumber || ''}_${desc}`;
                if (!existingKeys.has(key)) {
                  existingKeys.add(key);
                  const kvaMatch = desc.match(/(\d+(\.\d+)?\s*kVA)/i);
                  custDoc.products.push({
                    name: desc,
                    kva: it.kva || (kvaMatch ? kvaMatch[1] : ''),
                    model: desc,
                    qty: it.quantity || 1,
                    rate: it.total || it.unitPrice || 0,
                    purchaseDate: new Date(),
                    status: 'Under Warranty',
                    quoteNumber: quote.quoteNumber || '',
                    notes: `From Quotation ${quote.quoteNumber || ''}`
                  });
                }
              });
              await custDoc.save();
              try { emitCustomerUpdated(custDoc); } catch (e) {}
            }
          } catch (err) {
            console.warn('Sync quote to customer error:', err.message);
          }
        }

        await recordActivity({
          leadId: lead._id,
          type: 'QUOTATION',
          title: 'Quotation Accepted - Deal Won',
          description: `Quotation ${quote.quoteNumber} accepted by client! Deal Won by ${userName}.`,
          user
        });

        if (io) {
          io.emit('lead:stage_changed', { leadId: lead._id.toString(), stage: 'Won', by: userName });
          io.emit('lead:updated', lead);
        }

        // Notify stakeholders (Admin, Manager, Executive) excluding actor & actor's own admin/manager role
        const recipientIds = Array.from(new Set(
          [quote.createdById, lead.assignedToId, lead.createdById]
            .filter(Boolean)
            .map(idVal => String(idVal?._id || idVal))
        ));
        notifyEvent(NOTIFICATION_TYPE.QUOTATION_ACCEPTED, {
          roles: targetRoles,
          recipients: recipientIds,
          branchId: lead.branchId,
          excludeUserId: userId ? String(userId) : null,
          leadId: lead._id.toString(),
          quoteId: quote._id.toString(),
          quoteNumber: quote.quoteNumber,
          leadLabel: lead.name || lead.company,
          actorName: userName
        });
      } else {
        await recordActivity({
          leadId: lead._id,
          type: 'QUOTATION',
          title: `Quotation Status: ${status}`,
          description: `Quotation ${quote.quoteNumber} status set to '${status}' by ${userName}.`,
          user
        });
      }

      await lead.save();
    }
  } else if (quote.createdById && (!userId || String(quote.createdById) !== String(userId))) {
    const standaloneEvent =
      status === 'Approved'
        ? NOTIFICATION_TYPE.QUOTATION_APPROVED
        : status === 'Rejected'
        ? NOTIFICATION_TYPE.QUOTATION_REJECTED
        : status === 'Sent'
        ? NOTIFICATION_TYPE.QUOTATION_SENT
        : status === 'Accepted'
        ? NOTIFICATION_TYPE.QUOTATION_ACCEPTED
        : null;
    if (standaloneEvent) {
      notifyEvent(standaloneEvent, {
        roles: targetRoles,
        recipients: [quote.createdById.toString()],
        branchId: quote.branchId || null,
        excludeUserId: userId ? String(userId) : null,
        userId: quote.createdById.toString(),
        quoteId: quote._id.toString(),
        quoteNumber: quote.quoteNumber,
        leadLabel: quote.quoteNumber || 'Quotation',
        actorName: userName,
        reason
      });
    }
  }

  const leadIdStr = quote.leadId ? String(quote.leadId._id || quote.leadId) : null;
  if (leadIdStr) {
    await quote.populate('leadId', 'name company phone email branchId');
  }

  if (io) {
    io.emit('quotation:status_changed', {
      quote,
      action: status.toLowerCase(),
      by: userName,
      byUserId: userId ? String(userId) : null,
      reason,
      leadId: leadIdStr
    });
    io.emit('quotation:updated', quote);
    console.log(`⚡ [Realtime][Quotation] quotation:status_changed emitted | quote=${quote.quoteNumber} status=${status} by=${userName}`);

    if (status === 'Accepted' && leadIdStr) {
      io.emit('lead:stage_changed', {
        id: leadIdStr,
        leadId: leadIdStr,
        stage: 'Won',
        status: 'Converted',
        by: userName
      });
      io.emit('lead:updated', { _id: quote.leadId, id: quote.leadId.toString(), stage: 'Won', status: 'Converted' });
    }
  }

  return {
    _id: quote._id.toString(),
    quoteNumber: quote.quoteNumber,
    status: quote.status,
    approvalStatus: quote.approvalStatus,
    approvedBy: quote.approvedBy,
    approvedAt: quote.approvedAt,
    rejectionReason: quote.rejectionReason,
    createdById: quote.createdById ? quote.createdById.toString() : null,
    leadId: quote.leadId ? quote.leadId.toString() : null
  };
};

export const changeQuotationStatus = async (id, status, reason, user = null, leadId = null) => {
  return await updateQuotationStatus(id, { status, reason, leadId }, user);
};

export const removeQuotation = async (id, user = null) => {
  const quote = await Quotation.findById(id);
  if (!quote) {
    const error = new Error('Quotation not found');
    error.statusCode = 404;
    throw error;
  }

  if (isDraftStatus(quote.status) && !isQuoteCreator(quote, user)) {
    const error = new Error('Access denied: Draft quotations can only be deleted by their creator.');
    error.statusCode = 403;
    throw error;
  }

  await Quotation.findByIdAndDelete(id);
  return { _id: id, message: 'Quotation deleted successfully' };
};

export const emailQuotationToClient = async (id, { to, cc, subject, message, pdfBase64, pdfFilename } = {}, user = null) => {
  const quote = await fetchQuotationById(id, user);
  const recipient = String(to || quote.leadId?.email || quote.customerId?.email || '').trim();
  if (!recipient) {
    const error = new Error('Recipient email address is required');
    error.statusCode = 400;
    throw error;
  }

  const customerName = quote.leadId?.name || quote.customerId?.name || 'Client';
  const companyName = quote.leadId?.company || quote.customerId?.companyName || quote.customerId?.name || customerName;
  const branchName = quote.branchId?.name || '';
  const branchAddress = [quote.branchId?.address, quote.branchId?.city, quote.branchId?.state].filter(Boolean).join(', ');
  const validDays = Number(quote.validityDays) || 7;
  const validUntilDate = new Date((new Date(quote.createdAt || Date.now()).getTime() || Date.now()) + validDays * 86400000);
  const validUntil = validUntilDate.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const preparedByName = quote.createdById?.name || quote.createdBy || user?.name || 'Sales Team';
  const clientBaseUrl = String(process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0].trim();
  const downloadUrl = `${clientBaseUrl}/quotations/${quote._id}?download=1`;

  const result = await sendQuotationEmail({
    toEmail: recipient,
    cc,
    subject,
    message,
    quoteNumber: quote.quoteNumber,
    customerName,
    companyName,
    branchName,
    branchAddress,
    validUntil,
    preparedByName,
    downloadUrl,
    subtotal: quote.subtotal,
    discountTotal: quote.discountTotal,
    gstPercent: quote.gstPercent ?? 18,
    gstAmount: Number(quote.gstAmount) || ((Number(quote.cgst) || 0) + (Number(quote.sgst) || 0) + (Number(quote.igst) || 0)),
    grandTotal: quote.grandTotal,
    items: quote.items || [],
    pdfBase64,
    pdfFilename
  });

  return {
    sentTo: recipient,
    quoteNumber: quote.quoteNumber,
    simulated: Boolean(result?.simulated),
    sentBy: user?.name || 'Sales Executive'
  };
};
