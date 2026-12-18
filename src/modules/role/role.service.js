import mongoose from 'mongoose';
import { Role, User } from '../../models/index.js';

const MODULES = [
  'dashboard', 'leads', 'reassign', 'customers', 'follow_ups', 'quotations', 'reports',
  'users', 'roles', 'branches', 'lead_setup', 'assignment', 'import', 'catalogue',
  'quotation_settings', 'reminder_settings', 'report_access', 'integration', 'audit', 'mobile_access', 'general_settings'
];

export const permissionsToMatrix = (permKeys = []) => {
  const has = k => Array.isArray(permKeys) && permKeys.includes(k);
  const matrix = {};

  MODULES.forEach(m => {
    matrix[m] = { view: false, create: false, edit: false, delete: false, export: false };
  });

  if (has('view_assigned_leads') || has('view_all_leads')) {
    ['dashboard', 'leads', 'follow_ups', 'quotations', 'catalogue', 'customers'].forEach(m => {
      if (matrix[m]) matrix[m].view = true;
    });
  }

  if (has('create_edit_leads')) {
    ['leads', 'customers', 'follow_ups', 'quotations'].forEach(m => {
      if (matrix[m]) {
        matrix[m].create = true;
        matrix[m].edit = true;
      }
    });
  }

  if (has('reassign_leads')) {
    if (matrix.leads) matrix.leads.edit = true;
    if (matrix.reassign) {
      matrix.reassign.view = true;
      matrix.reassign.edit = true;
    }
  }

  if (has('approve_discounts')) {
    if (matrix.quotations) matrix.quotations.edit = true;
  }

  if (has('manage_team')) {
    if (matrix.users) matrix.users = { view: true, create: true, edit: true, delete: true, export: true };
    if (matrix.branches) matrix.branches.view = true;
    if (matrix.roles) matrix.roles = { view: true, create: true, edit: true, delete: false, export: true };
    if (matrix.general_settings) matrix.general_settings = { view: true, create: true, edit: true, delete: false, export: false };
  }

  if (has('manage_products') || has('add_products') || has('edit_products') || has('delete_products')) {
    if (matrix.catalogue) {
      matrix.catalogue.view = true;
      matrix.catalogue.create = true;
      matrix.catalogue.edit = true;
      matrix.catalogue.delete = true;
    }
  }

  if (has('manage_branches') || has('add_branches') || has('edit_branches') || has('delete_branches')) {
    if (matrix.branches) {
      matrix.branches.view = true;
      matrix.branches.create = true;
      matrix.branches.edit = true;
      matrix.branches.delete = true;
    }
  }

  if (has('export_reports')) {
    if (matrix.reports) matrix.reports = { view: true, create: true, edit: true, delete: false, export: true };
    ['leads', 'customers', 'quotations'].forEach(m => {
      if (matrix[m]) matrix[m].export = true;
    });
  }

  return matrix;
};

export const CANONICAL_PERMISSIONS = [
  'view_assigned_leads',
  'view_all_leads',
  'create_edit_leads',
  'reassign_leads',
  'approve_discounts',
  'manage_team',
  'export_reports',
  'manage_products',
  'manage_branches',
  'view_general'
];

export const getSimplifiedPermissions = (permissionsList = []) => {
  const permSet = new Set(Array.isArray(permissionsList) ? permissionsList : []);
  const result = {};
  for (const perm of CANONICAL_PERMISSIONS) {
    result[perm] = permSet.has(perm);
  }
  return result;
};

export const formatRole = (r) => {
  if (!r) return null;
  const permissionsList = Array.isArray(r.permissionsList)
    ? r.permissionsList
    : (r.simplifiedPermissions && typeof r.simplifiedPermissions === 'object'
        ? Object.keys(r.simplifiedPermissions).filter(k => Boolean(r.simplifiedPermissions[k]))
        : []);
  return {
    _id: (r._id || r.id).toString(),
    name: r.name,
    isSystem: Boolean(r.isSystem),
    simplifiedPermissions: getSimplifiedPermissions(permissionsList),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt
  };
};

export const fetchAllRoles = async () => {
  let roles = await Role.find().sort({ createdAt: 1 }).lean();

  if (roles.length === 0) {
    const defaultRoles = [
      {
        name: 'Admin',
        description: 'System Administrator with branch and team management rights.',
        scope: 'all',
        isSystem: true,
        permissionsList: ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts', 'manage_team', 'export_reports']
      },
      {
        name: 'Sales Manager',
        description: 'Branch or territory manager with pipeline access.',
        scope: 'districts',
        isSystem: true,
        permissionsList: ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts']
      },
      {
        name: 'Sales Executive',
        description: 'Individual sales rep handling assigned leads.',
        scope: 'own',
        isSystem: true,
        permissionsList: ['view_assigned_leads', 'create_edit_leads']
      }
    ];

    for (const dr of defaultRoles) {
      await Role.create(dr);
    }
    roles = await Role.find().sort({ createdAt: 1 }).lean();
  }

  // Ensure all existing roles in MongoDB have permissionsList populated
  for (const r of roles) {
    if (!Array.isArray(r.permissionsList)) {
      let defaultPerms = [];
      const norm = (r.name || '').toLowerCase();
      if (norm.includes('admin')) {
        defaultPerms = ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts', 'manage_team', 'export_reports'];
      } else if (norm.includes('manager')) {
        defaultPerms = ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts'];
      } else {
        defaultPerms = ['view_assigned_leads', 'create_edit_leads'];
      }
      r.permissionsList = defaultPerms;
      Role.findByIdAndUpdate(r._id, { $set: { permissionsList: defaultPerms } }).catch(() => {});
    }
  }

  const results = roles.map(r => formatRole(r));

  // Ensure Admin is always present
  if (!results.some(r => r.name === 'Admin')) {
    results.unshift(formatRole({
      _id: 'admin',
      name: 'Admin',
      isSystem: true,
      permissionsList: ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts', 'manage_team', 'export_reports']
    }));
  }

  // Canonical sort: Admin, Sales Manager, Sales Executive, followed by custom roles
  const ORDER = ['Admin', 'Sales Manager', 'Sales Executive'];
  results.sort((a, b) => {
    const idxA = ORDER.indexOf(a.name);
    const idxB = ORDER.indexOf(b.name);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.name.localeCompare(b.name);
  });

  return results;
};

export const fetchRoleById = async (id) => {
  let role = null;
  const idStr = String(id || '').trim();

  if (idStr === 'super_admin' || idStr === 'admin') {
    role = await Role.findOne({ name: 'Admin' }).lean();
  }
  if (!role && mongoose.isValidObjectId(idStr)) {
    role = await Role.findById(idStr).lean();
  }
  if (!role) {
    const cleanName = idStr.replace(/_/g, ' ');
    role = await Role.findOne({
      $or: [
        { name: new RegExp(`^${idStr}$`, 'i') },
        { name: new RegExp(`^${cleanName}$`, 'i') }
      ]
    }).lean();
  }
  if (!role) {
    const error = new Error(`Role with ID '${idStr}' not found`);
    error.statusCode = 404;
    throw error;
  }

  return formatRole(role);
};

export const resolveScope = (name = '', permissionsList = [], explicitScope = null) => {
  const norm = (name || '').toLowerCase().trim();
  if (norm === 'admin' || norm === 'super admin' || norm === 'super_admin') {
    return 'all';
  }
  if (explicitScope && ['all', 'districts', 'own'].includes(explicitScope)) {
    return explicitScope;
  }
  if (Array.isArray(permissionsList) && permissionsList.includes('view_all_leads')) {
    return 'districts';
  }
  return 'own';
};

export const createRole = async (data) => {
  const existing = await Role.findOne({ name: data.name.trim() });
  if (existing) {
    const error = new Error(`Role '${data.name}' already exists`);
    error.statusCode = 400;
    throw error;
  }

  let permissionsList = [];
  if (data.simplifiedPermissions && typeof data.simplifiedPermissions === 'object') {
    permissionsList = Object.keys(data.simplifiedPermissions).filter(k => Boolean(data.simplifiedPermissions[k]));
  } else if (Array.isArray(data.permissionsList)) {
    permissionsList = data.permissionsList;
  }
  const scope = resolveScope(data.name, permissionsList, data.scope);
  const simplifiedPermissions = getSimplifiedPermissions(permissionsList);

  const role = await Role.create({
    name: data.name.trim(),
    scope,
    isSystem: false,
    permissionsList,
    simplifiedPermissions
  });

  return await fetchRoleById(role._id);
};

export const updateRole = async (id, data) => {
  let role = null;
  const idStr = String(id || '').trim();
  if (idStr === 'admin' || idStr === 'super_admin') {
    role = await Role.findOne({ name: 'Admin' });
  } else if (mongoose.isValidObjectId(idStr)) {
    role = await Role.findById(idStr);
  } else {
    const cleanName = idStr.replace(/_/g, ' ');
    role = await Role.findOne({
      $or: [
        { name: new RegExp(`^${idStr}$`, 'i') },
        { name: new RegExp(`^${cleanName}$`, 'i') }
      ]
    });
  }

  if (!role) {
    const error = new Error('Role not found');
    error.statusCode = 404;
    throw error;
  }

  const updateFields = {};
  if (data.name && (!role.isSystem || role.name !== 'Admin')) {
    updateFields.name = data.name.trim();
  }
  let targetPerms = null;
  if (data.simplifiedPermissions && typeof data.simplifiedPermissions === 'object') {
    targetPerms = Object.keys(data.simplifiedPermissions).filter(k => Boolean(data.simplifiedPermissions[k]));
  } else if (Array.isArray(data.permissionsList)) {
    targetPerms = data.permissionsList;
  }

  if (targetPerms !== null) {
    updateFields.permissionsList = targetPerms;
    updateFields.simplifiedPermissions = getSimplifiedPermissions(targetPerms);
  }

  const targetName = updateFields.name || role.name;
  const currentPerms = targetPerms !== null ? targetPerms : (role.permissionsList || []);
  updateFields.scope = resolveScope(targetName, currentPerms, data.scope);

  await Role.findByIdAndUpdate(role._id, { $set: updateFields }, { new: true });
  return await fetchRoleById(role._id);
};

export const updateRolePermission = async (roleId, data) => {
  let role = null;
  const idStr = String(roleId || '').trim();
  if (idStr === 'admin' || idStr === 'super_admin') {
    role = await Role.findOne({ name: 'Admin' });
  } else if (mongoose.isValidObjectId(idStr)) {
    role = await Role.findById(idStr);
  } else {
    const cleanName = idStr.replace(/_/g, ' ');
    role = await Role.findOne({
      $or: [
        { name: new RegExp(`^${idStr}$`, 'i') },
        { name: new RegExp(`^${cleanName}$`, 'i') }
      ]
    });
  }

  if (!role) {
    const error = new Error('Role not found');
    error.statusCode = 404;
    throw error;
  }

  // Update permissionsList or simplifiedPermissions if supplied (applies to ALL roles, including Admin)
  const updateFields = {};
  if (Array.isArray(data.permissionsList)) {
    updateFields.permissionsList = data.permissionsList;
    updateFields.simplifiedPermissions = getSimplifiedPermissions(data.permissionsList);
  }
  if (data.simplifiedPermissions && typeof data.simplifiedPermissions === 'object') {
    const perms = Object.keys(data.simplifiedPermissions).filter(k => Boolean(data.simplifiedPermissions[k]));
    updateFields.permissionsList = perms;
    updateFields.simplifiedPermissions = getSimplifiedPermissions(perms);
  }

  if (Object.keys(updateFields).length > 0) {
    await Role.findByIdAndUpdate(role._id, { $set: updateFields }, { new: true });
  }

  return await fetchRoleById(role._id);
};

export const deleteRole = async (id) => {
  let role = null;
  if (mongoose.isValidObjectId(id)) {
    role = await Role.findById(id);
  } else {
    role = await Role.findOne({ name: new RegExp(`^${id}$`, 'i') });
  }

  if (!role) {
    const error = new Error('Role not found');
    error.statusCode = 404;
    throw error;
  }

  if (role.isSystem || role.name === 'Admin' || role.name === 'Sales Manager' || role.name === 'Sales Executive') {
    const error = new Error('System Admin role cannot be modified or deleted.');
    error.statusCode = 403;
    throw error;
  }

  const usersCount = await User.countDocuments({ roleId: role._id });
  if (usersCount > 0) {
    const error = new Error(`Cannot delete: ${usersCount} user(s) are assigned to this role.`);
    error.statusCode = 400;
    throw error;
  }

  await Role.findByIdAndDelete(role._id);

  return { message: `Role '${role.name}' deleted successfully` };
};
