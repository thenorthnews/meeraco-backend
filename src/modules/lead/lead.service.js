import mongoose from 'mongoose';
import { Lead, User, Branch, Customer, LeadActivity, Quotation, Product, FollowUp } from '../../models/index.js';
import logger from '../../helpers/logger.js';
import { getIO, emitCustomerCreated, emitCustomerUpdated } from '../../socket/socket.js';
import { notifyEvent, NOTIFICATION_TYPE } from '../notification/notification.service.js';
import { generateCustomerNumber } from '../customer/customer.service.js';
import { isAdminUser, fetchMyBranches } from '../branch/branch.service.js';
import { getIstDateBoundaries } from '../followUp/followUp.helper.js';

const toValidObjectId = id => {
  if (!id) return null;
  const str = String(id?._id || id?.id || id).trim();
  return /^[0-9a-fA-F]{24}$/.test(str) ? new mongoose.Types.ObjectId(str) : null;
};

const isDraftQuoteStatus = status => /^\s*draft\s*$/i.test(String(status || '').trim());

const resolveVisibleQuotationMapForLeads = async (leadIds, user) => {
  const map = new Map();
  const validLeadIds = (leadIds || []).map(toValidObjectId).filter(Boolean);
  if (validLeadIds.length === 0) return map;

  const userObjId = toValidObjectId(user?._id || user?.id || user?.userId);
  const query = {
    leadId: { $in: validLeadIds },
    isSuperseded: { $ne: true },
    $or: [{ regeneratedToId: null }, { regeneratedToId: { $exists: false } }]
  };
  if (userObjId) {
    query.$and = [
      {
        $or: [
          { status: { $not: /^\s*draft\s*$/i } },
          { status: /^\s*draft\s*$/i, createdById: userObjId }
        ]
      }
    ];
  } else {
    query.status = { $not: /^\s*draft\s*$/i };
  }

  const docs = await Quotation.find(query)
    .select('_id leadId quoteNumber status approvalStatus grandTotal subtotal createdById approvedAt approvedBy approvedById rejectedAt rejectedBy rejectionReason updatedAt createdAt')
    .sort({ updatedAt: -1, createdAt: -1 })
    .lean();

  for (const q of docs) {
    const lid = q.leadId ? q.leadId.toString() : '';
    if (!lid || map.has(lid)) continue;
    map.set(lid, q);
  }
  return map;
};

/**
 * Standard Lead Response Formatter (Single source of truth)
 * Eliminates duplicate keys: no _id vs id, no branch vs branchName, no createdBy vs createdByName,
 * no assignedTo vs assignedToName, no ownerId vs assignedToId, no activity vs activities.
 */
export const formatLeadResponse = (l, extra = {}) => {
  if (!l) return null;

  const id = (l._id || l.id).toString();

  const assignedToId = l.assignedToId?._id
    ? l.assignedToId._id.toString()
    : (l.assignedToId ? l.assignedToId.toString() : null);
  const assignedTo = l.assignedTo || l.assignedToName || l.assignedToId?.name || 'Unassigned';

  const assignedById = l.assignedById?._id
    ? l.assignedById._id.toString()
    : (l.assignedById ? l.assignedById.toString() : null);
  const assignedBy =
    (typeof l.assignedBy === 'object' ? (l.assignedBy?.name || l.assignedBy?.fullName) : l.assignedBy) ||
    l.assignedByName ||
    l.assignedById?.name ||
    l.createdById?.name ||
    '—';

  const createdById = l.createdById?._id
    ? l.createdById._id.toString()
    : (l.createdById ? l.createdById.toString() : null);
  const createdBy = l.createdBy || l.createdByName || l.createdById?.name || 'System';

  const branchId = l.branchId?._id
    ? l.branchId._id.toString()
    : (l.branchId ? l.branchId.toString() : null);
  const branch = l.branch || l.branchName || l.branchId?.name || '—';

  const rawProductId = l.productId?._id
    ? l.productId._id.toString()
    : (l.productId ? l.productId.toString() : null);
  const effectiveProductId = extra.productId !== undefined ? extra.productId : rawProductId;

  const rawQObj = l.quotationId && typeof l.quotationId === 'object' && l.quotationId._id ? l.quotationId : null;
  let qObj = extra.hasResolvedQuotationMap ? (extra.visibleQuotation || null) : rawQObj;

  if (!extra.hasResolvedQuotationMap && qObj && isDraftQuoteStatus(qObj.status) && extra.currentUserId) {
    const qCreator = String(qObj.createdById?._id || qObj.createdById || '');
    if (!qCreator || qCreator !== String(extra.currentUserId)) {
      qObj = null;
    }
  }

  const qIdStr = extra.hasResolvedQuotationMap
    ? (qObj?._id ? qObj._id.toString() : null)
    : (qObj ? qObj._id.toString() : (l.quotationId && !isDraftQuoteStatus(l.quotationStatus) ? (l.quotationId._id || l.quotationId).toString() : null));

  const quotationStatus = extra.quotationStatus !== undefined
    ? extra.quotationStatus
    : (extra.hasResolvedQuotationMap
        ? (qObj?.status || 'None')
        : (qObj?.status || (l.quotationStatus && !isDraftQuoteStatus(l.quotationStatus) ? l.quotationStatus : 'None')));

  const quotationNumber = extra.quotationNumber !== undefined
    ? extra.quotationNumber
    : (extra.hasResolvedQuotationMap
        ? (qObj?.quoteNumber || null)
        : (qObj?.quoteNumber || (l.quotationNumber && !isDraftQuoteStatus(l.quotationStatus) ? l.quotationNumber : null)));

  const quotationCreatedById = qObj?.createdById
    ? (qObj.createdById._id || qObj.createdById).toString()
    : null;
  const quotationGrandTotal = qObj?.grandTotal != null ? Number(qObj.grandTotal) : null;

  const quotationApprovedAt = qObj?.approvedAt ? new Date(qObj.approvedAt).toISOString() : (l.quotationApprovedAt ? new Date(l.quotationApprovedAt).toISOString() : null);
  const quotationApprovedBy = qObj?.approvedBy || l.quotationApprovedBy || null;
  const quotationApprovedById = qObj?.approvedById ? (qObj.approvedById._id || qObj.approvedById).toString() : (l.quotationApprovedById ? (l.quotationApprovedById._id || l.quotationApprovedById).toString() : null);
  const quotationRejectedAt = qObj?.rejectedAt ? new Date(qObj.rejectedAt).toISOString() : (l.quotationRejectedAt ? new Date(l.quotationRejectedAt).toISOString() : null);
  const quotationRejectedBy = qObj?.rejectedBy || l.quotationRejectedBy || null;
  const quotationRejectionReason = qObj?.rejectionReason || l.quotationRejectionReason || null;

  const populatedProduct = l.productId && typeof l.productId === 'object' && l.productId._id
    ? {
        _id: l.productId._id.toString(),
        id: l.productId._id.toString(),
        name: l.productId.name || '',
        kva: l.productId.kva ?? null,
        code: l.productId.code || '',
        price: l.productId.price ?? l.productId.basePrice ?? 0,
        basePrice: l.productId.basePrice ?? l.productId.price ?? 0
      }
    : null;
  const latestNote = Array.isArray(l.notes) && l.notes.length > 0
    ? (l.notes[l.notes.length - 1]?.text || '')
    : (typeof l.notes === 'string' ? l.notes : '');

  return {
    _id: id,
    leadNumber: l.leadNumber || '',
    name: l.name || l.contactName || 'Unnamed Contact',
    company: l.company || '',
    phone: l.phone || '',
    email: l.email || '',
    gstin: l.gstin || l.customerId?.gstin || '',
    stage: l.stage || 'New',
    status: l.status || 'Active',
    priority: l.priority || 'Warm',
    source: l.source || 'Direct',
    productId: effectiveProductId,
    product: populatedProduct,
    kva: l.kva ?? (l.productId?.kva ?? null),
    quantity: l.quantity || 1,
    value: l.estimatedValue || 0,
    estimatedValue: l.estimatedValue || 0,
    expectedClose: l.expectedClose ? new Date(l.expectedClose).toISOString() : null,
    state: l.state || '',
    district: l.district || '',
    city: l.city || '',
    pincode: l.pincode || '',
    siteLocation: l.siteLocation || '',
    notes: Array.isArray(l.notes) ? l.notes : [],
    latestNote,
    assignedToId,
    assignedTo,
    assignedById,
    assignedBy,
    createdById,
    createdBy,
    branchId,
    branch,
    lossReason: l.lossReason || null,
    contactedReason: l.contactedReason || null,
    customerId: l.customerId ? (l.customerId._id || l.customerId).toString() : null,
    quotationStatus,
    quotationNumber,
    quotationId: qIdStr,
    quotationCreatedById,
    quotationGrandTotal,
    quotationApprovedAt,
    quotationApprovedBy,
    quotationApprovedById,
    quotationRejectedAt,
    quotationRejectedBy,
    quotationRejectionReason,
    stageHistory: Array.isArray(l.stageHistory) ? l.stageHistory : [],
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    ...extra
  };
};

/**
 * Intelligent Branch Resolver for Leads
 */
export const resolveBranchInfo = (l, allBranchesList = []) => {
  let resolvedBranchName = l.branchId?.name || '';
  let resolvedBranchId = l.branchId?._id ? l.branchId._id.toString() : (l.branchId ? l.branchId.toString() : null);

  // Fallback 1: Assigned salesperson's branch
  if (!resolvedBranchName && l.assignedToId?.branchId) {
    const bObj = allBranchesList.find(b => String(b._id) === String(l.assignedToId.branchId._id || l.assignedToId.branchId));
    if (bObj) {
      resolvedBranchName = bObj.name;
      resolvedBranchId = bObj._id.toString();
    }
  }
  // Fallback 2: Creator user's branch
  if (!resolvedBranchName && l.createdById?.branchId) {
    const bObj = allBranchesList.find(b => String(b._id) === String(l.createdById.branchId._id || l.createdById.branchId));
    if (bObj) {
      resolvedBranchName = bObj.name;
      resolvedBranchId = bObj._id.toString();
    }
  }
  // Fallback 3: District / State mapping
  if (!resolvedBranchName && (l.district || l.state)) {
    const dMatch = allBranchesList.find(b =>
      (b.districts && (b.districts.includes(l.district) || b.districts.some(d => String(d).toLowerCase() === String(l.district || '').toLowerCase()))) ||
      (b.states && (b.states.includes(l.state) || b.states.some(s => String(s).toLowerCase() === String(l.state || '').toLowerCase())))
    );
    if (dMatch) {
      resolvedBranchName = dMatch.name;
      resolvedBranchId = dMatch._id.toString();
    }
  }
  // Fallback 4: Single branch company fallback
  if (!resolvedBranchName && allBranchesList.length === 1) {
    resolvedBranchName = allBranchesList[0].name;
    resolvedBranchId = allBranchesList[0]._id.toString();
  }

  return { branchId: resolvedBranchId, branch: resolvedBranchName || '—' };
};

export const recordActivity = async ({
  leadId,
  followUpId = null,
  type,
  title,
  description = '',
  followType = null,
  followUpAt = null,
  followNotes = '',
  outcome = '',
  status = '',
  user
}) => {
  try {
    const rawId = user?._id || user?.id;
    const userObjId = toValidObjectId(rawId);
    const cleanNotes = (followNotes || description || '').trim();
    const act = await LeadActivity.create({
      leadId,
      followUpId: toValidObjectId(followUpId),
      type,
      title,
      description: cleanNotes,
      followType,
      followUpAt: followUpAt ? new Date(followUpAt) : null,
      followNotes: cleanNotes,
      outcome: (outcome || '').trim(),
      status: (status || '').trim(),
      performedBy: user?.name || 'System',
      performedById: userObjId
    });
    try {
      getIO()?.emit('lead:updated', { leadId: String(leadId) });
    } catch {}
    return act;
  } catch (err) {
    logger.error('Failed to insert LeadActivity record:', err);
  }
};

export const fetchLeadActivities = async (leadId, { page = 1, limit = 5, filter } = {}) => {
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Number(limit) || 5);
  const skip = (pageNum - 1) * limitNum;

  const validLeadId = toValidObjectId(leadId);
  if (!validLeadId) {
    return { items: [], total: 0, page: pageNum, limit: limitNum, totalPages: 1 };
  }

  // 1. One-time auto backfill for existing leads that might not have activities recorded in LeadActivity yet
  const existingCount = await LeadActivity.countDocuments({ leadId: validLeadId });
  if (existingCount === 0) {
    const [leadDoc, quotes] = await Promise.all([
      Lead.findById(validLeadId).lean(),
      Quotation.find({ leadId: validLeadId, status: { $not: /^\s*draft\s*$/i } }).lean()
    ]);
    if (leadDoc) {
      const backfill = [];
      backfill.push({
        leadId: validLeadId,
        type: 'CREATED',
        title: 'Lead Created',
        description: `Lead created for ${leadDoc.company || leadDoc.name || 'Client'}`,
        performedBy: leadDoc.createdBy || 'System',
        createdAt: leadDoc.createdAt || new Date()
      });
      (leadDoc.notes || []).forEach(n => {
        backfill.push({
          leadId: validLeadId,
          type: 'NOTE_ADDED',
          title: 'Note Added',
          description: typeof n === 'string' ? n : (n.text || ''),
          performedBy: n.by || 'User',
          createdAt: n.at || n.createdAt || new Date()
        });
      });
      (leadDoc.stageHistory || []).forEach(sh => {
        backfill.push({
          leadId: validLeadId,
          type: 'STAGE_CHANGE',
          title: `Stage Changed to ${sh.stage}`,
          description: `Stage moved to ${sh.stage}`,
          performedBy: sh.by || 'System',
          createdAt: sh.at || sh.createdAt || new Date()
        });
      });
      (quotes || []).forEach(q => {
        backfill.push({
          leadId: validLeadId,
          type: 'QUOTATION',
          title: `Quotation #${q.quoteNumber || q.number || ''}`,
          description: `Quotation status: ${q.status || 'Draft'} · Total: ₹${q.grandTotal || 0}`,
          performedBy: q.approvedBy || q.createdBy || 'Sales Executive',
          createdAt: q.createdAt || new Date()
        });
      });
      if (backfill.length > 0) {
        await LeadActivity.insertMany(backfill).catch(() => {});
      }
    }
  }


  // 2. Synchronize follow-up records into LeadActivity without creating duplicate entries
  try {
    const leadFollowUps = await FollowUp.find({ leadId: validLeadId }).populate('createdById', 'name').lean();
    if (leadFollowUps && leadFollowUps.length > 0) {
      const existingFollowActivities = await LeadActivity.find({
        leadId: validLeadId,
        type: { $in: ['FOLLOW_UP', 'FOLLOW_UP_ADDED', 'FOLLOW_UP_COMPLETED'] }
      }).select('_id title followUpId followUpAt description performedBy createdAt').lean();

      // Clean up legacy duplicate "By System" activities if a user-performed activity already exists
      const systemActs = existingFollowActivities.filter(a => a.performedBy === 'System');
      const userActs = existingFollowActivities.filter(a => a.performedBy !== 'System');
      const dupIdsToDelete = [];
      systemActs.forEach(sa => {
        const isDup = userActs.some(ua =>
          ua.title === sa.title &&
          (
            (ua.followUpAt && sa.followUpAt && Math.abs(new Date(ua.followUpAt) - new Date(sa.followUpAt)) < 60000) ||
            (ua.description && sa.description && ua.description.trim() === sa.description.trim())
          )
        );
        if (isDup) {
          dupIdsToDelete.push(sa._id);
        }
      });
      if (dupIdsToDelete.length > 0) {
        await LeadActivity.deleteMany({ _id: { $in: dupIdsToDelete } }).catch(() => {});
      }

      const existingFollowUpIds = new Set(
        existingFollowActivities.map(a => a.followUpId ? String(a.followUpId) : null).filter(Boolean)
      );
      const existingFollowUpTimes = new Set(
        existingFollowActivities.map(a => a.followUpAt ? new Date(a.followUpAt).getTime() : null).filter(Boolean)
      );

      const toInsert = [];
      leadFollowUps.forEach(f => {
        const fId = f._id.toString();
        const fTime = f.followUpAt ? new Date(f.followUpAt).getTime() : null;

        // Skip if this follow-up already has an activity entry!
        if (existingFollowUpIds.has(fId) || (fTime && existingFollowUpTimes.has(fTime))) {
          return;
        }

        const scheduledTitle = f.type || 'Call';
        const rawNote = (f.followNotes || f.notes || '').trim();
        const fCreatorId = f.createdById?._id ? f.createdById._id : (f.createdById || null);
        const fCreatorName = f.createdById?.name || 'User';

        toInsert.push({
          leadId: validLeadId,
          followUpId: f._id,
          type: 'FOLLOW_UP',
          title: scheduledTitle,
          description: rawNote,
          followType: f.type || 'Call',
          followUpAt: f.followUpAt ? new Date(f.followUpAt) : null,
          followNotes: rawNote,
          status: f.status || 'Pending',
          performedBy: fCreatorName,
          performedById: fCreatorId,
          createdAt: f.createdAt || new Date()
        });
      });

      if (toInsert.length > 0) {
        await LeadActivity.insertMany(toInsert);
      }
    }
  } catch (syncErr) {
    logger.warn('Follow-up activity sync note:', syncErr.message);
  }

  const query = { leadId: validLeadId };

  // Filter support: 'all' | 'notes' | 'followups' | 'quotations'
  if (filter && filter !== 'all') {
    const f = filter.toLowerCase();
    if (f === 'notes' || f === 'note') {
      query.$or = [
        { type: { $in: ['NOTE_ADDED', 'NOTE'] } },
        { title: /note/i },
        { description: /note/i }
      ];
    } else if (f === 'followups' || f === 'followup' || f === 'follow_up') {
      query.$or = [
        { type: { $in: ['FOLLOW_UP', 'FOLLOW_UP_ADDED', 'FOLLOW_UP_COMPLETED', 'CALL', 'VISIT', 'MEETING', 'EMAIL'] } },
        { title: /follow/i },
        { description: /follow/i }
      ];
    } else if (f === 'quotations' || f === 'quotation' || f === 'quotes') {
      query.$or = [
        { type: 'QUOTATION' },
        { title: /quotation/i },
        { description: /quotation/i }
      ];
    }
  }

  const [total, rawItems, allUsers] = await Promise.all([
    LeadActivity.countDocuments(query),
    LeadActivity.find(query)
      .populate('performedById', 'name email mobile')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    User.find({}).select('_id name email').lean()
  ]);

  const userMapByName = new Map();
  allUsers.forEach(u => {
    if (u.name) userMapByName.set(u.name.trim().toLowerCase(), u._id.toString());
  });

  const items = rawItems.map(a => {
    let cleanNotes = (a.followNotes || '').trim();
    let cleanDesc = (a.description || '').trim();

    // Clean legacy description if it has "Notes: xxx (Scheduled for: ...)"
    if (cleanDesc.includes('Notes:') && cleanDesc.includes('(Scheduled for:')) {
      const match = cleanDesc.match(/Notes:\s*([^(]+?)(?:\s*\(Scheduled for:|$)/i);
      if (match) {
        cleanNotes = match[1].trim();
        cleanDesc = cleanNotes;
      }
    } else if (!cleanNotes && cleanDesc) {
      cleanNotes = cleanDesc;
    }

    const isFollowUp = (a.type || '').toUpperCase().includes('FOLLOW');
    const followType = a.followType || (a.title && a.title.includes(':') ? a.title.split(':')[1].trim() : (isFollowUp ? (a.title || 'Call') : null));
    const displayTitle = isFollowUp ? (followType || a.title || 'Call') : a.title;

    const perfName = a.performedById?.name || a.performedBy || 'System';
    let resolvedPerformedById = a.performedById?._id
      ? a.performedById._id.toString()
      : (a.performedById ? a.performedById.toString() : null);

    if (!resolvedPerformedById && perfName && perfName !== 'System') {
      resolvedPerformedById = userMapByName.get(perfName.trim().toLowerCase()) || null;
    }

    return {
      _id: a._id.toString(),
      type: a.type,
      title: displayTitle,
      description: cleanDesc,
      followUpAt: a.followUpAt ? new Date(a.followUpAt).toISOString() : null,
      status: a.status || 'Pending',
      performedBy: perfName,
      by: perfName,
      performedById: resolvedPerformedById,
      createdAt: a.createdAt
    };
  });

  return {
    items,
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum) || 1
  };
};

const escapeRegex = str => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const populateLookupLead = query =>
  query
    .populate('productId', 'name kva code price basePrice')
    .populate('assignedToId', 'name email mobile branchId roleId')
    .populate('assignedById', 'name email mobile branchId roleId')
    .populate('createdById', 'name email mobile branchId roleId')
    .populate('branchId', 'name code address city state districts states')
    .populate('customerId', 'name companyName customerNumber email phone mobile address billingAddress siteAddresses gstin city state district pincode contacts')
    .sort({ updatedAt: -1, createdAt: -1 })
    .lean();

const buildContactLookupRecord = ({ matchedLead, matchedCustomer, allBranchesList, user, digits = '' }) => {
  if (!matchedLead && !matchedCustomer) {
    return null;
  }

  let formattedLead = null;
  if (matchedLead) {
    const { branchId: resolvedBranchId, branch: resolvedBranchName } = resolveBranchInfo(matchedLead, allBranchesList);
    formattedLead = formatLeadResponse(matchedLead, {
      branchId: resolvedBranchId,
      branch: resolvedBranchName,
      currentUserId: toValidObjectId(user?._id || user?.id || user?.userId)?.toString() || null
    });
  }

  const primaryContact =
    (digits && matchedCustomer?.contacts?.find(ct => String(ct?.mobile || ct?.phone || '').replace(/\D/g, '').slice(-10) === digits)) ||
    matchedCustomer?.contacts?.find(ct => ct?.primary) ||
    matchedCustomer?.contacts?.[0] ||
    null;

  const custBranchId = matchedCustomer?.branchId?._id
    ? matchedCustomer.branchId._id.toString()
    : (matchedCustomer?.branchId ? matchedCustomer.branchId.toString() : null);
  const custBranchName = matchedCustomer?.branchId?.name || '';

  const resolvedPhone =
    digits ||
    String(
      primaryContact?.mobile ||
      primaryContact?.phone ||
      matchedCustomer?.mobile ||
      matchedCustomer?.phone ||
      formattedLead?.phone ||
      ''
    )
      .replace(/\D/g, '')
      .slice(-10);

  return {
    phone: resolvedPhone,
    isCustomer: Boolean(matchedCustomer),
    leadId: formattedLead?._id || null,
    customerId: matchedCustomer?._id ? matchedCustomer._id.toString() : (formattedLead?.customerId || null),
    company: matchedCustomer?.companyName || matchedCustomer?.name || formattedLead?.company || '',
    name: primaryContact?.name || formattedLead?.name || matchedCustomer?.name || '',
    designation: primaryContact?.designation || primaryContact?.role || '',
    email: primaryContact?.email || matchedCustomer?.email || formattedLead?.email || '',
    gstin: matchedCustomer?.gstin || formattedLead?.gstin || '',
    state: formattedLead?.state || matchedCustomer?.state || '',
    district: formattedLead?.district || matchedCustomer?.district || '',
    city: formattedLead?.city || matchedCustomer?.city || '',
    pincode: formattedLead?.pincode || matchedCustomer?.pincode || '',
    siteLocation:
      formattedLead?.siteLocation ||
      matchedCustomer?.siteAddresses?.[0] ||
      matchedCustomer?.billingAddress ||
      matchedCustomer?.address ||
      '',
    branchId: formattedLead?.branchId || custBranchId || null,
    branch: formattedLead?.branch && formattedLead.branch !== '—' ? formattedLead.branch : (custBranchName || ''),
    productId: formattedLead?.productId || null,
    product: formattedLead?.product || null,
    kva: formattedLead?.kva ?? null,
    quantity: formattedLead?.quantity || 1,
    estimatedValue: formattedLead?.estimatedValue || 0,
    value: formattedLead?.value || formattedLead?.estimatedValue || 0,
    assignedToId: formattedLead?.assignedToId || null,
    assignedTo: formattedLead?.assignedTo || '',
    source: formattedLead?.source || '',
    priority: formattedLead?.priority || '',
    stage: formattedLead?.stage || '',
    notes: Array.isArray(formattedLead?.notes)
      ? (formattedLead.notes[formattedLead.notes.length - 1]?.text || '')
      : (typeof formattedLead?.notes === 'string' ? formattedLead.notes : (formattedLead?.notes?.text || '')),
    lead: formattedLead
  };
};

export const lookupContactByPhone = async (rawPhone, user = null) => {
  const digits = String(rawPhone || '').replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) {
    return null;
  }
  const phoneRegex = new RegExp(`${digits}$`);

  const [matchedLead, matchedCustomer, allBranchesList] = await Promise.all([
    populateLookupLead(Lead.findOne({ isDeleted: { $ne: true }, phone: phoneRegex })),
    Customer.findOne({
      $or: [
        { phone: phoneRegex },
        { mobile: phoneRegex },
        { 'contacts.mobile': phoneRegex },
        { 'contacts.phone': phoneRegex }
      ]
    })
      .populate('branchId', 'name code address city state')
      .sort({ updatedAt: -1, createdAt: -1 })
      .lean(),
    Branch.find().select('name code districts states').lean()
  ]);

  return buildContactLookupRecord({ matchedLead, matchedCustomer, allBranchesList, user, digits });
};

/**
 * Look up the latest Lead or Customer matching an exact company name (case-insensitive).
 */
export const lookupContactByCompany = async (rawCompany, user = null) => {
  const trimmed = String(rawCompany || '').trim();
  if (trimmed.length < 2) {
    return null;
  }
  const exactRegex = new Reg
  




  
  const [matchedLead, matchedCustomer, allBranchesList] = await Promise.all([
    populateLookupLead(Lead.findOne({ isDeleted: { $ne: true }, company: exactRegex })),
    Customer.findOne({
      $or: [
        { companyName: exactRegex },
        { name: exactRegex }
      ]
    })
      .populate('branchId', 'name code address city state')
      .sort({ updatedAt: -1, createdAt: -1 })
      .lean(),
    Branch.find().select('name code districts states').lean()
  ]);

  return buildContactLookupRecord({ matchedLead, matchedCustomer, allBranchesList, user });
};

/**
 * Search distinct company names across all non-deleted Leads (any stage) and Customers.
 */
export const searchCompanySuggestions = async (rawQuery = '', limit = 15) => {
  const trimmed = String(rawQuery || '').trim();
  const maxItems = Math.max(1, Math.min(30, Number(limit) || 15));
  const searchRegex = trimmed ? new RegExp(escapeRegex(trimmed), 'i') : null;

  const leadFilter = {
    isDeleted: { $ne: true },
    company: searchRegex ? searchRegex : { $exists: true, $nin: ['', null] }
  };
  const customerFilter = searchRegex
    ? { $or: [{ companyName: searchRegex }, { name: searchRegex }] }
    : {};

  const [leads, customers] = await Promise.all([
    Lead.find(leadFilter)
      .select('company customerId stage updatedAt createdAt')
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(50)
      .lean(),
    Customer.find(customerFilter)
      .select('_id name companyName updatedAt createdAt')
      .sort({ updatedAt: -1, createdAt: -1 })
      .limit(50)
      .lean()
  ]);

  const seen = new Map();
  const upsert = (rawName, { customerId = null, stage = '', isCustomer = false, ts = 0 }) => {
    const name = String(rawName || '').trim();
    if (!name) return;
    const key = name.toLowerCase();
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, { name, customerId: customerId ? String(customerId) : null, stage, isCustomer, ts });
      return;
    }
    seen.set(key, {
      name: prev.name,
      customerId: prev.customerId || (customerId ? String(customerId) : null),
      stage: prev.stage || stage,
      isCustomer: prev.isCustomer || isCustomer,
      ts: Math.max(prev.ts, ts)
    });
  };

  customers.forEach(c => {
    upsert(c.companyName || c.name, {
      customerId: c._id,
      isCustomer: true,
      ts: new Date(c.updatedAt || c.createdAt || 0).getTime() || 0
    });
  });

  leads.forEach(l => {
    upsert(l.company, {
      customerId: l.customerId || null,
      stage: l.stage || '',
      isCustomer: Boolean(l.customerId),
      ts: new Date(l.updatedAt || l.createdAt || 0).getTime() || 0
    });
  });

  return Array.from(seen.values())
    .sort((a, b) => b.ts - a.ts || a.name.localeCompare(b.name))
    .slice(0, maxItems);
};

export const generateLeadNumber = async () => {
  let num = (await Lead.countDocuments()) + 1;
  while (await Lead.exists({ leadNumber: `L-${num}` })) {
    num++;
  }
  return `L-${num}`;
};

export const fetchLeads = async ({ stage, status, quotationStatus, source, priority, branchId, customerId, date, range, startDate, endDate, search, scope, page = 1, limit = 10, user }) => {
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Number(limit) || 10);
  const skip = (pageNum - 1) * limitNum;

  const baseQuery = { isDeleted: { $ne: true } };
  if (range) {
    const istRange = getIstDateBoundaries(range, { startDate, endDate });
    if (istRange?.start && istRange?.end) {
      baseQuery.createdAt = { $gte: istRange.start, $lte: istRange.end };
    }
  }

  // Customer filter
  if (customerId) {
    if (mongoose.Types.ObjectId.isValid(customerId)) {
      baseQuery.customerId = new mongoose.Types.ObjectId(customerId);
    } else {
      baseQuery.customerId = customerId;
    }
  }

  if (stage && stage !== 'All' && String(stage).includes(',')) {
    const stages = String(stage).split(',').map(s => s.trim()).filter(Boolean);
    if (stages.length > 0) {
      baseQuery.stage = { $in: stages };
    }
  }

  if (quotationStatus && quotationStatus !== 'All') {
    baseQuery.quotationStatus = new RegExp(`^${String(quotationStatus).trim()}$`, 'i');
  }

  // Source filter
  if (source && source !== 'All sources' && source !== 'All') {
    baseQuery.source = new RegExp(`^${source.trim()}$`, 'i');
  }

  // Priority filter
  if (priority && priority !== 'All priorities' && priority !== 'All') {
    baseQuery.priority = new RegExp(`^${priority.trim()}$`, 'i');
  }

  // Branch filter
  if (branchId && branchId !== 'All branches') {
    if (mongoose.Types.ObjectId.isValid(branchId)) {
      baseQuery.branchId = new mongoose.Types.ObjectId(branchId);
    } else {
      const bMatch = await Branch.findOne({ $or: [{ name: branchId }, { code: branchId }] });
      if (bMatch) baseQuery.branchId = bMatch._id;
    }
  }

  // Enforce assigned-branch scoping for Sales Executive & Sales Manager
  const leadRoleStr = String(user?.role?.name || user?.role || user?.roleId?.name || '').toLowerCase();
  const isLeadAdmin = leadRoleStr.includes('admin') || leadRoleStr.includes('super') || leadRoleStr.includes('owner');
  if (!isLeadAdmin && user) {
    const managedBranches = await Branch.find({
      $or: [
        { managerId: user._id },
        { headId: user._id },
        { managers: user._id }
      ]
    }).select('_id').lean();
    const rawAssigned = [
      ...managedBranches.map(b => String(b._id)),
      ...(Array.isArray(user.branches) ? user.branches.map(b => String(b?._id || b?.id || b)) : []),
      ...(Array.isArray(user.branchIds) ? user.branchIds.map(b => String(b?._id || b?.id || b)) : []),
      ...(user.branchId ? [String(user.branchId?._id || user.branchId)] : [])
    ].filter(id => mongoose.Types.ObjectId.isValid(id));
    const uniqueIds = [...new Set(rawAssigned)].map(id => new mongoose.Types.ObjectId(id));
    if (uniqueIds.length > 0) {
      if (baseQuery.branchId) {
        const reqStr = String(baseQuery.branchId);
        if (!uniqueIds.some(id => String(id) === reqStr)) {
          baseQuery.branchId = { $in: uniqueIds };
        }
      } else {
        baseQuery.branchId = { $in: uniqueIds };
      }
    }
  }


  // Single Date filter (matches entire day)
  if (date) {
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(date);
    end.setHours(23, 59, 59, 999);
    baseQuery.createdAt = { $gte: start, $lte: end };
  }

  const andClauses = [];

  // Search filter across multiple fields
  if (search && search.trim()) {
    const term = search.trim();
    andClauses.push({
      $or: [
        { name: { $regex: term, $options: 'i' } },
        { company: { $regex: term, $options: 'i' } },
        { leadNumber: { $regex: term, $options: 'i' } },
        { phone: { $regex: term, $options: 'i' } },
        { email: { $regex: term, $options: 'i' } }
      ]
    });
  }

  // Role Scope & Permissions Check (View Assigned vs View Other Leads)
  if (user) {
    const roleStr = String(
      (typeof user.role === 'string' ? user.role : user.role?.name || user.role?.code) ||
      user.roleName ||
      user.roleId?.name ||
      (typeof user.roleId === 'string' ? user.roleId : '') ||
      ''
    ).toLowerCase();

    const isTopAdmin = roleStr.includes('admin') || roleStr.includes('super');
    const isManager = roleStr.includes('manager');

    if (!isTopAdmin) {
      const currentUserId = user._id || user.id;
      const userBranchId = user.branchId?._id || (mongoose.Types.ObjectId.isValid(user.branchId) ? user.branchId : null);

      const userRole = user.roleId || {};
      const fromList = Array.isArray(userRole.permissionsList) ? userRole.permissionsList : [];
      const fromObj = (userRole.simplifiedPermissions && typeof userRole.simplifiedPermissions === 'object')
        ? Object.keys(userRole.simplifiedPermissions).filter(k => Boolean(userRole.simplifiedPermissions[k]))
        : [];
      const perms = Array.from(new Set([...fromList, ...fromObj]));

      const userObjId = mongoose.Types.ObjectId.isValid(currentUserId)
        ? new mongoose.Types.ObjectId(currentUserId)
        : currentUserId;
      const userStrId = String(currentUserId);

      const hasExplicitConfig = Boolean(
        userRole.simplifiedPermissions && typeof userRole.simplifiedPermissions === 'object' && Object.keys(userRole.simplifiedPermissions).length > 0
      ) || (Array.isArray(userRole.permissionsList) && userRole.permissionsList.length > 0);

      // Determine permissions (respecting dynamic toggles or role defaults)
      const canViewAssigned = hasExplicitConfig
        ? perms.includes('view_assigned_leads')
        : (isManager || roleStr.includes('executive'));

      const canViewAll = hasExplicitConfig
        ? perms.includes('view_all_leads')
        : isManager;

      // Find all team members reporting to this manager or in the same branch
      const teamMemberIds = [userObjId];
      if (isManager) {
        const teamQuery = {
          $or: [
            { managerId: userObjId },
            ...(userBranchId ? [{ branchId: userBranchId }] : [])
          ]
        };
        const teamUsers = await User.find(teamQuery).select('_id').lean();
        teamUsers.forEach(u => teamMemberIds.push(u._id));
      }

      const isMyLeadFilter = {
        $or: [
          { assignedToId: { $in: teamMemberIds } },
          { createdById: { $in: teamMemberIds } },
          { assignedById: { $in: teamMemberIds } },
          { ownerId: { $in: teamMemberIds } },
          ...(userBranchId ? [{ branchId: userBranchId }] : []),
          // CRITICAL: Won leads are ALWAYS visible to Sales Managers & Admins!
          ...(isManager ? [{ stage: /^(Won|Deal Won)$/i }, { status: 'Converted' }] : [])
        ]
      };

      const isOtherLeadFilter = {
        $and: [
          { assignedToId: { $nin: teamMemberIds } },
          { createdById: { $nin: teamMemberIds } }
        ]
      };

      if (canViewAssigned && canViewAll) {
      
      } else if (canViewAssigned && !canViewAll) {
        andClauses.push(isMyLeadFilter);
      } else if (!canViewAssigned && canViewAll) {
        andClauses.push(isOtherLeadFilter);
      } else {
        if (isManager) {
          andClauses.push({ $or: [{ stage: /^(Won|Deal Won)$/i }, { status: 'Converted' }] });
        } else {
          andClauses.push({ _id: new mongoose.Types.ObjectId() });
        }
      }
    }
  }

  if (user && String(scope || '').trim().toLowerCase() === 'my') {
    const currentUserId = user._id || user.id;
    const userObjId = mongoose.Types.ObjectId.isValid(currentUserId)
      ? new mongoose.Types.ObjectId(currentUserId)
      : currentUserId;
    andClauses.push({
      $or: [
        { assignedToId: userObjId },
        { createdById: userObjId },
        { ownerId: userObjId }
      ]
    });
  }

  if (andClauses.length > 0) {
    baseQuery.$and = andClauses;
  }

  // Strict "My" scope: only leads directly assigned to current user
  if (String(scope || '').toLowerCase() === 'my' && user?._id) {
    const myUserObjId = mongoose.Types.ObjectId.isValid(user._id)
      ? new mongoose.Types.ObjectId(user._id)
      : user._id;
    andClauses.push({ assignedToId: myUserObjId });
  }

  // Calculate counts across all stages based on baseQuery (scoped to user permissions and active common filters)
  const scopedLeadsForCounts = await Lead.find(baseQuery).select('stage status lossReason').lean();
  let newCount = 0;
  let contactedCount = 0;
  let qualifiedCount = 0;
  let negotiationCount = 0;
  let wonCount = 0;
  let lostCount = 0;
  let notQualifiedCount = 0;

  scopedLeadsForCounts.forEach(l => {
    const s = (l.stage || '').trim().toLowerCase();
    const st = (l.status || '').trim().toLowerCase();
    const lr = (l.lossReason || '').trim().toLowerCase();

    if (s.includes('not qualified') || s.includes('non qualified') || lr.includes('not qualified') || lr.includes('non qualified')) {
      notQualifiedCount++;
    } else if (s === 'won' || s === 'deal won') {
      wonCount++;
    } else if (s === 'lost' || s === 'deal lost') {
      lostCount++;
    } else if (s === 'new') {
      newCount++;
    } else if (s === 'contacted') {
      contactedCount++;
    } else if (s === 'qualified') {
      qualifiedCount++;
    } else if (s === 'negotiation') {
      negotiationCount++;
    } else {
      newCount++;
    }
  });

  const counts = {
    All: scopedLeadsForCounts.length,
    New: newCount,
    Contacted: contactedCount,
    Qualified: qualifiedCount,
    Negotiation: negotiationCount,
    Won: wonCount,
    Lost: lostCount,
    'Not Qualified': notQualifiedCount
  };

  // Build target query by applying stage / status filter to baseQuery
  const query = { ...baseQuery };
  const targetFilter = status || stage;
  if (targetFilter && targetFilter !== 'All') {
    const sLower = targetFilter.toLowerCase();
    if (sLower.includes('qualified') && (sLower.includes('not') || sLower.includes('non'))) {
      const notQualStageOr = [
        { stage: /^(Not Qualified|Non Qualified)$/i },
        { lossReason: /(not qualified|non qualified)/i }
      ];
      if (query.$and) {
        query.$and = [...query.$and, { $or: notQualStageOr }];
      } else {
        query.$or = notQualStageOr;
      }
    } else if (sLower === 'lost' || sLower === 'deal lost') {
      const lostFilter = { stage: /^(Lost|Deal Lost)$/i };
      if (query.$and) {
        query.$and = [...query.$and, lostFilter];
      } else {
        query.stage = lostFilter.stage;
      }
    } else if (sLower === 'won' || sLower === 'deal won') {
      const wonFilter = { stage: /^(Won|Deal Won)$/i };
      if (query.$and) {
        query.$and = [...query.$and, wonFilter];
      } else {
        query.stage = wonFilter.stage;
      }
    } else if (targetFilter.includes(',')) {
      const stages = targetFilter.split(',').map(s => s.trim()).filter(Boolean);
      const regexes = stages.map(s => {
        const sl = s.toLowerCase();
        if (sl === 'won' || sl === 'deal won') return /^(Won|Deal Won)$/i;
        if (sl === 'lost' || sl === 'deal lost') return /^(Lost|Deal Lost)$/i;
        return new RegExp(`^${s}$`, 'i');
      });
      const multiFilter = { stage: { $in: regexes } };
      if (query.$and) {
        query.$and = [...query.$and, multiFilter];
      } else {
        query.stage = multiFilter.stage;
      }
    } else {
      query.stage = new RegExp(`^${targetFilter.trim()}$`, 'i');
    }
  }



  const [total, rawLeads, allBranchesList, allProductsList] = await Promise.all([
    Lead.countDocuments(query),
    Lead.find(query)
      .select('-activity')
      .populate('productId', 'name kva code price basePrice engineMake alternatorMake')
      .populate('assignedToId', 'name email mobile branchId roleId')
      .populate('assignedById', 'name email mobile branchId roleId')
      .populate('createdById', 'name email mobile branchId roleId')
      .populate('branchId', 'name code districts states')
      .populate('customerId', 'name companyName customerNumber email phone mobile address billingAddress siteAddresses gstin city state district pincode contacts')
      .populate('quotationId')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    Branch.find().select('name code districts states').lean(),
    Product.find().select('_id name kva code price basePrice').lean()
  ]);

  const visibleQuotationMap = await resolveVisibleQuotationMapForLeads(rawLeads.map(l => l._id), user);
  const currentUserIdStr = toValidObjectId(user?._id || user?.id || user?.userId)?.toString() || null;

  const defaultOwnerName = 'Unassigned';

  const productKvaMap = new Map();
  allProductsList.forEach(p => {
    if (p.kva !== null && p.kva !== undefined) {
      productKvaMap.set(Number(p.kva), p._id.toString());
    }
  });
  const leads = rawLeads.map(l => {
    const resolvedAssignedTo = l.assignedToId?.name || defaultOwnerName;
    const resolvedAssignedBy = l.assignedById?.name || l.createdById?.name || '—';

    const { branchId: resolvedBranchId, branch: resolvedBranchName } = resolveBranchInfo(l, allBranchesList);

    if (!l.branchId && resolvedBranchId) {
      Lead.updateOne({ _id: l._id }, { $set: { branchId: resolvedBranchId } }).catch(() => {});
    }

    let resolvedProductId = l.productId?._id
      ? l.productId._id.toString()
      : (l.productId ? l.productId.toString() : null);

    if (!resolvedProductId && l.kva) {
      resolvedProductId = productKvaMap.get(Number(l.kva)) || null;
      if (resolvedProductId) {
        Lead.updateOne({ _id: l._id }, { $set: { productId: resolvedProductId } }).catch(() => {});
      }
    }

    const resolvedAssignedToId = l.assignedToId?._id
      ? l.assignedToId._id.toString()
      : (l.assignedToId ? l.assignedToId.toString() : null);

    const resolvedAssignedById = l.assignedById?._id
      ? l.assignedById._id.toString()
      : (l.assignedById ? l.assignedById.toString() : null);

    return formatLeadResponse(l, {
      productId: resolvedProductId,
      assignedToId: resolvedAssignedToId,
      assignedTo: resolvedAssignedTo,
      assignedById: resolvedAssignedById,
      assignedBy: resolvedAssignedBy,
      branchId: resolvedBranchId,
      branch: resolvedBranchName,
      hasResolvedQuotationMap: true,
      visibleQuotation: visibleQuotationMap.get(l._id.toString()) || null,
      currentUserId: currentUserIdStr
    });
  });

  return {
    leads,
    total,
    totalPages: Math.ceil(total / limitNum) || 1,
    page: pageNum,
    limit: limitNum,
    counts
  };
};

export const fetchLeadById = async (id, user) => {
  const lead = await Lead.findById(id)
    .populate('productId', 'name kva code price basePrice engineMake alternatorMake specs')
    .populate('assignedToId', 'name email mobile roleId')
    .populate('assignedById', 'name email mobile roleId')
    .populate('createdById', 'name email mobile roleId')
    .populate('branchId', 'name code')
    .populate('customerId', 'name companyName customerNumber')
    .populate('quotationId')
    .lean();

  if (!lead) {
    const error = new Error('Lead not found');
    error.statusCode = 404;
    throw error;
  }

  let resolvedProductId = lead.productId?._id
    ? lead.productId._id.toString()
    : (lead.productId ? lead.productId.toString() : null);

  if (!resolvedProductId && lead.kva) {
    const matchedProd = await Product.findOne({ kva: Number(lead.kva) }).select('_id').lean();
    if (matchedProd) {
      resolvedProductId = matchedProd._id.toString();
      Lead.updateOne({ _id: lead._id }, { $set: { productId: resolvedProductId } }).catch(() => {});
    }
  }

  const visibleQuotationMap = await resolveVisibleQuotationMapForLeads([lead._id], user);
  const currentUserIdStr = toValidObjectId(user?._id || user?.id || user?.userId)?.toString() || null;
  const defaultOwner = 'Unassigned';

  return formatLeadResponse(lead, {
    productId: resolvedProductId,
    assignedTo: lead.assignedToId?.name || defaultOwner,
    assignedBy: lead.assignedById?.name || lead.createdById?.name || '—',
    branch: lead.branchId?.name || '—',
    hasResolvedQuotationMap: true,
    visibleQuotation: visibleQuotationMap.get(lead._id.toString()) || null,
    currentUserId: currentUserIdStr
  });
};

export const createNewLead = async (data, user) => {
  const leadNumber = await generateLeadNumber();
  const authUserId = toValidObjectId(user?._id || user?.id);
  let userId = authUserId || toValidObjectId(data.createdById);
  if (!userId) {
    const adminUser = await User.findOne({ email: 'owner@meeraco.demo' }) || await User.findOne();
    if (adminUser) userId = adminUser._id;
  }
  const userName = user?.name || data.createdByName || data.createdBy || 'User';

  const assignedToId = toValidObjectId(data.assignedToId) || toValidObjectId(data.assignedTo) || userId;
  // Always attribute initial lead creation to the authenticated creator regardless of role
  const assignedById = authUserId || toValidObjectId(data.assignedById) || toValidObjectId(data.assignedBy) || userId;
  const contactName = data.name || data.contactPerson || 'Unnamed Lead';

  let assignedToName = 'Unassigned';
  if (assignedToId) {
    const target = await User.findById(assignedToId).select('name');
    if (target?.name) assignedToName = target.name;
  }
  let assignedByName = userName;
  if (assignedById) {
    const assigner = await User.findById(assignedById).select('name');
    if (assigner?.name) assignedByName = assigner.name;
  }

  const initialActivities = [{
    type: 'CREATED',
    text: `Lead created by ${assignedByName} · Assigned to ${assignedToName}`,
    by: assignedByName,
    userId: assignedById || userId || null,
    at: new Date()
  }];

  const initialNotes = data.notes?.trim() ? [{
    text: data.notes.trim(),
    by: userName,
    userId: userId || null,
    at: new Date()
  }] : [];

  const initialStageHistory = [{
    stage: data.stage || 'New',
    by: userName,
    at: new Date()
  }];

  let leadBranchId = toValidObjectId(data.branchId);
  if (!leadBranchId) {
    const targetDistrict = String(data.district || data.city || '').trim().toLowerCase();
    if (targetDistrict) {
      const allActiveBranches = await Branch.find({ active: { $ne: false } }).select('_id city cities areas').lean();
      const matchedBranch = allActiveBranches.find(b => {
        if (Array.isArray(b.cities) && b.cities.some(c => String(c).trim().toLowerCase() === targetDistrict)) return true;
        if (Array.isArray(b.areas) && b.areas.some(a => (a.districts || []).some(d => String(d).trim().toLowerCase() === targetDistrict))) return true;
        if (b.city && String(b.city).split(',').some(c => c.trim().toLowerCase() === targetDistrict)) return true;
        return false;
      });
      if (matchedBranch) leadBranchId = matchedBranch._id;
    }
  }
  if (leadBranchId && user && !isAdminUser(user)) {
    const allowedBranches = await fetchMyBranches(user);
    const allowedBranchIds = allowedBranches.map(b => String(b._id));
    if (allowedBranchIds.length > 0 && !allowedBranchIds.includes(leadBranchId.toString())) {
      const err = new Error('You can only create leads under your assigned branch(es).');
      err.statusCode = 403;
      throw err;
    }
  }
  if (!leadBranchId) {
    if (assignedToId) {
      const aUser = await User.findById(assignedToId).select('branchId').lean();
      if (aUser?.branchId) leadBranchId = aUser.branchId;
    }
    if (!leadBranchId && userId) {
      const cUser = await User.findById(userId).select('branchId').lean();
      if (cUser?.branchId) leadBranchId = cUser.branchId;
    }
    if (!leadBranchId && (data.district || data.state)) {
      const dBranch = await Branch.findOne({
        $or: [
          ...(data.district ? [
            { districts: data.district },
            { city: new RegExp(`^${data.district.trim()}$`, 'i') }
          ] : []),
          ...(data.state ? [
            { states: data.state },
            { state: new RegExp(`^${data.state.trim()}$`, 'i') }
          ] : [])
        ]
      }).select('_id').lean();
      if (dBranch?._id) leadBranchId = dBranch._id;
    }
    if (!leadBranchId) {
      const firstBranch = await Branch.findOne().select('_id').lean();
      if (firstBranch?._id) leadBranchId = firstBranch._id;
    }
  }

  let cleanProductId = null;
  const rawPid = data.productId?._id || data.productId?.id || data.productId;
  if (rawPid && /^[0-9a-fA-F]{24}$/.test(String(rawPid))) {
    cleanProductId = new mongoose.Types.ObjectId(String(rawPid));
  } else if (data.kva) {
    const prodMatch = await Product.findOne({ kva: Number(data.kva) });
    if (prodMatch) cleanProductId = prodMatch._id;
  }

  const lead = await Lead.create({
    leadNumber,
    name: contactName,
    company: data.company || data.companyName || '',
    phone: data.phone,
    email: data.email || '',
    city: data.city || '',
    state: data.state || '',
    district: data.district || '',
    pincode: data.pincode || '',
    siteLocation: data.siteLocation || data.address || '',
    source: data.source || 'Website',
    priority: data.priority || 'Warm',
    stage: data.stage || 'New',
    status: 'Active',
    active: true,
    productId: cleanProductId,
    kva: Number(data.kva) || null,
    quantity: Number(data.quantity) || 1,
    estimatedValue: Number(data.value || data.estimatedValue) || 0,
    expectedClose: data.expectedClose ? new Date(data.expectedClose) : null,
    branchId: leadBranchId,
    assignedToId,
    assignedById,
    createdById: userId,
    customerId: toValidObjectId(data.customerId) || null,
    notes: initialNotes,
    stageHistory: initialStageHistory,
    activity: initialActivities
  });

  // Write to separate LeadActivity collection/table
  await recordActivity({
    leadId: lead._id,
    type: 'CREATED',
    title: 'Lead Created',
    description: `Lead created by ${assignedByName} from ${lead.source || 'Website'} · Assigned to ${assignedToName}`,
    user
  });

  // Notify assigned sales executive and managers (only if assigned to someone else)
  const creatorId = (user?._id || user?.id)?.toString();
  const targetAssigneeId = assignedToId ? assignedToId.toString() : null;
  if (targetAssigneeId && targetAssigneeId !== creatorId) {
    notifyEvent(NOTIFICATION_TYPE.LEAD_ASSIGNED, {
      userId: targetAssigneeId,
      branchId: lead.branchId || null,
      leadId: lead._id.toString(),
      leadLabel: contactName,
      sourceOrCompany: lead.source || lead.company || 'Direct',
      actorId: creatorId,
      actorName: userName,
      sendPush: true
    }).catch(() => {});
  }
  notifyEvent(NOTIFICATION_TYPE.NEW_LEAD_CREATED, {
    branchId: lead.branchId,
    excludeUserId: creatorId,
    excludeUserIds: [creatorId, targetAssigneeId].filter(Boolean),
    leadId: lead._id.toString(),
    leadLabel: contactName,
    sourceOrCompany: lead.company || lead.source || 'Direct',
    actorId: creatorId,
    actorName: userName,
    assignedToName,
    sendPush: true
  }).catch(() => {});

  await lead.populate([
    { path: 'productId', select: 'name kva code price basePrice engineMake alternatorMake' },
    { path: 'assignedToId', select: 'name email mobile branchId roleId' },
    { path: 'assignedById', select: 'name email mobile branchId roleId' },
    { path: 'createdById', select: 'name email mobile branchId roleId' },
    { path: 'branchId', select: 'name code' }
  ]);

  const formattedLead = formatLeadResponse(lead, {
    assignedTo: assignedToName,
    assignedBy: assignedByName
  });

  const io = getIO();
  if (io) {
    io.emit('lead:created', formattedLead);
    console.log(`⚡ [Realtime][Lead] lead:created emitted | leadId=${lead._id} assignedTo=${targetAssigneeId || 'none'} by=${assignedByName}`);
  } else {
    console.warn(`⚠️ [Realtime][Lead] getIO() is null on lead:created | leadId=${lead._id}`);
  }

  return formattedLead;
};

const hasCreateEditLeadsPermission = user => {
  if (!user) return false;

  const userRole = user.roleId && typeof user.roleId === 'object' ? user.roleId : {};
  const hasSimplifiedObj =
    userRole.simplifiedPermissions &&
    typeof userRole.simplifiedPermissions === 'object' &&
    Object.keys(userRole.simplifiedPermissions).length > 0;
  const hasPermsList = Array.isArray(userRole.permissionsList);

  if (hasSimplifiedObj) {
    if (userRole.simplifiedPermissions.create_edit_leads === true || userRole.simplifiedPermissions.createEditLeads === true) {
      return true;
    }
    if (userRole.simplifiedPermissions.create_edit_leads === false || userRole.simplifiedPermissions.createEditLeads === false) {
      return false;
    }
  }
  if (hasPermsList) {
    return userRole.permissionsList.includes('create_edit_leads') || userRole.permissionsList.includes('createEditLeads');
  }

  const leadActions = userRole.permissions?.leads;
  if (Array.isArray(leadActions)) {
    return leadActions.includes('create') || leadActions.includes('edit');
  }

  const roleStr = String(
    (typeof user.role === 'string' ? user.role : user.role?.name || user.role?.code) ||
    user.roleName ||
    user.roleId?.name ||
    (typeof user.roleId === 'string' ? user.roleId : '') ||
    ''
  ).toLowerCase();
  return roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner');
};

const hasReassignLeadsPermission = user => {
  if (!user) return false;

  const userRole = user.roleId && typeof user.roleId === 'object' ? user.roleId : {};
  const hasSimplifiedObj =
    userRole.simplifiedPermissions &&
    typeof userRole.simplifiedPermissions === 'object' &&
    Object.keys(userRole.simplifiedPermissions).length > 0;
  const hasPermsList = Array.isArray(userRole.permissionsList);

  if (hasSimplifiedObj) {
    if (userRole.simplifiedPermissions.reassign_leads === true || userRole.simplifiedPermissions.reassignLeads === true) {
      return true;
    }
    if (userRole.simplifiedPermissions.reassign_leads === false || userRole.simplifiedPermissions.reassignLeads === false) {
      return false;
    }
  }
  if (hasPermsList) {
    return userRole.permissionsList.includes('reassign_leads') || userRole.permissionsList.includes('reassignLeads');
  }

  const reassignActions = userRole.permissions?.reassign;
  if (Array.isArray(reassignActions)) {
    return reassignActions.includes('edit');
  }

  const roleStr = String(
    (typeof user.role === 'string' ? user.role : user.role?.name || user.role?.code) ||
    user.roleName ||
    user.roleId?.name ||
    (typeof user.roleId === 'string' ? user.roleId : '') ||
    ''
  ).toLowerCase();
  return roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner');
};

const isAdminOrManager = user => {
  if (!user) return false;
  const roleStr = String(
    (typeof user.role === 'string' ? user.role : user.role?.name || user.role?.code) ||
    user.roleName ||
    user.roleId?.name ||
    (typeof user.roleId === 'string' ? user.roleId : '') ||
    ''
  ).toLowerCase();
  return roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('manager');
};

export const updateLeadDetails = async (id, data, user) => {
  const lead = await Lead.findById(id);
  if (!lead) {
    const error = new Error('Lead not found');
    error.statusCode = 404;
    throw error;
  }

  const isWonLead = lead.stage === 'Won' || lead.status === 'Won';
  if (isWonLead) {
    const allowedWonKeys = new Set(['assignedTo', 'assignedToId', 'assignedBy', 'assignedById', 'notes']);
    const providedKeys = Object.keys(data || {}).filter(k => data[k] !== undefined);
    const isAllowedWonUpdate = providedKeys.length > 0 && providedKeys.every(k => allowedWonKeys.has(k));
    const isNotesOnly = providedKeys.length > 0 && providedKeys.every(k => k === 'notes');

    if (!isAllowedWonUpdate) {
      const error = new Error('Won leads are locked and cannot be edited.');
      error.statusCode = 422;
      throw error;
    }

    if (!isNotesOnly && !isAdminOrManager(user)) {
      const error = new Error('Only Admin or Manager can reassign a Won lead.');
      error.statusCode = 403;
      throw error;
    }
  }

  const userName = user?.name || 'User';
  const userId = toValidObjectId(user?._id || user?.id);
  const changes = [];

  if (data.name && data.name !== lead.name) {
    changes.push(`Name changed to "${data.name}"`);
    lead.name = data.name;
  }
  if (data.company !== undefined && data.company !== lead.company) {
    changes.push(`Company changed to "${data.company}"`);
    lead.company = data.company;
  }
  if (data.phone && data.phone !== lead.phone) {
    changes.push(`Mobile changed to ${data.phone}`);
    lead.phone = data.phone;
  }
  if (data.email !== undefined && data.email !== lead.email) {
    changes.push(`Email changed to ${data.email}`);
    lead.email = data.email;
  }
  if (data.source !== undefined && data.source !== lead.source) {
    changes.push(`Source changed to "${data.source}"`);
    lead.source = data.source;
  }
  if (data.priority && data.priority !== lead.priority) {
    changes.push(`Priority changed to ${data.priority}`);
    lead.priority = data.priority;
  }
  if (data.productId !== undefined) {
    const rawPid = data.productId?._id || data.productId?.id || data.productId;
    if (rawPid && /^[0-9a-fA-F]{24}$/.test(String(rawPid))) {
      lead.productId = new mongoose.Types.ObjectId(String(rawPid));
    } else {
      lead.productId = null;
    }
  } else if (!lead.productId && (data.kva || lead.kva)) {
    const targetKva = Number(data.kva || lead.kva);
    const prodMatch = await Product.findOne({ kva: targetKva });
    if (prodMatch) lead.productId = prodMatch._id;
  }
  if (data.kva !== undefined) {
    const parsedKva = Number(data.kva);
    if (!isNaN(parsedKva) && parsedKva !== lead.kva) {
      changes.push(`Requirement changed to ${parsedKva} kVA`);
      lead.kva = parsedKva;
    } else if (data.kva === null || data.kva === '') {
      lead.kva = null;
    }
  }
  if (data.quantity !== undefined) {
    const parsedQty = Number(data.quantity);
    if (!isNaN(parsedQty) && parsedQty !== lead.quantity) {
      changes.push(`Quantity changed to ${parsedQty}`);
      lead.quantity = parsedQty;
    }
  }
  const rawVal = data.value !== undefined ? data.value : data.estimatedValue;
  if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
    const parsedVal = Number(rawVal);
    if (!isNaN(parsedVal) && parsedVal !== lead.estimatedValue) {
      changes.push(`Value updated to ₹${parsedVal.toLocaleString('en-IN')}`);
      lead.estimatedValue = parsedVal;
    }
  } else if (rawVal === null || rawVal === '') {
    lead.estimatedValue = 0;
  }
  if (data.active !== undefined) {
    lead.active = Boolean(data.active);
  }
  if (data.siteLocation !== undefined) lead.siteLocation = data.siteLocation;
  if (data.district !== undefined) lead.district = data.district;
  if (data.state !== undefined) lead.state = data.state;
  if (data.city !== undefined) lead.city = data.city;
  if (data.pincode !== undefined) lead.pincode = data.pincode;
  if (data.expectedClose !== undefined) lead.expectedClose = data.expectedClose ? new Date(data.expectedClose) : null;
  if (data.branchId && mongoose.Types.ObjectId.isValid(data.branchId)) lead.branchId = data.branchId;

  // Assigned To change
  const oldAssignedToId = lead.assignedToId ? String(lead.assignedToId) : null;
  const newAssignee = data.assignedToId || data.assignedTo;
  if (newAssignee && String(newAssignee) !== String(lead.assignedToId)) {
    if (!hasReassignLeadsPermission(user)) {
      const error = new Error('You do not have permission to reassign leads.');
      error.statusCode = 403;
      throw error;
    }
    if (mongoose.Types.ObjectId.isValid(newAssignee)) {
      lead.assignedToId = newAssignee;
      const assigner = data.assignedById || data.assignedBy || userId;
      if (assigner && mongoose.Types.ObjectId.isValid(assigner)) {
        lead.assignedById = assigner;
      }
      const targetUser = await User.findById(newAssignee).select('name');
      const newAssigneeName = targetUser?.name || 'Salesperson';
      changes.push(`Assigned to ${newAssigneeName}`);

      try {
        if (String(newAssignee) !== String(userId)) {
          notifyEvent(NOTIFICATION_TYPE.LEAD_ASSIGNED, {
            userId: newAssignee,
            leadId: lead._id.toString(),
            leadLabel: lead.name || lead.company || 'Lead',
            sourceOrCompany: lead.source || lead.company || 'Direct',
            actorId: userId ? String(userId) : undefined,
            actorName: userName
          });
        }
        if (oldAssignedToId && oldAssignedToId !== String(userId) && oldAssignedToId !== String(newAssignee)) {
          notifyEvent(NOTIFICATION_TYPE.LEAD_REASSIGNED_OLD, {
            userId: oldAssignedToId,
            leadId: lead._id.toString(),
            leadLabel: lead.name || lead.company || 'Lead',
            company: lead.company || '',
            newAssigneeName,
            actorId: userId ? String(userId) : undefined,
            actorName: userName
          });
        }
      } catch (notifErr) {
        console.error('[Lead] Assignment notification error:', notifErr.message);
      }
    }
  }


  // Assigned By change
  const newAssigner = data.assignedById || data.assignedBy;
  if (newAssigner && String(newAssigner) !== String(lead.assignedById)) {
    if (mongoose.Types.ObjectId.isValid(newAssigner)) {
      lead.assignedById = newAssigner;
    }
  }

  if (!Array.isArray(lead.notes)) lead.notes = [];
  if (!Array.isArray(lead.stageHistory)) lead.stageHistory = [];

  // Record Activity in separate LeadActivity collection/table
  if (changes.length > 0) {
    await recordActivity({
      leadId: lead._id,
      type: 'EDITED',
      title: 'Lead Details Updated',
      description: changes.join(', '),
      user
    });
  }

  if (typeof data.notes === 'string' && data.notes.trim()) {
    lead.notes.unshift({
      text: data.notes.trim(),
      by: userName,
      userId,
      at: new Date()
    });
    await recordActivity({
      leadId: lead._id,
      type: 'NOTE_ADDED',
      title: 'Note Added',
      description: data.notes.trim(),
      user
    });

    // Notify assigned salesperson or creator if note added by someone else
    try {
      const recipientId = (lead.assignedToId && String(lead.assignedToId) !== String(userId))
        ? lead.assignedToId
        : (lead.createdById && String(lead.createdById) !== String(userId))
        ? lead.createdById
        : null;

      if (recipientId) {
        await createNotification({
          userId: recipientId,
          title: '💬 New Note on Lead',
          message: `${userName} added a note on "${lead.name}": "${data.notes.trim().slice(0, 60)}..."`,
          type: 'note_added',
          sendPush: false,
          entityId: lead._id.toString(),
          entityType: 'lead',
          link: `/leads/${lead._id}`
        });
      }
    } catch (err) {
      logger.warn('Failed to send note notification:', err.message);
    }
  }

  await lead.save();

  await lead.populate([
    { path: 'productId', select: 'name kva code price basePrice engineMake alternatorMake' },
    { path: 'assignedToId', select: 'name email mobile branchId roleId' },
    { path: 'assignedById', select: 'name email mobile branchId roleId' },
    { path: 'createdById', select: 'name email mobile branchId roleId' },
    { path: 'branchId', select: 'name code' }
  ]);

  const formattedUpdated = formatLeadResponse(lead);

  try {
    const io = getIO();
    if (io) {
      io.emit('lead:updated', formattedUpdated);
    }
  } catch (err) {
    logger.warn('Failed to emit lead:updated socket event:', err.message);
  }

  return formattedUpdated;
};

export const updateStage = async (id, { stage, status, lossReason, reason, notes }, user) => {
  const lead = await Lead.findById(id);
  if (!lead) {
    const error = new Error('Lead not found');
    error.statusCode = 404;
    throw error;
  }

  const targetStage = status || stage;
  if (lead.stage === 'Won') {
    const error = new Error('Won leads are locked and cannot be edited.');
    error.statusCode = 422;
    throw error;
  }

  const userName = user?.name || 'User';
  const userId = toValidObjectId(user?._id || user?.id);
  const oldStage = lead.stage;
  const stageReasonText = (typeof notes === 'string' && notes.trim())
    ? notes.trim()
    : ((typeof reason === 'string' && reason.trim()) ? reason.trim() : '');

  // Bug Fix: If stage has NOT changed, do NOT record duplicate stage history or stage change activity!
  const isStageSame = Boolean(
    targetStage && oldStage &&
    targetStage.trim().toLowerCase() === oldStage.trim().toLowerCase()
  );

  if (isStageSame) {
    if (stageReasonText) {
      if (!Array.isArray(lead.notes)) lead.notes = [];
      lead.notes.unshift({
        text: stageReasonText,
        by: userName,
        userId,
        at: new Date()
      });
      await recordActivity({
        leadId: lead._id,
        type: 'NOTE_ADDED',
        title: 'Note Added',
        description: stageReasonText,
        user
      });
      await lead.save();
    }
    await lead.populate('productId', 'name kva code price basePrice engineMake alternatorMake');
    return formatLeadResponse(lead);
  }

  if (
    (lead.stage === 'New' || lead.stage === 'Contacted') &&
    (targetStage === 'Negotiation' || targetStage === 'Won')
  ) {
    const error = new Error('Please mark the lead as Qualified before moving it to Negotiation or Won.');
    error.statusCode = 422;
    throw error;
  }

  const userRole = (user?.role || user?.roleName || '').toLowerCase();
  const isManagerOrAdmin = userRole.includes('admin') || userRole.includes('manager') || userRole.includes('owner');

  if (targetStage === 'Negotiation') {
    const approvedQuote = await Quotation.findOne({
      leadId: lead._id,
      status: { $in: ['Approved', 'Sent', 'Accepted'] }
    });
    if (!approvedQuote && !isManagerOrAdmin) {
      const error = new Error('Quotation approval from Sales Manager or Admin is strictly required before moving to Negotiation stage.');
      error.statusCode = 400;
      throw error;
    }
  } else if (targetStage === 'Won') {
    const acceptedQuote = await Quotation.findOne({
      leadId: lead._id,
      status: 'Accepted'
    });
    if (!acceptedQuote && lead.quotationStatus !== 'Accepted') {
      const error = new Error('Please accept the quotation first before marking this deal as Won.');
      error.statusCode = 400;
      throw error;
    }
  }

  lead.stage = targetStage;
  if (stageReasonText) {
    if (!Array.isArray(lead.notes)) lead.notes = [];
    if (lead.notes[0]?.text !== stageReasonText) {
      lead.notes.unshift({
        text: stageReasonText,
        by: userName,
        userId,
        at: new Date()
      });
    }
  }
  if (targetStage === 'Contacted' && stageReasonText) {
    lead.contactedReason = stageReasonText;
  }
  if (targetStage === 'Lost' || targetStage === 'Non Qualified' || targetStage === 'Not Qualified') {
    lead.lossReason = lossReason || stageReasonText || null;
    lead.status = 'Closed';
    if (lead.customerId) {
      try {
        const otherLeads = await Lead.countDocuments({ _id: { $ne: lead._id }, customerId: lead.customerId });
        if (otherLeads === 0) {
          await Customer.findByIdAndDelete(lead.customerId);
        }
      } catch (e) {
        logger.error('Error cleaning up customer on Lost stage:', e);
      }
      lead.customerId = null;
    }
  } else if (stage === 'Won') {
    lead.status = 'Converted';
    try {
      const compName = (lead.company || lead.name || '').trim();
      let targetBranchId = toValidObjectId(lead.branchId?._id || lead.branchId);
      if (!targetBranchId && lead.assignedToId) {
        const aUser = await User.findById(lead.assignedToId).select('branchId').lean();
        if (aUser?.branchId) targetBranchId = aUser.branchId;
      }
      if (!targetBranchId && userId) {
        const uUser = await User.findById(userId).select('branchId').lean();
        if (uUser?.branchId) targetBranchId = uUser.branchId;
      }

      const existingCustomer = await Customer.findOne({
        $or: [
          { companyName: new RegExp(`^${compName}$`, 'i') },
          { name: new RegExp(`^${compName}$`, 'i') },
          { 'contacts.mobile': lead.phone }
        ]
      });
      if (!existingCustomer) {
        // Generate unique customerNumber
        const customerNumber = await generateCustomerNumber();

        const newCust = await Customer.create({
          customerNumber,
          name: compName,
          companyName: compName,
          type: lead.company ? 'Business' : 'Individual',
          segment: 'Industrial',
          source: 'Won deal',
          branchId: targetBranchId || null,
          ownerId: lead.assignedToId || userId || null,
          siteAddresses: lead.siteLocation ? [lead.siteLocation] : [],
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
        await recordActivity({
          leadId: lead._id,
          type: 'STATUS_CHANGE',
          title: 'Customer Record Created',
          description: `Customer profile created: ${newCust.companyName}`,
          user
        });
        try {
          emitCustomerCreated(newCust);
        } catch (scErr) {
          console.warn('Socket emit error:', scErr.message);
        }
      } else {
        // Link existing customer to this lead
        lead.customerId = existingCustomer._id;
        existingCustomer.source = 'Won deal';
        if (!existingCustomer.branchId && targetBranchId) {
          existingCustomer.branchId = targetBranchId;
        }
        await existingCustomer.save();
        try {
          emitCustomerUpdated(existingCustomer);
        } catch (scErr) {
          console.warn('Socket emit error:', scErr.message);
        }
      }

      // Sync approved/accepted quotation products into customer profile
      const targetCustId = lead.customerId;
      if (targetCustId) {
        const leadQuotes = await Quotation.find({
          leadId: lead._id,
          $or: [
            { status: { $in: ['Accepted', 'Won', 'Sent', 'Approved'] } },
            { approvalStatus: 'Approved' }
          ]
        }).lean();

        if (leadQuotes.length > 0) {
          const custDoc = await Customer.findById(targetCustId);
          if (custDoc) {
            if (!Array.isArray(custDoc.products)) custDoc.products = [];
            const existingKeys = new Set(custDoc.products.map(p => `${p.quoteNumber || ''}_${p.name}`));
            leadQuotes.forEach(q => {
              (q.items || []).forEach(it => {
                const desc = it.description || 'Genset Equipment';
                const key = `${q.quoteNumber || ''}_${desc}`;
                if (!existingKeys.has(key)) {
                  existingKeys.add(key);
                  const kvaMatch = desc.match(/(\d+(\.\d+)?\s*kVA)/i);
                  custDoc.products.push({
                    name: desc,
                    kva: it.kva || (kvaMatch ? kvaMatch[1] : ''),
                    model: desc,
                    qty: it.quantity || 1,
                    rate: it.total || it.unitPrice || 0,
                    purchaseDate: q.approvedAt || new Date(),
                    status: 'Under Warranty',
                    quoteNumber: q.quoteNumber || '',
                    notes: `From Quotation ${q.quoteNumber || ''}`
                  });
                }
              });
            });
            await custDoc.save();
          }
        }
      }
    } catch (e) {
      logger.error('Auto convert customer error on stage Won:', e);
    }
  }

  if (!Array.isArray(lead.stageHistory)) lead.stageHistory = [];
  if (!Array.isArray(lead.notes)) lead.notes = [];

  lead.stageHistory.unshift({
    stage: targetStage,
    status: targetStage,
    by: userName,
    at: new Date()
  });

  // Write to separate LeadActivity collection/table (include stage reason directly in stage change activity)
  const stageActivityReason = (lossReason || stageReasonText || '').trim();
  await recordActivity({
    leadId: lead._id,
    type: 'STAGE_CHANGE',
    title: `Status Changed to ${targetStage}`,
    description: `Status moved from ${oldStage} → ${targetStage}${stageActivityReason ? ` — Comment: ${stageActivityReason}` : ''}`,
    user
  });

  await lead.save();

  // Notify team/managers/assignee of stage progress (exclude actor & actor's own admin/manager role)
  const actorId = (user?._id || user?.id)?.toString();
  const actorRoleStr = String(user?.roleId?.name || user?.roleName || user?.role || '').toLowerCase();
  const isActorAdmin = actorRoleStr.includes('admin') || actorRoleStr.includes('owner');
  const isActorManager = !isActorAdmin && actorRoleStr.includes('manager');
  const targetRoles = isActorAdmin ? ['manager'] : (isActorManager ? ['admin'] : ['admin', 'manager']);
  const stageForNotif = targetStage || stage || '';
  if (stageForNotif) {
    const stageRecipients = Array.from(new Set(
      [lead.assignedToId, lead.assignedById, lead.createdById]
        .filter(Boolean)
        .map(idVal => String(idVal?._id || idVal))
        .filter(idStr => !actorId || idStr !== actorId)
    ));
    if (targetStage !== 'Contacted') {
      notifyEvent(NOTIFICATION_TYPE.LEAD_STAGE_CHANGED, {
        stage: stageForNotif,
        roles: targetRoles,
        branchId: lead.branchId,
        recipients: stageRecipients,
        excludeUserId: actorId,
        leadId: lead._id.toString(),
        leadLabel: lead.name || lead.company,
        actorName: userName,
        reason: lossReason
      });
    }
  }

  try {
    const io = getIO();
    if (io) {
      io.emit('lead:stage_changed', {
        id: lead._id.toString(),
        leadId: lead._id.toString(),
        stage: lead.stage,
        status: lead.status,
        by: userName
      });
      io.emit('lead:updated', lead);
      console.log(`⚡ [Realtime][Lead] lead:stage_changed emitted | leadId=${lead._id} stage=${lead.stage} by=${userName}`);
    } else {
      console.warn(`⚠️ [Realtime][Lead] getIO() is null on lead:stage_changed | leadId=${lead._id}`);
    }
  } catch (err) {
    logger.warn('Failed to emit lead:stage_changed socket event:', err.message);
  }

  await lead.populate('productId', 'name kva code price basePrice engineMake alternatorMake');

  return formatLeadResponse(lead);
};

export const reassign = async (id, { assignedToId, assignedTo, reason }, user) => {
  if (!hasReassignLeadsPermission(user)) {
    const error = new Error('You do not have permission to reassign leads.');
    error.statusCode = 403;
    throw error;
  }

  const targetId = assignedToId || assignedTo;
  if (!targetId || !mongoose.Types.ObjectId.isValid(targetId)) {
    const error = new Error('Invalid user ID for reassignment');
    error.statusCode = 400;
    throw error;
  }

  const [lead, targetUser] = await Promise.all([
    Lead.findById(id),
    User.findById(targetId).select('name email')
  ]);

  if (!lead) {
    const error = new Error('Lead not found');
    error.statusCode = 404;
    throw error;
  }

  const isWonLead = lead.stage === 'Won' || lead.status === 'Won';
  if (isWonLead && !isAdminOrManager(user)) {
    const error = new Error('Only Admin or Manager can reassign a Won lead.');
    error.statusCode = 403;
    throw error;
  }

  const userName = user?.name || 'User';
  const userId = toValidObjectId(user?._id || user?.id);
  const oldAssignedToId = lead.assignedToId ? lead.assignedToId.toString() : null;

  lead.assignedToId = targetId;
  lead.assignedById = userId;

  // Write to separate LeadActivity collection/table
  await recordActivity({
    leadId: lead._id,
    type: 'REASSIGNED',
    title: 'Lead Reassigned',
    description: `Reassigned to ${targetUser?.name || 'Salesperson'}${reason ? `: ${reason}` : ''}`,
    user
  });

  await lead.save();

  // Notify newly assigned user and previous assignee (never notify the acting user)
  const actorIdStr = userId ? userId.toString() : null;
  if (!actorIdStr || String(targetId) !== actorIdStr) {
    notifyEvent(NOTIFICATION_TYPE.LEAD_REASSIGNED_NEW, {
      userId: targetId,
      excludeUserId: actorIdStr,
      leadId: lead._id.toString(),
      leadLabel: lead.name,
      company: lead.company || '',
      actorId: actorIdStr,
      actorName: userName,
      reason
    });
  }

  if (oldAssignedToId && oldAssignedToId !== targetId.toString() && oldAssignedToId !== (actorIdStr || '')) {
    notifyEvent(NOTIFICATION_TYPE.LEAD_REASSIGNED_OLD, {
      userId: oldAssignedToId,
      excludeUserId: actorIdStr,
      leadId: lead._id.toString(),
      leadLabel: lead.name,
      company: lead.company || '',
      newAssigneeName: targetUser?.name || 'another team member',
      actorId: actorIdStr,
      actorName: userName
    });
  }

  try {
    const io = getIO();
    if (io) {
      io.emit('lead:assigned', {
        id: lead._id.toString(),
        leadId: lead._id.toString(),
        assignedToId: targetId
      });
      io.emit('lead:updated', lead);
    }
  } catch (err) {
    logger.warn('Failed to emit lead:assigned socket event:', err.message);
  }

  return formatLeadResponse(lead, {
    assignedTo: targetUser?.name || 'Unassigned'
  });
};

export const deleteLead = async (id, user) => {
  const lead = await Lead.findByIdAndDelete(id);
  if (!lead) {
    const error = new Error('Lead not found');
    error.statusCode = 404;
    throw error;
  }
  // Also clean up activities
  await LeadActivity.deleteMany({ leadId: id });

  // Broadcast deletion in real-time to all clients (Admin, Sales Managers, Executives)
  try {
    const io = getIO();
    if (io) {
      const leadIdStr = lead._id.toString();
      io.emit('lead:deleted', {
        id: leadIdStr,
        leadId: leadIdStr,
        leadNumber: lead.leadNumber,
        name: lead.name,
        deletedBy: user?.name || 'User'
      });
    }
  } catch (err) {
    logger.warn('Failed to emit lead:deleted socket event:', err.message);
  }

  return { id: lead._id.toString(), message: 'Lead deleted successfully' };
};

/**
 * Handle Public Website Genset Enquiry
 * Auto-resolves Branch, Auto-assigns Sales Executive/Manager, checks duplicates,
 * records activity, and sends real-time notifications.
 */
export const submitPublicEnquiry = async (data) => {
  const cleanPhone = String(data.phone || '').replace(/\D/g, '').slice(-10);
  const contactName = (data.name || '').trim();
  const company = (data.company || '').trim();
  const email = (data.email || '').trim().toLowerCase();
  const state = (data.state || '').trim();
  const district = (data.district || '').trim();
  const kva = data.kva ? Number(data.kva) : null;
  const siteLocation = (data.siteLocation || '').trim();

  // 1. Check if an active lead with this phone already exists
  const existingLead = await Lead.findOne({ phone: cleanPhone, active: true });
  if (existingLead) {
    const note = `Repeat website enquiry received: Looking for ${kva ? `${kva} kVA Genset` : 'Genset'}${siteLocation ? ` at ${siteLocation}` : ''}`;
    await recordActivity({
      leadId: existingLead._id,
      type: 'NOTE_ADDED',
      title: 'Repeat Website Enquiry',
      description: note,
      user: { name: 'Website Visitor' }
    });

    if (existingLead.assignedToId) {
      notifyEvent(NOTIFICATION_TYPE.REPEAT_WEBSITE_ENQUIRY, {
        userId: existingLead.assignedToId,
        leadId: existingLead._id.toString(),
        leadLabel: existingLead.name,
        phone: cleanPhone,
        kva
      });
    }

    return {
      isExisting: true,
      leadId: existingLead._id.toString(),
      leadNumber: existingLead.leadNumber,
      message: 'Thank you! Your enquiry has been received.'
    };
  }

  // 2. Resolve Branch by District or State
  let leadBranchId = null;
  if (district || state) {
    const dBranch = await Branch.findOne({
      $or: [
        ...(district ? [
          { districts: district },
          { city: new RegExp(`^${district.trim()}$`, 'i') }
        ] : []),
        ...(state ? [
          { states: state },
          { state: new RegExp(`^${state.trim()}$`, 'i') }
        ] : [])
      ]
    }).select('_id managerId').lean();
    if (dBranch?._id) leadBranchId = dBranch._id;
  }
  if (!leadBranchId) {
    const firstBranch = await Branch.findOne().select('_id managerId').lean();
    if (firstBranch?._id) leadBranchId = firstBranch._id;
  }

  // 3. Resolve Assigned Sales Executive
  let assignedToId = null;
  if (leadBranchId) {
    const branchUsers = await User.find({ branchId: leadBranchId, active: true }).populate('roleId').lean();
    const executives = branchUsers.filter(u => {
      const rName = (u.roleId?.name || '').toLowerCase();
      return rName.includes('executive');
    });

    if (executives.length > 0) {
      assignedToId = executives[0]._id;
    } else {
      const managers = branchUsers.filter(u => (u.roleId?.name || '').toLowerCase().includes('manager'));
      if (managers.length > 0) {
        assignedToId = managers[0]._id;
      }
    }
  }


  if (!assignedToId) {
    const adminUser = await User.findOne({ email: 'owner@meeraco.demo' }).select('_id') || await User.findOne().select('_id');
    if (adminUser) assignedToId = adminUser._id;
  }

  // 4. Resolve Product by kVA
  let cleanProductId = null;
  if (kva) {
    const prodMatch = await Product.findOne({ kva }).select('_id').lean();
    if (prodMatch) cleanProductId = prodMatch._id;
  }

  // 5. Create Lead via standard creation flow
  const lead = await createNewLead({
    name: contactName,
    company: company || `${contactName}'s Project`,
    phone: cleanPhone,
    email: email || '',
    state: state || '',
    district: district || '',
    city: district || state || '',
    siteLocation: siteLocation || '',
    kva,
    productId: cleanProductId,
    source: 'Website',
    priority: 'Warm',
    stage: 'New',
    branchId: leadBranchId,
    assignedToId,
    assignedBy: 'Website Enquiry Form',
    notes: `Website Enquiry: Looking for ${kva ? `${kva} kVA Genset` : 'Genset'}${siteLocation ? ` at ${siteLocation}` : ''}.`
  }, { name: 'Website Enquiry' });

  return {
    isExisting: false,
    leadId: (lead._id || lead.id).toString(),
    leadNumber: lead.leadNumber,
    message: 'Thank you! Your enquiry has been received.'
  };
};
