import { Router } from 'express';
import { verifyWebhook, handleWebhook } from './metaWebhook.controller.js';

const router = Router();

// Meta Lead Ads Webhook endpoints (Public - Verified via Meta Token)
router.get('/webhook', verifyWebhook);
router.post('/webhook', handleWebhook);

export default router;
