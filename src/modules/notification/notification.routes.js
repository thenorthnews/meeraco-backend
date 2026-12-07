import { Router } from 'express';
import { getNotifications, registerDeviceToken, markNotificationRead, markAllNotificationsRead, clearAllNotifications } from './notification.controller.js';
import { authenticate } from '../../middleware/auth.js';

const router = Router();

router.use(authenticate);

router.get('/', getNotifications);
router.post('/device-token', registerDeviceToken);
router.patch('/:id/read', markNotificationRead);
router.patch('/read-all', markAllNotificationsRead);
router.post('/read-all', markAllNotificationsRead);
router.delete('/', clearAllNotifications);
router.post('/clear-all', clearAllNotifications);

export default router;

