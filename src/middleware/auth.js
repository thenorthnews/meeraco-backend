import jwt from 'jsonwebtoken';
import { User, SuperAdmin } from '../models/index.js';
import { unauthorized, forbidden } from '../helpers/response.helper.js';

export const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const secret = process.env.JWT_SECRET || 'meeraco-crm-super-secret-key-2026';
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return unauthorized(res, 'Authentication token missing or invalid');
    }
    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch (tokenErr) {
      return unauthorized(res, 'Invalid or expired authentication token');
    }

    const userId = decoded.userId || decoded.id;
    let user = await User.findById(userId).populate('roleId').populate('branchId').lean();
    if (!user) {
      const superAdmin = await SuperAdmin.findById(userId).lean();
      if (superAdmin) {
        const { Role } = await import('../models/role.model.js');
        const adminRole = await Role.findOne({ name: 'Admin' }).lean();
        user = {
          ...superAdmin,
          id: superAdmin._id.toString(),
          role: 'Admin',
          roleId: adminRole || { _id: 'admin', name: 'Admin', scope: 'all' }
        };
      }
    }

    if (!user) {
      return unauthorized(res, 'User session not found');
    }

    if (!user.active && user.role !== 'admin' && user.role !== 'Admin') {
      return forbidden(res, 'User account has been deactivated. Please contact administrator.');
    }

    req.user = user;
    req.user.id = (user._id || user.id).toString();
    req.user.role = user.roleId?.name || user.role || 'User';
    req.user.roleName = user.roleId?.name || user.role || 'User';
    req.user.branchId = user.branchId?._id || user.branchId || null;
    return next();
  } catch (error) {
    return unauthorized(res, `Authentication failed: ${error.message}`);
  }
};
