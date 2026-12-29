import mongoose from 'mongoose';
import { Branch, User, Role } from '../../models/index.js';

export const fetchBranches = async ({ search, q, active, state, page = 1, limit = 10, user = null } = {}) => {
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Number(limit) || 10);
  const skip = (pageNum - 1) * limitNum;

  // Build dynamic MongoDB query using $and to prevent condition overwriting
  const conditions = [];

  if (typeof active !== 'undefined' && active !== '' && active !== 'all' && active !== null) {
    const isActive = String(active).toLowerCase() === 'true' || active === true;
    if (isActive) {
      conditions.push({
        $or: [
          { active: true },
          { active: 'true' },
          { active: { $exists: false } },
          { active: null }
        ]
      });
    } else {
      conditions.push({
        $or: [
          { active: false },
          { active: 'false' }
        ]
      });
    }
  }

  if (state && state !== 'all') {
    conditions.push({ state });
  }

  // Scope by token user: Admin sees all branches; Manager/Executive sees only assigned branches
  if (user && !isAdminUser(user)) {
    const uidStr = String(user._id || user.id || user.userId || '');
    const assignedIds = extractUserAssignedBranchIds(user);
    const assignedObjIds = assignedIds
      .filter(id => mongoose.Types.ObjectId.isValid(id))
      .map(id => new mongoose.Types.ObjectId(id));
    conditions.push({
      $or: [
        ...(assignedObjIds.length > 0 ? [{ _id: { $in: assignedObjIds } }] : []),
        ...(uidStr ? [{ managerId: uidStr }] : [])
      ]
    });
  }

  const searchTerm = (search || q || '').trim();
  if (searchTerm) {
    conditions.push({
      $or: [
        { name: { $regex: searchTerm, $options: 'i' } },
        { code: { $regex: searchTerm, $options: 'i' } },
        { city: { $regex: searchTerm, $options: 'i' } },
        { state: { $regex: searchTerm, $options: 'i' } },
        { gstin: { $regex: searchTerm, $options: 'i' } }
      ]
    });
  }

  const query = conditions.length > 0 ? { $and: conditions } : {};

  const total = await Branch.countDocuments(query);

  // Fetch paginated branches from MongoDB (newest first)
  const branches = await Branch.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .skip(skip)
    .limit(limitNum)
    .lean();

  // Clean up any remaining legacy territories fields from documents
  Branch.updateMany({ territories: { $exists: true } }, { $unset: { territories: 1 } }).catch(() => {});

  const [users, allBranchesForLookup] = await Promise.all([
    User.find({ active: { $ne: false }, isHidden: { $ne: true } }).select('branchId branchIds active name email roleId').populate('roleId', 'name').lean(),
    Branch.find().select('_id code name').lean()
  ]);

  // Build branch lookup map for code & legacy ID resolution
  const branchLookup = new Map();
  allBranchesForLookup.forEach(b => {
    const idStr = b._id.toString();
    branchLookup.set(idStr, idStr);
    branchLookup.set(b.code.toUpperCase(), idStr);
    branchLookup.set(b.name.toLowerCase(), idStr);
  });
  branchLookup.set('b1', branchLookup.get('DEL'));
  branchLookup.set('b2', branchLookup.get('MUM'));
  branchLookup.set('b3', branchLookup.get('BLR'));

  // Dynamic user count per branch (only active users, supporting multi-branch branchIds)
  const userCountMap = new Map();
  for (const u of users) {
    if (u.active) {
      const userBranchSet = new Set();
      const rawList = [
        ...(u.branchId ? [u.branchId] : []),
        ...(Array.isArray(u.branchIds) ? u.branchIds : [])
      ];
      for (const rawB of rawList) {
        let bId = rawB ? rawB.toString() : null;
        if (bId && !branchLookup.has(bId)) {
          const resolvedId = branchLookup.get(bId.toUpperCase()) || branchLookup.get(bId.toLowerCase());
          if (resolvedId) bId = resolvedId;
        }
        if (bId && branchLookup.has(bId)) {
          userBranchSet.add(branchLookup.get(bId) || bId);
        }
      }
      for (const targetId of userBranchSet) {
        userCountMap.set(targetId, (userCountMap.get(targetId) || 0) + 1);
      }
    }
  }

  // Dynamic manager name map & per-branch managers list
  const managerNameMap = new Map();
  const branchManagersMap = new Map();
  users.forEach(u => {
    const uid = u._id.toString();
    managerNameMap.set(uid, u.name);
    const rName = String(u.roleId?.name || '').toLowerCase();
    if (u.active && rName.includes('manager')) {
      const bList = [
        ...(u.branchId ? [u.branchId] : []),
        ...(Array.isArray(u.branchIds) ? u.branchIds : [])
      ];
      bList.forEach(rawB => {
        const bid = branchLookup.get(String(rawB)) || String(rawB);
        if (!branchManagersMap.has(bid)) branchManagersMap.set(bid, []);
        const arr = branchManagersMap.get(bid);
        if (!arr.some(m => m._id === uid)) arr.push({ _id: uid, name: u.name });
      });
    }
  });

  const mappedBranches = branches.map(b => {
    const idStr = b._id.toString();
    const mgrId = b.managerId ? b.managerId.toString() : null;
    const managers = [...(branchManagersMap.get(idStr) || [])];
    if (mgrId && managerNameMap.has(mgrId) && !managers.some(m => m._id === mgrId)) {
      managers.unshift({ _id: mgrId, name: managerNameMap.get(mgrId) });
    }
    return {
      _id: idStr,
      name: b.name,
      code: b.code,
      address: b.address || '',
      city: b.city || '',
      state: b.state || '',
      gstin: b.gstin || '',
      phone: b.phone || '',
      email: b.email || '',
      managerId: mgrId,
      managerName: mgrId ? (managerNameMap.get(mgrId) || '—') : (managers[0]?.name || '—'),
      managers,
      userCount: userCountMap.get(idStr) || 0,
      active: b.active !== false
    };
  });

  return {
    branches: mappedBranches,
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum) || 1
  };
};

export const fetchBranchById = async (id) => {
  if (!mongoose.isValidObjectId(id)) {
    const error = new Error('Invalid branch ID format');
    error.statusCode = 400;
    throw error;
  }

  const branch = await Branch.findById(id).lean();
  if (!branch) {
    const error = new Error('Branch not found');
    error.statusCode = 404;
    throw error;
  }

  let managerName = '—';
  if (branch.managerId) {
    if (mongoose.isValidObjectId(branch.managerId)) {
      const mgr = await User.findOne({ _id: branch.managerId, active: { $ne: false }, isHidden: { $ne: true } }).select('name').lean();
      if (mgr) managerName = mgr.name;
    }
  }

  const users = await User.find({ branchId: id, active: true }).select('name email roleId').lean();

  return {
    _id: branch._id.toString(),
    name: branch.name,
    code: branch.code,
    address: branch.address || '',
    city: branch.city || '',
    state: branch.state || '',
    gstin: branch.gstin || '',
    phone: branch.phone || '',
    email: branch.email || '',
    managerId: branch.managerId ? branch.managerId.toString() : null,
    managerName,
    userCount: users.length,
    users: users.map(u => ({ _id: u._id.toString(), name: u.name, email: u.email })),
    active: branch.active !== false
  };
};

const extractBranchDistricts = (b) => {
  const set = new Set();
  if (Array.isArray(b.cities)) b.cities.forEach(c => c && set.add(String(c).trim().toLowerCase()));
  if (Array.isArray(b.areas)) {
    b.areas.forEach(a => (a.districts || []).forEach(d => d && set.add(String(d).trim().toLowerCase())));
  }
  if (b.city) {
    String(b.city).split(',').map(s => s.trim()).filter(Boolean).forEach(c => set.add(c.toLowerCase()));
  }
  return set;
};

const validateUniqueBranchDistricts = async (districtsToCheck = [], excludeBranchId = null) => {
  const cleanDistricts = [...new Set(districtsToCheck.map(d => String(d || '').trim()).filter(Boolean))];
  if (cleanDistricts.length === 0) return;

  const query = excludeBranchId ? { _id: { $ne: excludeBranchId } } : {};
  const otherBranches = await Branch.find(query).select('name city cities areas').lean();
  for (const ob of otherBranches) {
    const obDistricts = extractBranchDistricts(ob);
    for (const d of cleanDistricts) {
      if (obDistricts.has(d.toLowerCase())) {
        const error = new Error(`${d} is already covered by ${ob.name} branch`);
        error.statusCode = 400;
        throw error;
      }
    }
  }
};

export const createNewBranch = async (data) => {
  const { name, code, address, city, cities, state, states, areas, gstin, phone, email, managerId } = data;
  let cleanCode = code ? code.toUpperCase().trim() : '';
  if (!cleanCode) {
    const prefix = (city || name || 'BR').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'BR';
    cleanCode = prefix;
    let counter = 1;
    while (await Branch.findOne({ code: cleanCode })) {
      cleanCode = `${prefix}${counter}`;
      counter++;
    }
  } else {
    const existing = await Branch.findOne({ code: cleanCode });
    if (existing) {
      const error = new Error(`Branch code '${cleanCode}' is already taken`);
      error.statusCode = 400;
      throw error;
    }
  }

  // Resolve managerId if it's U0 or Super Admin
  let resolvedManagerId = managerId || null;
  if (!resolvedManagerId || resolvedManagerId === 'U0' || resolvedManagerId === 'super_admin' || resolvedManagerId === 'admin') {
    const adminRole = await Role.findOne({ name: /^admin$/i }).select('_id').lean();
    const adminUser = await User.findOne({
      ...(adminRole ? { roleId: adminRole._id } : { email: 'rohang@meeraco.net' }),
      active: { $ne: false },
      isHidden: { $ne: true }
    }).sort({ createdAt: 1 }).lean();
    if (adminUser) resolvedManagerId = adminUser._id.toString();
  }

  const districtList = Array.isArray(cities) && cities.length > 0
    ? cities
    : (city ? String(city).split(',').map(s => s.trim()).filter(Boolean) : []);
  await validateUniqueBranchDistricts(districtList);

  const branch = await Branch.create({
    name: name.trim(),
    code: cleanCode,
    address: address || '',
    city: city || '',
    cities: districtList,
    state: state || '',
    states: Array.isArray(states) ? states : (state ? String(state).split(',').map(s => s.trim()).filter(Boolean) : []),
    areas: Array.isArray(areas) ? areas : [],
    gstin: gstin || '',
    phone: phone || '',
    email: email || '',
    managerId: resolvedManagerId,
    active: true
  });

  // Assign this branch to the manager's user record in MongoDB & resolve managerName
  let managerName = '—';
  if (resolvedManagerId) {
    if (mongoose.isValidObjectId(resolvedManagerId)) {
      await User.findByIdAndUpdate(resolvedManagerId, { $set: { branchId: branch._id } });
      const mgr = await User.findById(resolvedManagerId).select('name').lean();
      if (mgr) managerName = mgr.name;
    }
  }

  return {
    _id: branch._id.toString(),
    name: branch.name,
    code: branch.code,
    address: branch.address,
    city: branch.city,
    state: branch.state,
    gstin: branch.gstin,
    phone: branch.phone,
    email: branch.email,
    managerId: branch.managerId,
    managerName,
    active: branch.active
  };
};

export const updateExistingBranch = async (id, data) => {
  const existing = await Branch.findById(id);
  if (!existing) {
    const error = new Error('Branch not found');
    error.statusCode = 404;
    throw error;
  }

  const updateData = {};
  if (data.name) updateData.name = data.name.trim();
  if (data.code) {
    const cleanCode = data.code.toUpperCase().trim();
    const dup = await Branch.findOne({ code: cleanCode, _id: { $ne: id } });
    if (dup) {
      const error = new Error(`Branch code '${cleanCode}' is already taken`);
      error.statusCode = 400;
      throw error;
    }
    updateData.code = cleanCode;
  }
  if (typeof data.address !== 'undefined') updateData.address = data.address || '';
  if (data.city || Array.isArray(data.cities)) {
    const districtList = Array.isArray(data.cities) && data.cities.length > 0
      ? data.cities
      : (data.city ? String(data.city).split(',').map(s => s.trim()).filter(Boolean) : []);
    await validateUniqueBranchDistricts(districtList, id);
    if (data.city) updateData.city = data.city.trim();
    updateData.cities = districtList;
  }
  if (data.state) {
    updateData.state = data.state.trim();
    updateData.states = Array.isArray(data.states) ? data.states : String(data.state).split(',').map(s => s.trim()).filter(Boolean);
  }
  if (typeof data.gstin !== 'undefined') updateData.gstin = data.gstin || '';
  if (typeof data.phone !== 'undefined') updateData.phone = data.phone || '';
  if (typeof data.email !== 'undefined') updateData.email = data.email || '';
  if (typeof data.managerId !== 'undefined') {
    let resolvedManagerId = data.managerId || null;
    if (!resolvedManagerId || resolvedManagerId === 'U0' || resolvedManagerId === 'super_admin' || resolvedManagerId === 'admin') {
      const adminUser = await User.findOne({ email: 'owner@meeraco.demo' });
      if (adminUser) resolvedManagerId = adminUser._id.toString();
    }
    updateData.managerId = resolvedManagerId;
    if (resolvedManagerId && mongoose.isValidObjectId(resolvedManagerId)) {
      await User.findByIdAndUpdate(resolvedManagerId, { $set: { branchId: id } });
    }
  }
  if (typeof data.active !== 'undefined') updateData.active = Boolean(data.active);

  const updated = await Branch.findByIdAndUpdate(id, { $set: updateData }, { new: true }).lean();

  let managerName = '—';
  if (updated.managerId) {
    if (mongoose.isValidObjectId(updated.managerId)) {
      const mgr = await User.findById(updated.managerId).select('name').lean();
      if (mgr) managerName = mgr.name;
    }
  }

  return {
    _id: updated._id.toString(),
    name: updated.name,
    code: updated.code,
    address: updated.address,
    city: updated.city,
    state: updated.state,
    gstin: updated.gstin,
    phone: updated.phone,
    email: updated.email,
    managerId: updated.managerId,
    managerName,
    active: updated.active
  };
};

export const changeBranchStatus = async (id, active) => {
  const existing = await Branch.findById(id);
  if (!existing) {
    const error = new Error('Branch not found');
    error.statusCode = 404;
    throw error;
  }

  const updated = await Branch.findByIdAndUpdate(
    id,
    { $set: { active: Boolean(active) } },
    { new: true }
  ).lean();

  return {
    _id: updated._id.toString(),
    active: updated.active
  };
};

export const removeBranch = async (id) => {
  const branch = await Branch.findById(id);
  if (!branch) {
    const error = new Error('Branch not found');
    error.statusCode = 404;
    throw error;
  }

  // Unassign users from this branch so they are not orphaned
  await User.updateMany({ branchId: id }, { $set: { branchId: null } });

  await Branch.findByIdAndDelete(id);
  return { _id: id, name: branch.name };
};

export const isAdminUser = (user) => {
  const roleStr = String(
    (typeof user?.role === 'string' ? user.role : user?.role?.name || user?.role?.code) ||
    user?.roleName ||
    user?.roleId?.name ||
    ''
  ).toLowerCase();
  return roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner') || user?.email === 'owner@meeraco.demo';
};

export const extractUserAssignedBranchIds = (user) => {
  if (!user) return [];
  const rawList = [
    user.branchId,
    ...(Array.isArray(user.branchIds) ? user.branchIds : []),
    ...(Array.isArray(user.branches) ? user.branches : []),
    ...(Array.isArray(user.branch) ? user.branch : (user.branch ? [user.branch] : []))
  ];
  const ids = new Set();
  rawList.forEach(item => {
    const val = item?._id || item?.id || item;
    if (val && mongoose.Types.ObjectId.isValid(String(val))) {
      ids.add(String(val));
    }
  });
  return Array.from(ids);
};

export const fetchMyBranches = async (user) => {
  if (isAdminUser(user)) {
    const all = await Branch.find({ active: { $ne: false } })
      .select('_id name state')
      .sort({ name: 1 })
      .lean();
    return all.map(b => ({ _id: b._id.toString(), name: b.name, state: b.state || '' }));
  }

  const userIdStr = String(user?._id || user?.id || user?.userId || '').trim();
  const assignedIds = extractUserAssignedBranchIds(user).map(id => new mongoose.Types.ObjectId(id));
  const orClauses = [];
  if (assignedIds.length > 0) {
    orClauses.push({ _id: { $in: assignedIds } });
  }
  if (userIdStr) {
    orClauses.push({ managerId: userIdStr });
  }
  if (orClauses.length === 0) return [];

  const assigned = await Branch.find({ active: { $ne: false }, $or: orClauses })
    .select('_id name state')
    .sort({ name: 1 })
    .lean();
  return assigned.map(b => ({ _id: b._id.toString(), name: b.name, state: b.state || '' }));
};
