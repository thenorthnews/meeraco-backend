import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { User, Role, Lead, SuperAdmin } from '../../models/index.js';

export const fetchUsers = async ({ roleId, branchId, active, search, page = 1, limit = 50 }) => {
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Number(limit) || 50);
  const skip = (pageNum - 1) * limitNum;

  const query = {};
  if (roleId) query.roleId = roleId;
  if (branchId) query.branchId = branchId;
  if (typeof active !== 'undefined' && active !== '') {
    query.active = active === 'true' || active === true;
  }
  if (search && search.trim()) {
    const s = search.trim();
    query.$or = [
      { name: { $regex: s, $options: 'i' } },
      { email: { $regex: s, $options: 'i' } },
      { mobile: { $regex: s, $options: 'i' } }
    ];
  }

  const [total, users, superAdmins, adminRoleDoc] = await Promise.all([
    User.countDocuments(query),
    User.find(query)
      .populate('roleId', 'name scope isSystem')
      .populate('branchId', 'name code')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    SuperAdmin.find().select('name email mobile lastLoginAt createdAt').lean(),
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
  superAdmins.forEach(sa => {
    managerNameMap.set(sa._id.toString(), sa.name);
    managerNameMap.set('U0', sa.name);
    managerNameMap.set('super_admin', sa.name);
    managerNameMap.set('admin', sa.name);
  });

  const mappedUsers = users.map(u => {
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
      managerId: mgrIdStr || null,
      reportsTo: reportsToName,
      active: u.active,
      mobileAccess: u.mobileAccess,
      districts: u.districts || [],
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt || null
    };
  });

  const superAdminList = (!roleId && !branchId && pageNum === 1) ? superAdmins.map(sa => ({
    _id: sa._id.toString(),
    name: sa.name ? sa.name.replace(/sxsxsxdcdc/gi, '').replace(/\(Owner\)/gi, '').trim() || 'Meera Rao' : 'Meera Rao',
    email: sa.email,
    mobile: sa.mobile || '9000000000',
    roleId: adminRoleId,
    roleName: 'Admin',
    branchId: null,
    branchName: 'Bengaluru',
    managerId: null,
    reportsTo: '—',
    active: true,
    mobileAccess: true,
    districts: [],
    createdAt: sa.createdAt || new Date(0),
    lastLoginAt: sa.lastLoginAt || null
  })) : [];

  return {
    users: [...superAdminList, ...mappedUsers],
    total: total + superAdminList.length,
    pageNum,
    limitNum,
    totalPages: Math.ceil((total + superAdminList.length) / limitNum)
  };
};

export const createNewUser = async (data) => {
  const { name, email, password, mobile, phone, roleId, roleName, branchId, managerId, districts, active, mobileAccess } = data;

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
    const sa = await SuperAdmin.findOne();
    if (sa) resolvedManagerId = sa._id.toString();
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
  const passwordHash = await bcrypt.hash(password || 'meeraco@123', 10);

  const newUser = await User.create({
    name: name.trim(),
    email: cleanEmail,
    password: passwordHash,
    mobile: userMobile,
    roleId: resolvedRoleId,
    branchId: resolvedBranchId,
    managerId: resolvedManagerId,
    districts: districts || [],
    active: typeof active === 'boolean' ? active : true,
    mobileAccess: typeof mobileAccess === 'boolean' ? mobileAccess : true,
    lastLoginAt: new Date()
  });

  const populated = await User.findById(newUser._id)
    .populate('roleId', 'name scope')
    .populate('branchId', 'name code')
    .lean();

  let reportsToName = null;
  if (resolvedManagerId) {
    if (mongoose.isValidObjectId(resolvedManagerId)) {
      const mgr = await User.findById(resolvedManagerId).select('name').lean()
        || await SuperAdmin.findById(resolvedManagerId).select('name').lean();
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
    branchName: populated.branchId?.name || 'â€”',
    managerId: resolvedManagerId ? resolvedManagerId.toString() : null,
    reportsTo: reportsToName,
    active: populated.active,
    mobileAccess: populated.mobileAccess,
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
  if (typeof data.mobileAccess !== 'undefined') updateData.mobileAccess = Boolean(data.mobileAccess);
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
  if (typeof data.managerId !== 'undefined') {
    let resolvedManagerId = data.managerId || null;
    if (resolvedManagerId === 'U0' || resolvedManagerId === 'super_admin' || resolvedManagerId === 'admin') {
      const sa = await SuperAdmin.findOne();
      if (sa) resolvedManagerId = sa._id.toString();
    }
    updateData.managerId = resolvedManagerId;
  }
  if (data.districts) updateData.districts = data.districts;

  if (data.password && data.password.trim()) {
    updateData.password = await bcrypt.hash(data.password, 10);
  }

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

  let reportsToName = null;
  const currentMgrId = updated.managerId;
  if (currentMgrId) {
    if (mongoose.isValidObjectId(currentMgrId)) {
      const mgr = await User.findById(currentMgrId).select('name').lean()
        || await SuperAdmin.findById(currentMgrId).select('name').lean();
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
    mobileAccess: updated.mobileAccess,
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
