import * as metaWebhookService from './metaWebhook.service.js';
import logger from '../../helpers/logger.js';

/**
 * Verification endpoint for Meta Webhook setup (GET /api/v1/meta/webhook)
 */
export const verifyWebhook = (req, res) => {
  try {
    const challenge = metaWebhookService.verifyMetaChallenge(req.query);
    if (challenge) {
      // Meta expects the raw challenge string with 200 OK
      return res.status(200).send(challenge);
    }
    return res.status(403).json({ error: 'Verification failed. Token mismatch.' });
  } catch (error) {
    logger.error('Meta verification error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};

/**
 * Event receiver endpoint for Meta Lead Ads (POST /api/v1/meta/webhook)
 */
export const handleWebhook = async (req, res) => {
  try {
    // 1. Immediately acknowledge Meta to prevent duplicate webhook retries
    res.status(200).send('EVENT_RECEIVED');

    // 2. Process the lead payload asynchronously in the background
    await metaWebhookService.processMetaLeadNotification(req.body);
  } catch (error) {
    logger.error('Meta lead webhook processing error:', error);
  }
};
