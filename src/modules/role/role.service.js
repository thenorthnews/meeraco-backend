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
    ['users', 'branches'].forEach(m => {
      if (matrix[m]) matrix[m] = { view: true, create: true, edit: true, delete: true, export: true };
    });
    if (matrix.roles) matrix.roles = { view: true, create: true, edit: true, delete: false, export: true };
    if (matrix.general_settings) matrix.general_settings = { view: true, create: true, edit: true, delete: false, export: false };
  }

  if (has('export_reports')) {
    if (matrix.reports) matrix.reports = { view: true, create: true, edit: true, delete: false, export: true };
    ['leads', 'customers', 'quotations'].forEach(m => {
      if (matrix[m]) matrix[m].export = true;
    });
  }

  return matrix;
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
        permissionsList: ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts', 'manage_team', 'export_reports'],
        simplifiedPermissions: { view_assigned_leads: true, view_all_leads: true, create_edit_leads: true, reassign_leads: true, approve_discounts: true, manage_team: true, export_reports: true }
      },
      {
        name: 'Sales Manager',
        description: 'Branch or territory manager with pipeline access.',
        scope: 'districts',
        isSystem: true,
        permissionsList: ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts'],
        simplifiedPermissions: { view_assigned_leads: true, view_all_leads: true, create_edit_leads: true, reassign_leads: true, approve_discounts: true, manage_team: false, export_reports: false }
      },
      {
        name: 'Sales Executive',
        description: 'Individual sales rep handling assigned leads.',
        scope: 'own',
        isSystem: true,
        permissionsList: ['view_assigned_leads', 'create_edit_leads'],
        simplifiedPermissions: { view_assigned_leads: true, view_all_leads: false, create_edit_leads: true, reassign_leads: false, approve_discounts: false, manage_team: false, export_reports: false }
      }
    ];

    for (const dr of defaultRoles) {
      await Role.create(dr);
    }
    roles = await Role.find().sort({ createdAt: 1 }).lean();
  }

  // Ensure all existing roles in MongoDB have permissionsList populated
  for (const r of roles) {
    if (!Array.isArray(r.permissionsList) || r.permissionsList.length === 0) {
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

  const results = await Promise.all(
    roles.map(async (r) => {
      const usersCount = await User.countDocuments({ roleId: r._id });
      const isAdmin = (r.name || '').toLowerCase() === 'admin' || r._id === 'admin';
      const matrix = isAdmin
        ? Object.fromEntries(MODULES.map(m => [m, { view: true, create: true, edit: true, delete: true, export: true }]))
        : permissionsToMatrix(r.permissionsList || []);

      return {
        _id: r._id.toString(),
        name: r.name,
        description: r.description,
        scope: r.scope,
        isSystem: r.isSystem,
        permissionsList: r.permissionsList || [],
        simplifiedPermissions: r.simplifiedPermissions || {},
        usersCount,
        matrix
      };
    })
  );

  // Ensure Admin is always present
  if (!results.some(r => r.name === 'Admin')) {
    results.unshift({
      _id: 'admin',
      name: 'Admin',
      description: 'System Administrator with full access across all modules and branches.',
      scope: 'all',
      isSystem: true,
      usersCount: 1,
      permissionsList: ['view_assigned_leads', 'view_all_leads', 'create_edit_leads', 'reassign_leads', 'approve_discounts', 'manage_team', 'export_reports'],
      simplifiedPermissions: { view_assigned_leads: true, view_all_leads: true, create_edit_leads: true, reassign_leads: true, approve_discounts: true, manage_team: true, export_reports: true },
      matrix: Object.fromEntries(MODULES.map(m => [m, { view: true, create: true, edit: true, delete: true, export: true }]))
    });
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

  return results.map(r => {
    if (r.name === 'Admin' || r._id === 'admin' || r.id === 'admin') {
      return {
        ...r,
        description: 'System Administrator with full access across all modules and branches.',
        scope: 'all',
        isSystem: true,
        matrix: Object.fromEntries(MODULES.map(m => [m, { view: true, create: true, edit: true, delete: true, export: true }]))
      };
    }
    return r;
  });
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

  const isAdmin = (role.name || '').toLowerCase() === 'admin';
  const matrix = isAdmin
    ? Object.fromEntries(MODULES.map(m => [m, { view: true, create: true, edit: true, delete: true, export: true }]))
    : permissionsToMatrix(role.permissionsList || []);

  return {
    ...role,
    _id: role._id.toString(),
    permissionsList: role.permissionsList || [],
    simplifiedPermissions: role.simplifiedPermissions || {},
    matrix
  };
};

export const createRole = async (data) => {
  const existing = await Role.findOne({ name: data.name.trim() });
  if (existing) {
    const error = new Error(`Role '${data.name}' already exists`);
    error.statusCode = 400;
    throw error;
  }

  const permissionsList = Array.isArray(data.permissionsList) ? data.permissionsList : [];
  const simplifiedPermissions = data.simplifiedPermissions || Object.fromEntries(permissionsList.map(p => [p, true]));

  const role = await Role.create({
    name: data.name.trim(),
    description: data.description || '',
    scope: data.scope || 'own',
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
  if (typeof data.description !== 'undefined') {
    updateFields.description = data.description.trim();
  }
  if (data.scope && (!role.isSystem || role.name !== 'Admin')) {
    updateFields.scope = data.scope;
  }
  if (data.permissionsList) {
    updateFields.permissionsList = data.permissionsList;
  }
  if (data.simplifiedPermissions) {
    updateFields.simplifiedPermissions = data.simplifiedPermissions;
  }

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

  if (role.name === 'Admin' || role.id === 'admin') {
    return await fetchRoleById(role._id);
  }

  // Update permissionsList or simplifiedPermissions if supplied
  const updateFields = {};
  if (Array.isArray(data.permissionsList)) {
    updateFields.permissionsList = data.permissionsList;
  }
  if (data.simplifiedPermissions && typeof data.simplifiedPermissions === 'object') {
    updateFields.simplifiedPermissions = data.simplifiedPermissions;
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
    const error = new Error('Primary system roles cannot be deleted.');
    error.statusCode = 400;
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
