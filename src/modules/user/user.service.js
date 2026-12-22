import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { User, Role, Lead, Branch } from '../../models/index.js';

export const fetchUsers = async ({ roleId, branchId, active, search, page = 1, limit = 50, user = null } = {}) => {
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Number(limit) || 50);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (roleId) query.roleId = roleId;
  if (branchId) query.branchId = branchId;
  if (typeof active !== 'undefined' && active !== '') {
    query.active = active === 'true' || active === true;
  }

  const andConditions = [];
  if (search && search.trim()) {
    const s = search.trim();
    andConditions.push({
      $or: [
        { name: { $regex: s, $options: 'i' } },
        { email: { $regex: s, $options: 'i' } },
        { mobile: { $regex: s, $options: 'i' } }
      ]
    });
  }

  if (user) {
    const roleStr = String(
      (typeof user?.role === 'string' ? user.role : user?.role?.name || user?.role?.code) ||
      user?.roleName ||
      user?.roleId?.name ||
      ''
    ).toLowerCase();
    const isAdmin = roleStr.includes('admin') || roleStr.includes('super') || roleStr.includes('owner');
    if (!isAdmin) {
      const uidStr = String(user._id || user.id || user.userId || '');
      const rawBranchIds = [
        ...(Array.isArray(user.branchIds) ? user.branchIds : []),
        ...(Array.isArray(user.branches) ? user.branches : []),
        user.branchId
      ]
        .map(b => String(b?._id || b?.id || b || '').trim())
        .filter(id => mongoose.Types.ObjectId.isValid(id));
      const uniqueObjIds = [...new Set(rawBranchIds)].map(id => new mongoose.Types.ObjectId(id));
      const scopeOr = [];
      if (uniqueObjIds.length > 0) {
        scopeOr.push({ branchId: { $in: uniqueObjIds } });
        scopeOr.push({ branchIds: { $in: uniqueObjIds } });
      }
      if (mongoose.Types.ObjectId.isValid(uidStr)) {
        scopeOr.push({ _id: new mongoose.Types.ObjectId(uidStr) });
      }
      if (scopeOr.length > 0) {
        andConditions.push({ $or: scopeOr });
      }
    }
  }

  query.isHidden = { $ne: true };
  if (andConditions.length > 0) {
    query.$and = andConditions;
  }

  const [total, users, adminRoleDoc] = await Promise.all([
    User.countDocuments(query),
    User.find(query)
      .populate('roleId', 'name scope isSystem')
      .populate('branchId', 'name code')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    Role.findOne({ name: 'Admin' }).select('_id').lean()
  ]);

  const adminRoleId = adminRoleDoc?._id?.toString() || '6af554226700ac211f33d32a';

  // Collect all managers to resolve names
  const managerIds = [...new Set(users.map(u => u.managerId).filter(Boolean))];
  const validObjectIds = managerIds.filter(id => mongoose.isValidObjectId(id));
  const userManagers = validObjectIds.length > 0 
    ? await User.find({ _id: { $in: validObjectIds } }).select('name email').lean()
    : [];

  const managerNameMap = new Map();
  userManagers.forEach(m => managerNameMap.set(m._id.toString(), m.name));

  const allBranches = await Branch.find({ isDeleted: { $ne: true } }).select('_id name managerId headId managers').lean();

  const mappedUsers = users.map(u => {
    const uidStr = u._id.toString();
    const userBranchMap = new Map();
    if (u.branchId?._id) {
      userBranchMap.set(u.branchId._id.toString(), { _id: u.branchId._id.toString(), name: u.branchId.name });
    }
    const extraUserBranchIds = [
      ...(Array.isArray(u.branchIds) ? u.branchIds : []),
      ...(Array.isArray(u.branches) ? u.branches : [])
    ].map(b => String(b?._id || b?.id || b || '')).filter(Boolean);
    allBranches.forEach(b => {
      const bid = b._id.toString();
      const isMgr = String(b.managerId || '') === uidStr ||
        String(b.headId || '') === uidStr ||
        (Array.isArray(b.managers) && b.managers.some(m => String(m) === uidStr)) ||
        extraUserBranchIds.includes(bid);
      if (isMgr && !userBranchMap.has(bid)) {
        userBranchMap.set(bid, { _id: bid, name: b.name });
      }
    });
    const userBranches = [...userBranchMap.values()];
    const mgrIdStr = u.managerId?.toString();
    const reportsToName = mgrIdStr ? (managerNameMap.get(mgrIdStr) || (typeof u.managerId === 'object' ? u.managerId.name : null)) : null;

    const resolvedRoleId = (u.roleId?._id || u.roleId)?.toString();
    const finalRoleId = (resolvedRoleId && resolvedRoleId !== 'admin') ? resolvedRoleId : adminRoleId;

    return {
      _id: u._id.toString(),
      name: u.name,
      email: u.email,
      mobile: u.mobile,
      roleId: finalRoleId,
      roleName: u.roleId?.name || (finalRoleId === adminRoleId ? 'Admin' : 'User'),
      branchId: u.branchId?._id?.toString() || null,
      branchName: u.branchId?.name || '—',
      branchIds: userBranches.map(b => b._id),
      branches: userBranches,
      managerId: mgrIdStr || null,
      reportsTo: reportsToName,
      active: u.active,
      districts: u.districts || [],
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt || null
    };
  });

  return {
    users: mappedUsers,
    total,
    pageNum,
    limitNum,
    totalPages: Math.ceil(total / limitNum)
  };
};

export const createNewUser = async (data) => {
  const { name, email, mobile, phone, roleId, roleName, branchId, managerId, districts, active } = data;

  const cleanEmail = email.toLowerCase().trim();
  const existingEmail = await User.findOne({ email: cleanEmail });
  if (existingEmail) {
    const error = new Error('A user with this email address already exists');
    error.statusCode = 400;
    throw error;
  }

  const cleanMobile = (mobile || phone || '').trim();
  if (cleanMobile) {
    const existingMobile = await User.findOne({
      $or: [{ mobile: cleanMobile }, { phone: cleanMobile }]
    });
    if (existingMobile) {
      const error = new Error('A user with this mobile number already exists');
      error.statusCode = 400;
      throw error;
    }
  }

  // Safely resolve roleId to a valid MongoDB Role ObjectId
  let resolvedRoleId = roleId;
  if (!resolvedRoleId || !mongoose.isValidObjectId(resolvedRoleId)) {
    const searchRole = (roleName || roleId || '').trim();
    if (searchRole) {
      const lower = searchRole.toLowerCase();
      let roleDoc = await Role.findOne({
        $or: [
          { name: new RegExp(`^${searchRole}$`, 'i') },
          { name: new RegExp(`^${searchRole.replace(/_/g, ' ')}$`, 'i') }
        ]
      });

      if (!roleDoc) {
        if (lower.includes('admin') || lower.includes('owner')) {
          roleDoc = await Role.findOne({ name: 'Admin' });
        } else if (lower.includes('manager') || lower.includes('head')) {
          roleDoc = await Role.findOne({ name: 'Sales Manager' });
        } else if (lower.includes('executive') || lower.includes('sales')) {
          roleDoc = await Role.findOne({ name: 'Sales Executive' });
        }
      }

      if (roleDoc) {
        resolvedRoleId = roleDoc._id;
      }
    }
  }

  // Fallback to first available role if still not valid ObjectId
  if (!resolvedRoleId || !mongoose.isValidObjectId(resolvedRoleId)) {
    const fallbackRole = await Role.findOne({ name: 'Sales Executive' }) || await Role.findOne();
    if (fallbackRole) {
      resolvedRoleId = fallbackRole._id;
    }
  }

  if (!resolvedRoleId) {
    const error = new Error('Valid role is required');
    error.statusCode = 400;
    throw error;
  }

  // Resolve managerId if it's U0 or Super Admin / Admin
  let resolvedManagerId = managerId || null;
  if (resolvedManagerId === 'U0' || resolvedManagerId === 'super_admin' || resolvedManagerId === 'admin') {
    const adminUser = await User.findOne({ email: 'owner@meeraco.demo' });
    if (adminUser) resolvedManagerId = adminUser._id.toString();
  }

  // Resolve branchId to a valid MongoDB Branch ObjectId
  let resolvedBranchId = null;
  if (branchId) {
    if (mongoose.isValidObjectId(branchId)) {
      resolvedBranchId = branchId;
    } else {
      const bCode = branchId === 'B1' ? 'DEL' : branchId === 'B2' ? 'MUM' : branchId === 'B3' ? 'BLR' : String(branchId).toUpperCase();
      const { Branch } = await import('../../models/branch.model.js');
      const br = await Branch.findOne({ $or: [{ code: bCode }, { name: new RegExp(branchId, 'i') }] });
      if (br) resolvedBranchId = br._id;
    }
  }

  const userMobile = (mobile || phone || '').trim() || `9${Math.floor(100000000 + Math.random() * 900000000)}`;

  const newUser = await User.create({
    name: name.trim(),
    email: cleanEmail,
    mobile: userMobile,
    roleId: resolvedRoleId,
    branchId: resolvedBranchId,
    managerId: resolvedManagerId,
    districts: districts || [],
    active: typeof active === 'boolean' ? active : true,
    lastLoginAt: null,
    loginCount: 0
  });

  const populated = await User.findById(newUser._id)
    .populate('roleId', 'name scope')
    .populate('branchId', 'name code')
    .lean();

  if ((populated?.roleId?.name || '').toLowerCase().includes('manager') && populated?.branchId?._id) {
    await Branch.findByIdAndUpdate(populated.branchId._id, {
      $set: { managerId: populated._id.toString() }
    });
  }

  let reportsToName = null;
  if (resolvedManagerId) {
    if (mongoose.isValidObjectId(resolvedManagerId)) {
      const mgr = await User.findById(resolvedManagerId).select('name').lean();
      reportsToName = mgr?.name || null;
    }
  }

  return {
    _id: populated._id.toString(),
    name: populated.name,
    email: populated.email,
    mobile: populated.mobile,
    roleId: populated.roleId?._id?.toString(),
    roleName: populated.roleId?.name,
    branchId: populated.branchId?._id?.toString(),
    branchName: populated.branchId?.name || '—',
    managerId: resolvedManagerId ? resolvedManagerId.toString() : null,
    reportsTo: reportsToName,
    active: populated.active,
    lastLoginAt: populated.lastLoginAt || null
  };
};

export const updateExistingUser = async (id, data) => {
  const existing = await User.findById(id);
  if (!existing) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  const updateData = {};
  if (data.name) updateData.name = data.name.trim();
  if (data.email) {
    const cleanEmail = data.email.toLowerCase().trim();
    const existingEmail = await User.findOne({
      _id: { $ne: id },
      email: cleanEmail
    });
    if (existingEmail) {
      const error = new Error('A user with this email address already exists');
      error.statusCode = 400;
      throw error;
    }
    updateData.email = cleanEmail;
  }
  const cleanMobile = (data.mobile || data.phone || '').trim();
  if (cleanMobile) {
    const existingMobile = await User.findOne({
      _id: { $ne: id },
      $or: [{ mobile: cleanMobile }, { phone: cleanMobile }]
    });
    if (existingMobile) {
      const error = new Error('A user with this mobile number already exists');
      error.statusCode = 400;
      throw error;
    }
    updateData.mobile = cleanMobile;
  }
  if (typeof data.active !== 'undefined') updateData.active = Boolean(data.active);
  if (typeof data.branchId !== 'undefined') {
    let resolvedBranchId = null;
    if (data.branchId) {
      if (mongoose.isValidObjectId(data.branchId)) {
        resolvedBranchId = data.branchId;
      } else {
        const bCode = data.branchId === 'B1' ? 'DEL' : data.branchId === 'B2' ? 'MUM' : data.branchId === 'B3' ? 'BLR' : String(data.branchId).toUpperCase();
        const { Branch } = await import('../../models/branch.model.js');
        const br = await Branch.findOne({ $or: [{ code: bCode }, { name: new RegExp(data.branchId, 'i') }] });
        if (br) resolvedBranchId = br._id;
      }
    }
    updateData.branchId = resolvedBranchId;
  }
  if (Array.isArray(data.branchIds)) {
    updateData.branchIds = data.branchIds.filter(bid => mongoose.isValidObjectId(bid));
  }
  if (typeof data.managerId !== 'undefined') {
    let resolvedManagerId = data.managerId || null;
    if (resolvedManagerId === 'U0' || resolvedManagerId === 'super_admin' || resolvedManagerId === 'admin') {
      const adminUser = await User.findOne({ email: 'owner@meeraco.demo' });
      if (adminUser) resolvedManagerId = adminUser._id.toString();
    }
    updateData.managerId = resolvedManagerId;
  }
  if (data.districts) updateData.districts = data.districts;

  if (data.roleId || data.roleName) {
    let resolvedUpdateRoleId = data.roleId;
    if (!resolvedUpdateRoleId || !mongoose.isValidObjectId(resolvedUpdateRoleId)) {
      const searchRole = (data.roleName || data.roleId || '').trim();
      if (searchRole) {
        const lower = searchRole.toLowerCase();
        let roleDoc = await Role.findOne({
          $or: [
            { name: new RegExp(`^${searchRole}$`, 'i') },
            { name: new RegExp(`^${searchRole.replace(/_/g, ' ')}$`, 'i') }
          ]
        });

        if (!roleDoc) {
          if (lower.includes('admin') || lower.includes('owner')) {
            roleDoc = await Role.findOne({ name: 'Admin' });
          } else if (lower.includes('manager') || lower.includes('head')) {
            roleDoc = await Role.findOne({ name: 'Sales Manager' });
          } else if (lower.includes('executive') || lower.includes('sales')) {
            roleDoc = await Role.findOne({ name: 'Sales Executive' });
          }
        }

        if (roleDoc) {
          resolvedUpdateRoleId = roleDoc._id;
        }
      }
    }

    if (resolvedUpdateRoleId && mongoose.isValidObjectId(resolvedUpdateRoleId)) {
      updateData.roleId = resolvedUpdateRoleId;
    }
  }

  const updated = await User.findByIdAndUpdate(id, { $set: updateData }, { new: true })
    .populate('roleId', 'name scope')
    .populate('branchId', 'name code')
    .lean();

  if ((updated?.roleId?.name || '').toLowerCase().includes('manager')) {
    if (Array.isArray(updateData.branchIds)) {
      await Branch.updateMany(
        { managerId: updated._id.toString(), _id: { $nin: updateData.branchIds } },
        { $set: { managerId: null } }
      );
      if (updateData.branchIds.length > 0) {
        await Branch.updateMany(
          { _id: { $in: updateData.branchIds } },
          { $set: { managerId: updated._id.toString() } }
        );
      }
    } else if (updated?.branchId?._id) {
      await Branch.findByIdAndUpdate(updated.branchId._id, {
        $set: { managerId: updated._id.toString() }
      });
    }
  }

  let reportsToName = null;
  const currentMgrId = updated.managerId;
  if (currentMgrId) {
    if (mongoose.isValidObjectId(currentMgrId)) {
      const mgr = await User.findById(currentMgrId).select('name').lean();
      reportsToName = mgr?.name || null;
    }
  }

  return {
    _id: updated._id.toString(),
    name: updated.name,
    email: updated.email,
    mobile: updated.mobile,
    roleId: updated.roleId?._id?.toString(),
    roleName: updated.roleId?.name,
    branchId: updated.branchId?._id?.toString(),
    branchName: updated.branchId?.name || 'â€”',
    managerId: currentMgrId ? currentMgrId.toString() : null,
    reportsTo: reportsToName,
    active: updated.active,
    lastLoginAt: updated.lastLoginAt || null
  };
};

export const changeUserStatus = async (id, active, reassignToUserId) => {
  const existing = await User.findById(id);
  if (!existing) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  if (!active && reassignToUserId) {
    await Lead.updateMany(
      { assignedToId: id, status: { $nin: ['Won', 'Lost', 'Dropped'] } },
      { $set: { assignedToId: reassignToUserId } }
    );
  }

  const updated = await User.findByIdAndUpdate(
    id,
    { $set: { active: Boolean(active) } },
    { new: true, select: 'name email active' }
  );

  return updated;
};

export const removeUser = async (id, currentUserId) => {
  if (currentUserId && String(id) === String(currentUserId)) {
    const error = new Error('You cannot delete your own account.');
    error.statusCode = 400;
    throw error;
  }

  const existing = await User.findById(id);
  if (!existing) {
    const error = new Error('User not found');
    error.statusCode = 404;
    throw error;
  }

  // Prevent deleting superadmin / owner
  if (existing.email === 'owner@meeraco.demo') {
    const error = new Error('Super admin / owner account cannot be deleted.');
    error.statusCode = 400;
    throw error;
  }

  // Unset managerId for anyone reporting to this user
  await User.updateMany({ managerId: id }, { $set: { managerId: null } });

  await User.findByIdAndDelete(id);
  return { id, name: existing.name };
};

export const fetchBranchStateAssignees = async ({ branchId } = {}) => {
  let selectedBranch = null;
  if (branchId) {
    const rawStr = String(branchId).trim();
    if (mongoose.Types.ObjectId.isValid(rawStr)) {
      selectedBranch = await Branch.findById(rawStr).select('_id name code state managerId').lean();
    } else if (rawStr) {
      const escaped = rawStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      selectedBranch = await Branch.findOne({
        $or: [
          { code: new RegExp(`^${escaped}$`, 'i') },
          { name: new RegExp(`^${escaped}$`, 'i') }
        ]
      }).select('_id name code state managerId').lean();
    }
  }

  const users = await User.find({ active: { $ne: false }, isHidden: { $ne: true } })
    .select('_id name email roleId branchId branchIds')
    .populate('roleId', 'name')
    .sort({ name: 1 })
    .lean();

  const selectedIdStr = selectedBranch?._id ? selectedBranch._id.toString() : (branchId ? String(branchId) : '');
  const branchHeadIdStr = selectedBranch?.managerId ? String(selectedBranch.managerId?._id || selectedBranch.managerId) : '';

  return users
    .filter(u => {
      const rName = String(u.roleId?.name || '').toLowerCase();
      const isUserAdmin = rName.includes('admin') || rName.includes('super') || u.email === 'owner@meeraco.demo';
      // Admin is always included across all branches
      if (isUserAdmin) return true;
      if (!selectedIdStr) return true;

      const uIdStr = u._id.toString();
      if (branchHeadIdStr && uIdStr === branchHeadIdStr) return true;
      if (u.branchId && u.branchId.toString() === selectedIdStr) return true;
      if (Array.isArray(u.branchIds) && u.branchIds.some(bid => String(bid) === selectedIdStr)) return true;
      return false;
    })
    .map(u => ({
      _id: u._id.toString(),
      name: u.name,
      email: u.email,
      roleName: u.roleId?.name || 'Sales Executive',
      branchId: u.branchId ? u.branchId.toString() : null,
      branchIds: Array.isArray(u.branchIds) ? u.branchIds.map(id => id.toString()) : []
    }));
};
