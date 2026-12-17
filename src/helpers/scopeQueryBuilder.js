import mongoose from 'mongoose';

export const toCleanObjectId = (val) => {
  if (!val) return null;
  const raw = val?._id || val?.id || val;
  const str = String(raw).trim();
  return mongoose.Types.ObjectId.isValid(str) ? new mongoose.Types.ObjectId(str) : null;
};

export const resolveRoleFlags = (user) => {
  const roleName = String(
    user?.roleId?.name || user?.roleName || user?.role?.name || user?.role || ''
  ).toLowerCase();
  const isAdmin = roleName.includes('admin') || roleName.includes('owner') || roleName.includes('super');
  const isExecutive = !isAdmin && roleName.includes('executive');
  const isManager = !isAdmin && !isExecutive;
  return { roleName, isAdmin, isExecutive, isManager };
};

export const resolveManagerBranches = (user) => {
  if (!user) return [];
  const raw = [
    ...(Array.isArray(user.branchIds) ? user.branchIds : []),
    ...(Array.isArray(user.branches) ? user.branches : []),
    ...(user.branchId ? [user.branchId] : [])
  ];
  const seen = new Set();
  const result = [];
  for (const b of raw) {
    const oid = toCleanObjectId(b);
    if (oid && !seen.has(oid.toString())) {
      seen.add(oid.toString());
      result.push(oid);
    }
  }
  return result;
};

export const buildLeadScopeQuery = (user, params = {}) => {
  const { isAdmin, isExecutive } = resolveRoleFlags(user);
  const userObjId = toCleanObjectId(user?._id || user?.id);
  const effectiveScope = isExecutive ? 'my' : (params.scope === 'my' || params.scope === 'me' ? 'my' : 'team');
  const requestedBranchId = toCleanObjectId(params.branchId);
  const managerBranchIds = resolveManagerBranches(user);

  const andClauses = [{ isDeleted: { $ne: true } }];

  if (isExecutive) {
    if (userObjId) andClauses.push({ assignedToId: userObjId });
    const execBranchId = toCleanObjectId(user?.branchId);
    if (execBranchId) andClauses.push({ branchId: execBranchId });
  } else if (isAdmin) {
    if (effectiveScope === 'my' && userObjId) {
      andClauses.push({ assignedToId: userObjId });
    }
    if (requestedBranchId) {
      andClauses.push({ branchId: requestedBranchId });
    }
  } else {
    // Sales Manager
    if (effectiveScope === 'my' && userObjId) {
      andClauses.push({ assignedToId: userObjId });
    }
    if (requestedBranchId && managerBranchIds.some(b => b.equals(requestedBranchId))) {
      andClauses.push({ branchId: requestedBranchId });
    } else if (managerBranchIds.length > 0) {
      andClauses.push({ branchId: { $in: managerBranchIds } });
    }
  }

  if (params.istRange?.start && params.istRange?.end) {
    andClauses.push({ createdAt: { $gte: params.istRange.start, $lte: params.istRange.end } });
  }

  return andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
};

export const buildQuotationScopeQuery = (user, params = {}) => {
  const { isAdmin, isExecutive } = resolveRoleFlags(user);
  const userObjId = toCleanObjectId(user?._id || user?.id);
  const effectiveScope = isExecutive ? 'my' : (params.scope === 'my' || params.scope === 'me' ? 'my' : 'team');
  const requestedBranchId = toCleanObjectId(params.branchId);
  const managerBranchIds = resolveManagerBranches(user);

  const andClauses = [];

  if (isExecutive) {
    // Executive sees all their own created quotations in their branch (including superseded/rejected)
    if (userObjId) andClauses.push({ createdById: userObjId });
    const execBranchId = toCleanObjectId(user?.branchId);
    if (execBranchId) andClauses.push({ branchId: execBranchId });
  } else if (isAdmin) {
    if (effectiveScope === 'my' && userObjId) {
      andClauses.push({ createdById: userObjId });
    } else {
      andClauses.push({ isDeleted: { $ne: true }, isSuperseded: { $ne: true } });
    }
    if (requestedBranchId) {
      andClauses.push({ branchId: requestedBranchId });
    }
  } else {
    // Sales Manager
    if (effectiveScope === 'my' && userObjId) {
      andClauses.push({ createdById: userObjId });
    } else {
      andClauses.push({ isDeleted: { $ne: true }, isSuperseded: { $ne: true } });
    }
    if (requestedBranchId && managerBranchIds.some(b => b.equals(requestedBranchId))) {
      andClauses.push({ branchId: requestedBranchId });
    } else if (managerBranchIds.length > 0) {
      andClauses.push({ branchId: { $in: managerBranchIds } });
    }
  }

  if (params.istRange?.start && params.istRange?.end) {
    andClauses.push({ createdAt: { $gte: params.istRange.start, $lte: params.istRange.end } });
  }

  if (andClauses.length === 0) return {};
  return andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
};

export const buildFollowUpScopeQuery = (user, params = {}) => {
  const { isAdmin, isExecutive } = resolveRoleFlags(user);
  const userObjId = toCleanObjectId(user?._id || user?.id);
  const effectiveScope = isExecutive ? 'my' : (params.scope === 'my' || params.scope === 'me' ? 'my' : 'team');
  const requestedBranchId = toCleanObjectId(params.branchId);
  const managerBranchIds = resolveManagerBranches(user);

  const andClauses = [{ isDeleted: { $ne: true } }];

  if (isExecutive) {
    if (userObjId) {
      andClauses.push({ $or: [{ assignedToId: userObjId }, { createdById: userObjId }] });
    }
    const execBranchId = toCleanObjectId(user?.branchId);
    if (execBranchId) andClauses.push({ branchId: execBranchId });
  } else if (isAdmin) {
    if (effectiveScope === 'my' && userObjId) {
      andClauses.push({ $or: [{ assignedToId: userObjId }, { createdById: userObjId }] });
    }
    if (requestedBranchId) {
      andClauses.push({ branchId: requestedBranchId });
    }
  } else {
    // Sales Manager
    if (effectiveScope === 'my' && userObjId) {
      andClauses.push({ $or: [{ assignedToId: userObjId }, { createdById: userObjId }] });
    }
    if (requestedBranchId && managerBranchIds.some(b => b.equals(requestedBranchId))) {
      andClauses.push({ branchId: requestedBranchId });
    } else if (managerBranchIds.length > 0) {
      andClauses.push({ branchId: { $in: managerBranchIds } });
    }
  }

  if (params.istRange?.start && params.istRange?.end) {
    andClauses.push({ followUpAt: { $gte: params.istRange.start, $lte: params.istRange.end } });
  }

  return andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
};
