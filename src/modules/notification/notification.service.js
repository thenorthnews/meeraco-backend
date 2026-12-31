import mongoose from 'mongoose';
import { Notification, User } from '../../models/index.js';
import { getIO } from '../../socket/socket.js';
import { getMessaging } from '../../config/firebase.js';

const VALID_PLATFORMS = ['web', 'android', 'ios'];
const MAX_DEVICE_TOKENS = 10;
const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument'
]);

const normalizePlatformValue = (platform = 'web') => {
  const raw = String(platform || 'web').trim().toLowerCase();
  return VALID_PLATFORMS.includes(raw) ? raw : 'web';
};

/**
 * Upsert a device token into user.deviceTokens array (supporting multi-device web/android/ios)
 * and remove the same token from any other user accounts on the same device.
 */
export const upsertUserDeviceToken = async (userId, rawToken, platform = 'web', pushNotification = undefined, rawDeviceId = null, browserName = '') => {
  const finalToken = String(rawToken || '').trim();
  const finalPlatform = normalizePlatformValue(platform);
  const finalDeviceId = rawDeviceId ? String(rawDeviceId).trim() : null;
  const finalBrowser = String(browserName || '').trim();
  if (!finalToken || !mongoose.Types.ObjectId.isValid(userId)) return null;

  // Web-only: store strictly ONE latest browser token per user (never touch android/ios entries)
  if (finalPlatform === 'web') {
    // 1. Remove this web token from any other user's web entries (shared computer safety)
    await User.updateMany(
      { _id: { $ne: userId }, 'deviceTokens.token': finalToken },
      { $pull: { deviceTokens: { token: finalToken, platform: 'web' } } }
    ).catch(() => {});

    const account = await User.findById(userId).select('deviceTokens').lean();
    if (!account) return null;

    const existing = Array.isArray(account.deviceTokens) ? account.deviceTokens : [];
    const prevWebEntry = existing.find(entry => entry?.platform === 'web');
    const resolvedPush = typeof pushNotification !== 'undefined'
      ? (pushNotification === true || pushNotification === 'true')
      : (prevWebEntry ? prevWebEntry.pushNotification !== false : true);

    // 2. Remove ALL existing web entries for this user, then push the single latest web token
    await User.updateOne(
      { _id: userId },
      { $pull: { deviceTokens: { platform: 'web' } } }
    );
    const updated = await User.findByIdAndUpdate(
      userId,
      {
        $push: {
          deviceTokens: {
            deviceId: finalDeviceId || (prevWebEntry?.deviceId ? prevWebEntry.deviceId.trim() : null),
            token: finalToken,
            platform: 'web',
            browserName: finalBrowser || prevWebEntry?.browserName || '',
            pushNotification: resolvedPush,
            updatedAt: new Date()
          }
        }
      },
      { new: true }
    ).select('deviceTokens').lean();

    return updated?.deviceTokens || [];
  }

  // Mobile (android/ios) token logic — untouched
  // Cross-user cleanup: ensure a shared device doesn't send notifications to a previous user
  const pullQuery = finalDeviceId
    ? { $or: [{ token: finalToken }, { deviceId: finalDeviceId }] }
    : { token: finalToken };
  await User.updateMany(
    { _id: { $ne: userId }, $or: [{ 'deviceTokens.token': finalToken }, ...(finalDeviceId ? [{ 'deviceTokens.deviceId': finalDeviceId }] : [])] },
    { $pull: { deviceTokens: pullQuery } }
  ).catch(() => {});

  const account = await User.findById(userId).select('deviceTokens').lean();
  if (!account) return null;

  const existing = Array.isArray(account.deviceTokens) ? account.deviceTokens : [];
  const prevEntry = existing.find(entry =>
    (finalDeviceId && entry?.deviceId && entry.deviceId.trim() === finalDeviceId) ||
    (entry?.token && entry.token.trim() === finalToken)
  );
  const resolvedPush = typeof pushNotification !== 'undefined'
    ? (pushNotification === true || pushNotification === 'true')
    : (prevEntry ? prevEntry.pushNotification !== false : true);
  const resolvedDeviceId = finalDeviceId || (prevEntry?.deviceId ? prevEntry.deviceId.trim() : null);

  const filtered = existing.filter(entry => {
    const sameToken = entry?.token && entry.token.trim() === finalToken;
    const sameDeviceId = finalDeviceId && entry?.deviceId && entry.deviceId.trim() === finalDeviceId;
    return !sameToken && !sameDeviceId;
  });
  filtered.push({
    deviceId: resolvedDeviceId,
    token: finalToken,
    platform: finalPlatform,
    browserName: String(browserName || prevEntry?.browserName || '').trim(),
    pushNotification: resolvedPush,
    updatedAt: new Date()
  });

  const nextTokens = filtered.slice(-MAX_DEVICE_TOKENS);
  const updated = await User.findByIdAndUpdate(
    userId,
    { $set: { deviceTokens: nextTokens } },
    { new: true }
  ).select('deviceTokens').lean();

  return updated?.deviceTokens || nextTokens;
};

/**
 * Remove a specific device token or deviceId on logout (keeps other devices logged in).
 */
export const removeUserDeviceToken = async (userId, rawToken = null, rawDeviceId = null, platform = null) => {
  if (!mongoose.Types.ObjectId.isValid(userId)) return null;
  const cleanToken = String(rawToken || '').trim();
  const cleanDeviceId = String(rawDeviceId || '').trim();
  const cleanPlatform = String(platform || '').trim().toLowerCase();
  if (!cleanToken && !cleanDeviceId) return null;

  const pullConditions = [];
  if (cleanToken) pullConditions.push({ token: cleanToken });
  if (cleanDeviceId) pullConditions.push({ deviceId: cleanDeviceId });

  const baseMatch = pullConditions.length === 1 ? pullConditions[0] : { $or: pullConditions };
  const pullQuery = cleanPlatform === 'web'
    ? { platform: 'web', ...baseMatch }
    : baseMatch;

  await User.updateOne({ _id: userId }, { $pull: { deviceTokens: pullQuery } });
  return true;
};

/**
 * Register or update device token for user
 */
export const registerDeviceToken = async (userId, { token, deviceToken, deviceId, platform = 'web', pushNotification, browserName = '' } = {}) => {
  const finalToken = (deviceToken || token || '').trim();
  const finalPlatform = normalizePlatformValue(platform);

  if (!finalToken) return { success: false, message: 'Device token is required' };
  if (!userId) return { success: false, message: 'User ID is required' };

  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return { success: true, deviceToken: finalToken, deviceId: deviceId || null, platform: finalPlatform, deviceTokens: [] };
  }

  const deviceTokens = await upsertUserDeviceToken(userId, finalToken, finalPlatform, pushNotification, deviceId, browserName);
  return {
    success: true,
    deviceToken: finalToken,
    deviceId: deviceId || null,
    platform: finalPlatform,
    deviceTokens: deviceTokens || []
  };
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
  excludeUserIds = [],
  title,
  message,
  type = 'general',
  entityId = null,
  entityType = 'general',
  link = '',
  leadId = '',
  quoteId = '',
  followUpId = '',
  number = '',
  actorName = '',
  sendPush = true
} = {}) => {
  if (!title || !message) return [];

  if (excludeUserId && mongoose.Types.ObjectId.isValid(String(excludeUserId))) {
    const isHiddenActor = await User.exists({ _id: excludeUserId, isHidden: true }).catch(() => false);
    if (isHiddenActor) return [];
  }

  const normalizeId = val => {
    if (!val) return '';
    return String(val._id || val.id || val).trim();
  };

  const targetIds = new Set();

  // 1. Direct single userId
  const normalizedUserId = normalizeId(userId);
  if (normalizedUserId) {
    targetIds.add(normalizedUserId);
  }

  // 2. Direct recipients list
  if (Array.isArray(recipients)) {
    recipients.forEach(r => {
      const normalized = normalizeId(r);
      if (normalized) targetIds.add(normalized);
    });
  }

  // 3. Role-based resolution
  if (Array.isArray(roles) && roles.length > 0) {
    try {
      const activeUsers = await User.find({ active: true, isHidden: { $ne: true } }).populate('roleId').lean();
      const normalizedRoles = roles.map(r => String(r).toLowerCase());
      const targetBranchId = branchId?._id ? String(branchId._id) : (branchId ? String(branchId) : null);

      let matchedAnyManager = false;
      for (const u of activeUsers) {
        const rName = (u.roleId?.name || '').toLowerCase();
        const userBranchIds = [
          u.branchId?._id ? String(u.branchId._id) : (u.branchId ? String(u.branchId) : null),
          ...(Array.isArray(u.branchIds) ? u.branchIds.map(bid => String(bid?._id || bid?.id || bid || '')) : [])
        ].filter(Boolean);
        const branchMatches = !targetBranchId || userBranchIds.includes(targetBranchId);
        const isOwnerOrAdmin = rName.includes('admin') || rName.includes('owner') || u.email === 'owner@meeraco.demo';
        const isBranchManager = rName.includes('manager') && branchMatches;
        const isSalesExecutive = rName.includes('executive') && branchMatches;

        if (normalizedRoles.includes('all')) {
          targetIds.add(u._id.toString());
        } else {
          if (normalizedRoles.includes('admin') && isOwnerOrAdmin) {
            targetIds.add(u._id.toString());
          }
          if (normalizedRoles.includes('manager') && isBranchManager) {
            targetIds.add(u._id.toString());
            if (isBranchManager) matchedAnyManager = true;
          }
          if (normalizedRoles.includes('executive') && isSalesExecutive) {
            targetIds.add(u._id.toString());
          }
        }
      }
      if (normalizedRoles.includes('manager') && !matchedAnyManager && !targetBranchId) {
        for (const u of activeUsers) {
          const rName = (u.roleId?.name || '').toLowerCase();
          if (rName.includes('manager')) {
            targetIds.add(u._id.toString());
          }
        }
      }
    } catch (err) {
      console.warn('Role-based notification resolution error:', err.message);
    }
  }

  // Exclude requester / specified users if requested (applies to both in-app and FCM push)
  const normalizedExcludeId = normalizeId(excludeUserId);
  if (normalizedExcludeId) {
    targetIds.delete(normalizedExcludeId);
  }
  if (Array.isArray(excludeUserIds)) {
    excludeUserIds.forEach(id => {
      const normalized = normalizeId(id);
      if (normalized) targetIds.delete(normalized);
    });
  }

  if (targetIds.size === 0) {
    console.warn(`⚠️ [Realtime][Notification] No target users resolved | type=${type} roles=${roles.join(',')} exclude=${excludeUserId || 'none'}`);
    return [];
  }

  const io = getIO();

  const targetIdList = Array.from(targetIds);
  const excludedIdList = Array.from(new Set([
    ...(normalizedExcludeId ? [normalizedExcludeId] : []),
    ...(Array.isArray(excludeUserIds) ? excludeUserIds.map(normalizeId).filter(Boolean) : [])
  ]));
  console.log(`🔔 [Realtime][Notification] Dispatching | type=${type} targets=[${targetIdList.join(',')}] excluded=${excludeUserId || 'none'} io=${Boolean(io)}`);
  const [targetUsers, excludedUsers] = await Promise.all([
    User.find({ _id: { $in: targetIdList, isHidden: { $ne: true } } }).select('_id deviceTokens').lean().catch(() => []),
    excludedIdList.length > 0
      ? User.find({ _id: { $in: excludedIdList } }).select('_id deviceTokens').lean().catch(() => [])
      : Promise.resolve([])
  ]);
  const excludedTokens = new Set();
  excludedUsers.forEach(u => {
    if (Array.isArray(u.deviceTokens)) {
      u.deviceTokens.forEach(entry => {
        const t = String(entry?.token || '').trim();
        if (t) excludedTokens.add(t);
      });
    }
  });
  const devicesByUserId = new Map(
    targetUsers.map(u => {
      const unique = [];
      const seen = new Set();
      if (Array.isArray(u.deviceTokens)) {
        for (const entry of u.deviceTokens) {
          const t = String(entry?.token || '').trim();
          const p = String(entry?.platform || 'web').trim().toLowerCase();
          const devicePushOn = entry?.pushNotification !== false;
          if (t && !seen.has(t) && !excludedTokens.has(t)) {
            seen.add(t);
            unique.push({ token: t, platform: p, pushNotification: devicePushOn });
          }
        }
      }
      return [u._id.toString(), unique];
    })
  );

  // Create notifications & emit socket events in parallel
  const visibleTargetIds = targetUsers.map(u => String(u._id));
  const sendPromises = visibleTargetIds.map(async (targetUid) => {
    try {
      const entityIdStr = entityId ? entityId.toString() : null;
      if (entityIdStr) {
        const recentDuplicate = await Notification.findOne({
          userId: targetUid,
          type,
          entityId: entityIdStr,
          createdAt: { $gte: new Date(Date.now() - 10000) }
        }).select('_id').lean();
        if (recentDuplicate) {
          return null;
        }
      }

      const notif = await Notification.create({
        userId: targetUid,
        title,
        message,
        type,
        entityId: entityIdStr,
        entityType,
        link,
        read: false
      });

      const userDevices = devicesByUserId.get(targetUid.toString()) || [];
      const enabledDevices = userDevices.filter(d => d.pushNotification !== false);
      const userTokens = enabledDevices.map(d => d.token);
      const buildFcmMessage = (tok) => ({
        message: {
          token: tok,
          notification: {
            title: String(notif.title || ''),
            body: String(notif.message || '')
          },
          data: {
            type: String(notif.type || 'general'),
            entityType: String(notif.entityType || 'general'),
            entityId: String(notif.entityId || ''),
            leadId: String(leadId || ''),
            quoteId: String(quoteId || ''),
            followUpId: String(followUpId || ''),
            number: String(number || ''),
            actorName: String(actorName || ''),
            notificationId: String(notif._id || ''),
            createdAt: notif.createdAt ? new Date(notif.createdAt).toISOString() : new Date().toISOString()
          },
          android: {
            priority: 'high',
            notification: {
              channel_id: 'meeraco_default',
              sound: 'default'
            }
          },
          apns: {
            payload: {
              aps: {
                sound: 'default'
              }
            }
          }
        }
      });

      const fcmPayloads = userTokens.map(buildFcmMessage);
      const fcmPayload = fcmPayloads[0] || buildFcmMessage('');

      const emittedNotification = {
        ...(typeof notif.toObject === 'function' ? notif.toObject() : notif),
        leadId: leadId ? String(leadId) : '',
        quoteId: quoteId ? String(quoteId) : '',
        followUpId: followUpId ? String(followUpId) : '',
        number: number ? String(number) : '',
        actorName: actorName ? String(actorName) : ''
      };

      const followUpFilter = { $or: [{ type: /^followup_/i }, { entityType: 'followup' }] };
      const [unreadCount, followUpUnreadCount] = await Promise.all([
        Notification.countDocuments({ userId: targetUid, read: false }),
        Notification.countDocuments({ userId: targetUid, read: false, ...followUpFilter })
      ]);
      const notificationUnreadCount = Math.max(0, unreadCount - followUpUnreadCount);

      const NO_PUSH_TYPES = new Set([
        NOTIFICATION_TYPE.LEAD_ASSIGNED,
        NOTIFICATION_TYPE.LEAD_REASSIGNED_NEW,
        NOTIFICATION_TYPE.LEAD_REASSIGNED_OLD,
        NOTIFICATION_TYPE.LEAD_STAGE_CHANGED,
        'lead_qualified',
        NOTIFICATION_TYPE.QUOTATION_SENT,
        'note_added'
      ]);
      const shouldSendPush = sendPush === true || (sendPush !== false && !NO_PUSH_TYPES.has(String(type || '').toLowerCase()));
      const pushEnabled = shouldSendPush && enabledDevices.length > 0;
      const validFcmTokens = shouldSendPush
        ? [...new Set(userTokens.filter(t => t && !t.startsWith('web_')))]
        : [];

      if (shouldSendPush && validFcmTokens.length > 0) {
        const { token: _t, ...msgPayload } = fcmPayload.message;
        const tag = String(notif._id || `${type}-${entityIdStr || ''}`);
        msgPayload.data = { ...(msgPayload.data || {}), recipientId: String(targetUid), tag };
        msgPayload.webpush = {
          ...(msgPayload.webpush || {}),
          notification: { ...(msgPayload.webpush?.notification || {}), tag }
        };
        getMessaging().sendEachForMulticast({ tokens: validFcmTokens, ...msgPayload })
          .then(async (r) => {
            console.log(`📲 [Firebase][FCM] Sent=${r.successCount}/${validFcmTokens.length} Failed=${r.failureCount}`);
            if (r.failureCount > 0 && Array.isArray(r.responses)) {
              const staleTokens = [];
              r.responses.forEach((resp, idx) => {
                if (!resp.success) {
                  const badToken = validFcmTokens[idx] || '';
                  const tokenPreview = badToken ? `${badToken.slice(0, 12)}...${badToken.slice(-6)}` : 'empty';
                  console.error(
                    `❌ [Firebase][FCM] Failed for user:${targetUid} | token=${tokenPreview} | code=${resp.error?.code || 'unknown'} | message=${resp.error?.message || 'No error message'}`
                  );
                  if (resp.error?.code && INVALID_FCM_ERROR_CODES.has(resp.error.code) && badToken) {
                    staleTokens.push(badToken);
                  }
                }
              });
              if (staleTokens.length > 0) {
                await User.updateOne(
                  { _id: targetUid },
                  { $pull: { deviceTokens: { token: { $in: staleTokens } } } }
                ).catch(() => {});
                console.log(`🧹 [Firebase][FCM] Pruned ${staleTokens.length} stale/unregistered token(s) for user:${targetUid}`);
              }
            }
          })
          .catch(err => console.error('⚠️ [Firebase][FCM] Error:', err?.code || '', err?.message || err));
      }

      if (io) {
        io.to(`user:${targetUid}`).emit('notification:new', {
          notification: emittedNotification,
          fcmPayload: pushEnabled ? fcmPayload : null,
          fcmPayloads: pushEnabled ? fcmPayloads : [],
          sendPush: shouldSendPush,
          unreadCount,
          totalUnreadCount: unreadCount,
          notificationUnreadCount,
          followUpUnreadCount
        });
        io.emit('notification:broadcast', {
          userId: targetUid,
          sendPush: shouldSendPush,
          unreadCount,
          totalUnreadCount: unreadCount,
          notificationUnreadCount,
          followUpUnreadCount,
          notification: emittedNotification
        });
        const roomSockets = io.sockets?.adapter?.rooms?.get(`user:${targetUid}`)?.size || 0;
        const deviceSummary = userDevices.length > 0
          ? userDevices.map(d => `${d.platform}:${d.token.slice(0, 8)}...${d.token.slice(-4)}(${d.pushNotification ? 'ON' : 'OFF'})`).join(', ')
          : 'none';
        console.log(
          `⚡ [Realtime][Notification] Emitted to user:${targetUid} | type=${type} unread=${unreadCount} | sockets=${roomSockets} | devices=${userDevices.length} [${deviceSummary}] | fcmSentTo=${validFcmTokens.length}`
        );
      } else {
        console.warn(`⚠️ [Realtime][Notification] getIO() is null; DB saved only for user:${targetUid}`);
      }

      return {
        notif: emittedNotification,
        fcmPayload: pushEnabled ? fcmPayload : null,
        fcmPayloads: fcmPayloads,
        pushEnabled,
        unreadCount
      };
    } catch (err) {
      console.warn(`Failed to deliver notification to user ${targetUid}:`, err.message);
      return null;
    }
  });

  const settled = await Promise.all(sendPromises);
  return settled.filter(Boolean);
};

export const NOTIFICATION_TYPE = {
  LEAD_ASSIGNED: 'lead_assigned',
  NEW_LEAD_CREATED: 'lead_created',
  LEAD_REASSIGNED_NEW: 'lead_reassigned_to_you',
  LEAD_REASSIGNED_OLD: 'lead_reassigned',
  LEAD_STAGE_CHANGED: 'lead_stage_changed',
  QUOTATION_APPROVAL_NEEDED: 'quote_approval_needed',
  QUOTATION_APPROVED: 'quote_approved',
  QUOTATION_REJECTED: 'quote_rejected',
  QUOTATION_SENT: 'quote_sent',
  QUOTATION_ACCEPTED: 'deal_won',
  FOLLOWUP_SCHEDULED: 'followup_scheduled',
  FOLLOWUP_REMINDER_30M: 'followup_reminder_30m',
  FOLLOWUP_REMINDER_2M: 'followup_reminder_2m',
  REPEAT_WEBSITE_ENQUIRY: 'repeat_website_enquiry'
};

/**
 * Common event-driven notification helper using descriptive type keys.
 */
const recentNotifyEvents = new Map();

export const notifyEvent = async (eventType, data = {}) => {
  try {
    const type = String(eventType || '').trim();
    const refId = String(data.quoteId || data.leadId || data.followUpId || data.entityId || '');
    if (refId) {
      const dedupKey = `${type}:${refId}:${data.userId || ''}:${data.excludeUserId || ''}`;
      const nowTs = Date.now();
      const prevTs = recentNotifyEvents.get(dedupKey);
      if (prevTs && nowTs - prevTs < 10000) {
        return;
      }
      recentNotifyEvents.set(dedupKey, nowTs);
      if (recentNotifyEvents.size > 200) {
        for (const [k, ts] of recentNotifyEvents.entries()) {
          if (nowTs - ts > 15000) recentNotifyEvents.delete(k);
        }
      }
    }
    const leadLabel = data.leadLabel || data.leadName || data.company || 'Lead';
    const leadLink = data.leadId ? `/leads/${data.leadId}` : (data.link || '');
    const quoteLink = data.leadId ? `/leads/${data.leadId}` : (data.quoteId ? `/quotations/${data.quoteId}` : (data.link || ''));

    const cleanText = val => String(val || '').trim();
    const parenTag = val => {
      const t = cleanText(val);
      return t ? ` (${t})` : '';
    };
    const reasonTag = cleanText(data.reason) ? ` Reason: ${cleanText(data.reason)}.` : '';

    const builders = {
      [NOTIFICATION_TYPE.LEAD_ASSIGNED]: () => {
        if (!data.userId) return null;
        const leadSource = cleanText(data.source || data.sourceOrCompany);
        return {
          userId: data.userId,
          excludeUserId: data.actorId || data.excludeUserId || null,
          excludeAdmins: true,
          title: `New lead: ${leadLabel}`,
          message: `${data.actorName || 'Admin'} assigned you this lead${leadSource ? ` Source: ${leadSource}` : ''}.`,
          type,
          entityId: data.leadId,
          entityType: 'lead',
          link: leadLink
        };
      },
      [NOTIFICATION_TYPE.NEW_LEAD_CREATED]: () => ({
        roles: ['manager'],
        branchId: data.branchId || null,
        excludeUserId: data.excludeUserId || null,
        excludeUserIds: Array.isArray(data.excludeUserIds) ? data.excludeUserIds : [],
        title: 'New Lead Created',
        message: `Lead "${leadLabel}" (${data.sourceOrCompany || 'Direct'}) created by ${data.actorName || 'User'} and assigned to ${data.assignedToName || 'Unassigned'}.`,
        type,
        entityId: data.leadId,
        entityType: 'lead',
        link: leadLink
      }),
      [NOTIFICATION_TYPE.LEAD_REASSIGNED_NEW]: () => {
        if (!data.userId) return null;
        return {
          userId: data.userId,
          excludeUserId: data.actorId || data.excludeUserId || null,
          excludeAdmins: true,
          title: `Lead assigned to you: ${leadLabel}`,
          message: `${data.actorName || 'Manager'} moved this${cleanText(data.company) ? ` ${cleanText(data.company)}` : ''} lead to you.${reasonTag}`,
          type,
          entityId: data.leadId,
          entityType: 'lead',
          link: leadLink
        };
      },
      [NOTIFICATION_TYPE.LEAD_REASSIGNED_OLD]: () => {
        if (!data.userId) return null;
        return {
          userId: data.userId,
          excludeUserId: data.actorId || data.excludeUserId || null,
          excludeAdmins: true,
          title: `Lead reassigned: ${leadLabel}`,
          message: `${data.actorName || 'Manager'} reassigned this lead to ${data.newAssigneeName || 'another team member'}.`,
          type,
          entityId: data.leadId,
          entityType: 'lead',
          link: leadLink
        };
      },
      [NOTIFICATION_TYPE.LEAD_STAGE_CHANGED]: () => {
        const st = String(data.stage || '').trim();
        let stageType = type;
        let title = `Lead ${leadLabel} moved to ${st || 'Updated'}`;
        let message = `Updated by ${data.actorName || 'User'}.`;
        if (st === 'Won') {
          stageType = 'deal_won';
          title = `Deal won: ${leadLabel}`;
          message = `${data.actorName || 'User'} closed this lead as won.`;
        } else if (st === 'Lost') {
          stageType = 'deal_lost';
          title = `Deal lost: ${leadLabel}`;
          message = `${data.actorName || 'User'} marked this lead as lost.${reasonTag}`;
        } else if (st === 'Qualified') {
          stageType = 'lead_qualified';
          title = `Lead ${leadLabel} is qualified`;
          message = `${data.actorName || 'User'} qualified this lead. You can create a quote now.`;
        }
        return {
          recipients: Array.isArray(data.recipients) ? data.recipients : (data.userId ? [data.userId] : []),
          roles: ['manager'],
          branchId: data.branchId || null,
          excludeUserId: data.actorId || data.excludeUserId || null,
          excludeAdmins: true,
          title,
          message,
          type: stageType,
          entityId: data.leadId,
          entityType: 'lead',
          link: leadLink,
          sendPush: st === 'Won' || st === 'Lost'
        };
      },
      [NOTIFICATION_TYPE.QUOTATION_APPROVAL_NEEDED]: () => {
        const isMgr = Boolean(data.isManagerSubmitting);
        const approvalTarget = isMgr ? 'Admin' : 'Sales Manager';
        return {
          recipients: Array.isArray(data.recipients) ? data.recipients : [],
          roles: ['manager'],
          branchId: data.branchId || null,
          excludeUserId: data.excludeUserId || null,
          excludeUserIds: Array.isArray(data.excludeUserIds) ? data.excludeUserIds : [],
          excludeAdmins: true,
          title: `Quote ${cleanText(data.quoteNumber) || ''} needs your approval`.replace(/\s+/g, ' ').trim(),
          message: `${data.actorName || 'Sales Rep'} sent the quote for lead ${leadLabel} for approval.`,
          type,
          entityId: data.quoteId,
          entityType: 'quotation',
          link: quoteLink
        };
      },
      [NOTIFICATION_TYPE.QUOTATION_APPROVED]: () => {
        const recipients = Array.isArray(data.recipients) ? data.recipients : (data.userId ? [data.userId] : []);
        return {
          recipients,
          roles: ['manager'],
          branchId: data.branchId || null,
          excludeUserId: data.excludeUserId || null,
          excludeUserIds: Array.isArray(data.excludeUserIds) ? data.excludeUserIds : [],
          excludeAdmins: true,
          title: `Quote ${cleanText(data.quoteNumber) || ''} approved`.replace(/\s+/g, ' ').trim(),
          message: `${data.actorName || 'Manager'} approved the quote for the Lead ${leadLabel}. You can send it to the client now.`,
          type,
          entityId: data.quoteId,
          entityType: 'quotation',
          link: quoteLink
        };
      },
      [NOTIFICATION_TYPE.QUOTATION_REJECTED]: () => {
        const recipients = Array.isArray(data.recipients) ? data.recipients : (data.userId ? [data.userId] : []);
        return {
          recipients,
          roles: ['manager'],
          branchId: data.branchId || null,
          excludeUserId: data.excludeUserId || null,
          excludeAdmins: true,
          title: `Quote ${cleanText(data.quoteNumber) || ''} rejected`.replace(/\s+/g, ' ').trim(),
          message: `${data.actorName || 'Manager'} rejected the quote for lead ${leadLabel}.${reasonTag}`,
          type,
          entityId: data.quoteId,
          entityType: 'quotation',
          link: quoteLink
        };
      },
      [NOTIFICATION_TYPE.QUOTATION_SENT]: () => {
        const recipients = Array.isArray(data.recipients) ? data.recipients : (data.userId ? [data.userId] : []);
        return {
          recipients,
          roles: ['manager'],
          branchId: data.branchId || null,
          excludeUserId: data.excludeUserId || null,
          excludeUserIds: Array.isArray(data.excludeUserIds) ? data.excludeUserIds : [],
          excludeAdmins: true,
          title: `Quote ${cleanText(data.quoteNumber) || ''} sent to client`.replace(/\s+/g, ' ').trim(),
          message: `${data.actorName || 'User'} sent the quote to lead ${leadLabel}. The lead is now in Negotiation.`,
          type,
          entityId: data.quoteId,
          entityType: 'quotation',
          link: quoteLink,
          sendPush: false
        };
      },
      [NOTIFICATION_TYPE.QUOTATION_ACCEPTED]: () => ({
        recipients: Array.isArray(data.recipients) ? data.recipients : [],
        roles: ['manager'],
        branchId: data.branchId || null,
        excludeUserId: data.excludeUserId || null,
        excludeAdmins: true,
        title: `Deal won: ${leadLabel} accepted ${cleanText(data.quoteNumber) || 'quote'}`.trim(),
        message: `${data.actorName || 'User'} closed the deal.`,
        type,
        entityId: data.leadId || data.quoteId,
        entityType: 'lead',
        link: quoteLink
      }),
      [NOTIFICATION_TYPE.FOLLOWUP_SCHEDULED]: () => {
        if (!data.userId) return null;
        const fType = cleanText(data.followUpType) || 'Follow-Up';
        const fLower = fType.toLowerCase();
        const actor = data.actorName || 'Manager';
        const dateStr = cleanText(data.formattedDate);
        const noteStr = cleanText(data.noteText) ? ` Note: ${cleanText(data.noteText)}` : '';
        const actionNoun = fLower.includes('email')
          ? 'an email follow-up'
          : fLower.includes('meeting')
          ? 'a meeting'
          : fLower.includes('visit')
          ? 'a site visit'
          : 'a call';
        const reschedNoun = fLower.includes('email')
          ? 'the email follow-up'
          : fLower.includes('meeting')
          ? 'the meeting'
          : fLower.includes('visit')
          ? 'the site visit'
          : 'the call';
        const title = data.isRescheduled
          ? `${fType} with ${leadLabel}${dateStr ? ` moved to ${dateStr}` : ' rescheduled'}`
          : `${fType} scheduled with ${leadLabel}`;
        const message = data.isRescheduled
          ? `${actor} rescheduled ${reschedNoun}.${noteStr}`
          : `${actor} scheduled ${actionNoun}${dateStr ? ` for ${dateStr}` : ''}.${noteStr}`;
        return {
          userId: data.userId,
          excludeUserId: data.excludeUserId || null,
          title,
          message,
          type,
          entityId: data.leadId || data.followUpId,
          entityType: 'lead',
          link: leadLink
        };
      },
      [NOTIFICATION_TYPE.FOLLOWUP_REMINDER_30M]: () => {
        if (!data.userId) return null;
        const fType = cleanText(data.followUpType) || 'Follow-Up';
        const fLower = fType.toLowerCase();
        const timeStr = cleanText(data.timeLabel);
        const msg = fLower.includes('email')
          ? `Email follow-up to ${leadLabel} in 30 min${timeStr ? `, Scheduled for ${timeStr}` : ''}.`
          : fLower.includes('meeting')
          ? `Meeting with ${leadLabel} in 30 min${timeStr ? `, Starts at ${timeStr}` : ''}.`
          : fLower.includes('visit')
          ? `Site visit with ${leadLabel}${timeStr ? ` at ${timeStr}` : ' in 30 min'}.`
          : `Call with ${leadLabel} in 30 min${timeStr ? `, Starts at ${timeStr}` : ''}.`;
        return {
          userId: data.userId,
          title: `Follow-up with ${leadLabel}`,
          message: msg,
          type,
          entityId: data.followUpId || data.leadId,
          entityType: 'followup',
          leadId: data.leadId ? String(data.leadId) : '',
          followUpId: data.followUpId ? String(data.followUpId) : '',
          number: String(data.number || ''),
          actorName: String(data.actorName || ''),
          link: leadLink
        };
      },
      [NOTIFICATION_TYPE.FOLLOWUP_REMINDER_2M]: () => {
        if (!data.userId) return null;
        const fType = cleanText(data.followUpType) || 'Follow-Up';
        const fLower = fType.toLowerCase();
        const timeStr = cleanText(data.timeLabel);
        const msg = fLower.includes('email')
          ? `Email follow-up to ${leadLabel} in 2 min${timeStr ? `, Scheduled for ${timeStr}` : ''}.`
          : fLower.includes('meeting')
          ? `Meeting with ${leadLabel} in 2 min${timeStr ? `, Starts at ${timeStr}` : ''}.`
          : fLower.includes('visit')
          ? `Site visit with ${leadLabel}${timeStr ? ` at ${timeStr}` : ' in 2 min'}.`
          : `Call with ${leadLabel} in 2 min${timeStr ? `, Starts at ${timeStr}` : ''}.`;
        return {
          userId: data.userId,
          title: `Follow-up with ${leadLabel}`,
          message: msg,
          type,
          entityId: data.followUpId || data.leadId,
          entityType: 'followup',
          leadId: data.leadId ? String(data.leadId) : '',
          followUpId: data.followUpId ? String(data.followUpId) : '',
          number: String(data.number || ''),
          actorName: String(data.actorName || ''),
          link: leadLink
        };
      },
      [NOTIFICATION_TYPE.REPEAT_WEBSITE_ENQUIRY]: () => {
        const recipients = Array.isArray(data.recipients)
          ? data.recipients
          : [data.userId, data.assignedToId, data.assignedById].filter(Boolean);
        return {
          recipients,
          roles: ['manager'],
          branchId: data.branchId || null,
          excludeUserId: data.actorId || data.excludeUserId || null,
          excludeAdmins: true,
          title: `${leadLabel} enquired again`,
          message: `Asked again for a${data.kva ? ` ${data.kva} kVA` : ''} quote on the website.${cleanText(data.phone) ? ` Phone: ${cleanText(data.phone)}` : ''}`,
          type,
          entityId: data.leadId,
          entityType: 'lead',
          link: leadLink,
          sendPush: false
        };
      }
    };

    const build = builders[type];
    if (!build) return [];
    const payload = build();
    if (!payload) return [];
    return await sendNotification({
      leadId: data.leadId || '',
      quoteId: data.quoteId || '',
      followUpId: data.followUpId || '',
      number: data.number || data.quoteNumber || data.leadNumber || '',
      actorName: data.actorName || '',
      ...payload,
      ...(typeof data.sendPush === 'boolean' ? { sendPush: data.sendPush } : {}),
      excludeUserId: payload.excludeUserId || data.excludeUserId || data.actorId || null
    });
  } catch (err) {
    console.warn(`notifyEvent(${eventType}) error:`, err.message);
    return [];
  }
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
export const fetchUserNotifications = async (userId, { limit = 10, page = 1, read } = {}) => {
  const skip = (Math.max(1, page) - 1) * limit;
  const filter = { userId };
  if (read === 'false' || read === false) filter.read = false;
  else if (read === 'true' || read === true) filter.read = true;

  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ userId, read: false })
  ]);

  return {
    items,
    notifications: items,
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

/**
 * Clear (delete) all notifications for a user
 */
export const clearAllNotifications = async (userId) => {
  await Notification.deleteMany({ userId });

  const io = getIO();
  if (io) {
    io.to(`user:${userId.toString()}`).emit('notification:count_updated', { unreadCount: 0 });
  }

  return { unreadCount: 0 };
};

