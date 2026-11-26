import mongoose from 'mongoose';
import { Notification, User, SuperAdmin } from '../../models/index.js';
import { getIO } from '../../socket/socket.js';

/**
 * Register or update device token for user
 */
export const registerDeviceToken = async (userId, { token, platform = 'web' } = {}) => {
  if (!token) return { success: false, message: 'Device token is required' };
  if (!userId) return { success: false, message: 'User ID is required' };

  let account = null;
  const isObjectId = mongoose.Types.ObjectId.isValid(userId);

  if (isObjectId) {
    account = await User.findById(userId);
    if (!account && SuperAdmin) {
      account = await SuperAdmin.findById(userId);
    }
  }

  if (!account) {
    // In dev or mock demo sessions (e.g. U0), acknowledge gracefully without error
    return { success: true, count: 1, token };
  }

  if (!account.deviceTokens) account.deviceTokens = [];

  const existingIdx = account.deviceTokens.findIndex(d => d.token === token);
  if (existingIdx !== -1) {
    account.deviceTokens[existingIdx].lastActiveAt = new Date();
    account.deviceTokens[existingIdx].platform = platform;
  } else {
    account.deviceTokens.push({ token, platform, registeredAt: new Date(), lastActiveAt: new Date() });
  }

  account.fcmToken = token;
  await account.save();

  return { success: true, count: account.deviceTokens.length, token };
};

/**
 * Single Unified Notification Dispatcher for the entire application.
 *
 * Supports:
 * - Single recipient: userId
 * - Array of recipients: recipients: [id1, id2, ...]
 * - Role-targeted recipients: roles: ['admin', 'manager', 'executive', 'all']
 * - Branch filtering for role targets: branchId
 * - Exclusion of initiator: excludeUserId
 *
 * Creates DB notification records, tracks unread counts, and emits real-time Socket.IO events.
 */
export const sendNotification = async ({
  userId = null,
  recipients = [],
  roles = [],
  branchId = null,
  excludeUserId = null,
  title,
  message,
  type = 'general',
  entityId = null,
  entityType = 'general',
  link = ''
} = {}) => {
  if (!title || !message) return [];

  const targetIds = new Set();

  // 1. Direct single userId
  if (userId) {
    targetIds.add(userId.toString());
  }

  // 2. Direct recipients list
  if (Array.isArray(recipients)) {
    recipients.forEach(r => {
      if (r) targetIds.add(r.toString());
    });
  }

  // 3. Role-based resolution
  if (Array.isArray(roles) && roles.length > 0) {
    try {
      const activeUsers = await User.find({ active: true }).populate('roleId').lean();
      const normalizedRoles = roles.map(r => String(r).toLowerCase());

      for (const u of activeUsers) {
        const rName = (u.roleId?.name || '').toLowerCase();
        const isOwnerOrAdmin = rName.includes('admin') || rName.includes('owner') || u.email === 'owner@meeraco.demo';
        const isBranchManager = rName.includes('manager') && (!branchId || String(u.branchId) === String(branchId));
        const isSalesExecutive = rName.includes('executive') && (!branchId || String(u.branchId) === String(branchId));

        if (normalizedRoles.includes('all')) {
          targetIds.add(u._id.toString());
        } else {
          if (normalizedRoles.includes('admin') && isOwnerOrAdmin) {
            targetIds.add(u._id.toString());
          }
          if (normalizedRoles.includes('manager') && (isBranchManager || isOwnerOrAdmin)) {
            targetIds.add(u._id.toString());
          }
          if (normalizedRoles.includes('executive') && isSalesExecutive) {
            targetIds.add(u._id.toString());
          }
        }
      }
    } catch (err) {
      console.warn('Role-based notification resolution error:', err.message);
    }
  }

  // Exclude requester if requested
  if (excludeUserId) {
    targetIds.delete(excludeUserId.toString());
  }

  if (targetIds.size === 0) return [];

  const io = getIO();
  const results = [];

  // Create notifications & emit socket events in parallel
  const sendPromises = Array.from(targetIds).map(async (targetUid) => {
    try {
      const notif = await Notification.create({
        userId: targetUid,
        title,
        message,
        type,
        entityId: entityId ? entityId.toString() : null,
        entityType,
        link,
        read: false
      });

      const unreadCount = await Notification.countDocuments({ userId: targetUid, read: false });

      if (io) {
        io.to(`user:${targetUid}`).emit('notification:new', {
          notification: notif,
          unreadCount
        });
        io.emit('notification:broadcast', { userId: targetUid, unreadCount });
      }

      return { notif, unreadCount };
    } catch (err) {
      console.warn(`Failed to deliver notification to user ${targetUid}:`, err.message);
      return null;
    }
  });

  const settled = await Promise.all(sendPromises);
  return settled.filter(Boolean);
};

/**
 * Backward compatibility alias for single/direct notification
 */
export const createNotification = async (payload) => {
  const res = await sendNotification(payload);
  return res[0] || null;
};

/**
 * Backward compatibility alias for notifying managers and admins
 */
export const notifyManagersAndAdmins = async ({
  branchId = null,
  title,
  message,
  type = 'quote_approval_needed',
  entityId = null,
  entityType = 'quotation',
  link = ''
} = {}) => {
  return sendNotification({
    roles: ['admin', 'manager'],
    branchId,
    title,
    message,
    type,
    entityId,
    entityType,
    link
  });
};

/**
 * Fetch User Notifications with Unread Count
 */
export const fetchUserNotifications = async (userId, { limit = 30, page = 1 } = {}) => {
  const skip = (Math.max(1, page) - 1) * limit;

  const [items, total, unreadCount] = await Promise.all([
    Notification.find({ userId })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    Notification.countDocuments({ userId }),
    Notification.countDocuments({ userId, read: false })
  ]);

  return {
    items,
    total,
    unreadCount,
    page: Number(page),
    limit: Number(limit)
  };
};

/**
 * Mark a single notification as read
 */
export const markAsRead = async (notificationId, userId) => {
  const notif = await Notification.findOneAndUpdate(
    { _id: notificationId, userId },
    { read: true, readAt: new Date() },
    { new: true }
  );

  const unreadCount = await Notification.countDocuments({ userId, read: false });

  const io = getIO();
  if (io) {
    io.to(`user:${userId.toString()}`).emit('notification:count_updated', { unreadCount });
  }

  return { notif, unreadCount };
};

/**
 * Mark all notifications as read for a user
 */
export const markAllAsRead = async (userId) => {
  await Notification.updateMany(
    { userId, read: false },
    { read: true, readAt: new Date() }
  );

  const io = getIO();
  if (io) {
    io.to(`user:${userId.toString()}`).emit('notification:count_updated', { unreadCount: 0 });
  }

  return { unreadCount: 0 };
};

