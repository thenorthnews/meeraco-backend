import { Router } from 'express';
import {
  lookupLeadByPhone,
  getLeads,
  getLeadById,
  getLeadActivities,
  createLead,
  updateLead,
  updateLeadStage,
  reassignLead,
  deleteLead,
  sendLeadEmailController
} from './lead.controller.js';
import { authenticate } from '../../middleware/auth.js';
import { checkPermission } from '../../middleware/checkPermission.js';

const router = Router();

router.use(authenticate);

router.get('/', getLeads);
router.get('/lookup', lookupLeadByPhone);
router.get('/:id',getLeadById);
router.get('/:id/activities', getLeadActivities);
router.post('/', createLead);
router.post('/addLead', createLead);
router.put('/:id', checkPermission('leads', 'edit'), updateLead);
router.patch('/:id/stage', updateLeadStage);
router.patch('/:id/reassign', reassignLead);
router.delete('/:id', deleteLead);
router.post('/:id/send-email', sendLeadEmailController);

export default router;
