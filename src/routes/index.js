import { Router } from 'express';
import authRoutes from '../modules/auth/auth.routes.js';
import userRoutes from '../modules/user/user.routes.js';
import branchRoutes from '../modules/branch/branch.routes.js';
import leadRoutes from '../modules/lead/lead.routes.js';
import customerRoutes from '../modules/customer/customer.routes.js';
import quotationRoutes from '../modules/quotation/quotation.routes.js';
import productRoutes from '../modules/product/product.routes.js';
import roleRoutes from '../modules/role/role.routes.js';
import settingsRoutes from '../modules/settings/settings.routes.js';
import dashboardRoutes from '../modules/dashboard/dashboard.routes.js';
import notificationRoutes from '../modules/notification/notification.routes.js';
import followUpRoutes from '../modules/followUp/followUp.routes.js';
import { createFollowUp } from '../modules/followUp/followUp.controller.js';
import { createLead } from '../modules/lead/lead.controller.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

router.get('/health', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    service: 'Meeraco CRM API',
    architecture: 'Modular Feature Architecture'
  });
});

router.use('/dashboard', authenticate, dashboardRoutes);
router.use('/auth', authRoutes);
router.use('/users', authenticate, userRoutes);
router.use('/branches', authenticate, branchRoutes);
router.use('/leads', authenticate, leadRoutes);
router.post('/addLead', authenticate, createLead);
router.post('/add-lead', authenticate, createLead);
router.use('/customers', authenticate, customerRoutes);
router.use('/quotations', authenticate, quotationRoutes);
router.use('/products', authenticate, productRoutes);
router.use('/roles', authenticate, roleRoutes);
router.use('/settings', authenticate, settingsRoutes);
router.use('/notifications', authenticate, notificationRoutes);
router.use('/follow-ups', authenticate, followUpRoutes);
router.use('/followups', authenticate, followUpRoutes);
router.post('/addFollow', authenticate, createFollowUp);
router.post('/add-follow', authenticate, createFollowUp);
router.post('/addFollowUp', authenticate, createFollowUp);
router.post('/add-follow-up', authenticate, createFollowUp);
router.post('/add-followup', authenticate, createFollowUp);

export default router;
