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

router.use('/dashboard', dashboardRoutes);
router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/branches', branchRoutes);
router.use('/leads', leadRoutes);
router.post('/addLead', authenticate, createLead);
router.post('/add-lead', authenticate, createLead);
router.use('/customers', customerRoutes);
router.use('/quotations', quotationRoutes);
router.use('/products', productRoutes);
router.use('/roles', roleRoutes);
router.use('/settings', settingsRoutes);
router.use('/notifications', notificationRoutes);

export default router;
