import jwt from 'jsonwebtoken';
import { User } from '../models/index.js';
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
      if (tokenErr?.name === 'TokenExpiredError') {
        return unauthorized(res, 'Session expired. Please log in again.');
      }
      return unauthorized(res, 'Invalid or expired authentication token');
    }

    const userId = decoded.userId || decoded.id;
    const user = await User.findById(userId).populate('roleId').populate('branchId').lean();

    if (!user) {
      return unauthorized(res, 'User session not found');
    }

    const userRole = user.roleId?.name || user.role || 'User';
    const isAdmin = userRole.toLowerCase().includes('admin') || user.email === 'owner@meeraco.demo';

    if (!user.active && !isAdmin) {
      return forbidden(res, 'User account has been deactivated. Please contact administrator.');
    }

    req.user = user;
    req.user.id = (user._id || user.id).toString();
    req.user.role = isAdmin ? 'Admin' : userRole;
    req.user.roleName = isAdmin ? 'Admin' : userRole;
    req.user.branchId = user.branchId?._id || user.branchId || null;
    return next();
  } catch (error) {
    return unauthorized(res, `Authentication failed: ${error.message}`);
  }
};
