import { ok, created, badRequest, notFound, serverError } from '../../helpers/response.helper.js';
import * as notifService from './notification.service.js';

export const getNotifications = async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) return badRequest(res, 'Authentication required');

    const { limit = 10, page = 1, read } = req.query;
    const result = await notifService.fetchUserNotifications(userId, { limit, page, read });

    return ok(res, 'Notifications fetched successfully', result);
  } catch (error) {
    return serverError(res, 'Failed to fetch notifications', error);
  }
};

export const registerDeviceToken = async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;
    if (!userId) return badRequest(res, 'Authentication required');

    const { token, deviceToken, fcmToken, deviceId, platform, pushNotification, browserName, browser } = req.body;
    const finalToken = fcmToken || deviceToken || token;
    if (!finalToken) return badRequest(res, 'Device token is required');

    const result = await notifService.registerDeviceToken(userId, {
      deviceToken: finalToken,
      deviceId,
      platform: platform || 'web',
      pushNotification,
      browserName: browserName || browser || ''
    });
    return ok(res, 'Device token registered successfully', result);
  } catch (error) {
    return serverError(res, 'Failed to register device token', error);
  }
};

export const markNotificationRead = async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;
    const { id } = req.params;

    const result = await notifService.markAsRead(id, userId);
    return ok(res, 'Notification marked as read', result);
  } catch (error) {
    return serverError(res, 'Failed to update notification', error);
  }
};

export const markAllNotificationsRead = async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;
    const result = await notifService.markAllAsRead(userId);
    return ok(res, 'All notifications marked as read', result);
  } catch (error) {
    return serverError(res, 'Failed to mark notifications read', error);
  }
};

export const clearAllNotifications = async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;
    const result = await notifService.clearAllNotifications(userId);
    return ok(res, 'All notifications cleared', result);
  } catch (error) {
    return serverError(res, 'Failed to clear notifications', error);
  }
};

