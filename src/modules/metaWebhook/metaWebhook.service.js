import { submitPublicEnquiry } from '../lead/lead.service.js';
import logger from '../../helpers/logger.js';

const VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || 'meeraco_meta_verify_secret_2026';

/**
 * Validates Meta's webhook challenge request (GET /api/v1/meta/webhook)
 */
export const verifyMetaChallenge = (query) => {
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    logger.info('Meta webhook verification successful');
    return challenge;
  }

  logger.warn('Meta webhook verification failed: Invalid verify token');
  return null;
};

/**
 * Extracts and parses fields from Meta Graph API field_data array
 */
const parseMetaFieldData = (fieldData = []) => {
  const data = {};
  for (const item of fieldData) {
    const key = (item.name || '').toLowerCase().trim();
    const val = Array.isArray(item.values) ? item.values[0] : item.values;
    if (!val) continue;

    if (key.includes('name') || key === 'full_name') {
      data.name = val;
    } else if (key.includes('phone') || key.includes('mobile')) {
      data.phone = val;
    } else if (key.includes('email')) {
      data.email = val;
    } else if (key.includes('city')) {
      data.district = val;
      data.city = val;
    } else if (key.includes('state')) {
      data.state = val;
    } else if (key.includes('kva') || key.includes('capacity') || key.includes('generator')) {
      data.kva = val;
    } else if (key.includes('company') || key.includes('business')) {
      data.company = val;
    } else if (key.includes('location') || key.includes('site')) {
      data.siteLocation = val;
    }
  }
  return data;
};

/**
 * Fetches full lead payload from Meta Graph API using leadgen_id
 */
const fetchLeadFromGraphApi = async (leadgenId) => {
  const accessToken = process.env.META_PAGE_ACCESS_TOKEN;
  if (!accessToken) {
    logger.warn('META_PAGE_ACCESS_TOKEN not set in .env. Skipping Graph API fetch for leadgen_id:', leadgenId);
    return null;
  }

  try {
    const url = `https://graph.facebook.com/v21.0/${leadgenId}?access_token=${accessToken}`;
    const response = await fetch(url);
    if (!response.ok) {
      const errText = await response.text();
      logger.error(`Meta Graph API error (${response.status}):`, errText);
      return null;
    }
    const json = await response.json();
    return json;
  } catch (err) {
    logger.error('Failed to fetch lead data from Meta Graph API:', err.message);
    return null;
  }
};

/**
 * Handles incoming lead notification from Meta Lead Ads (or direct testing payload)
 */
export const processMetaLeadNotification = async (payload) => {
  // Case A: Standard Meta Webhook payload with entries & changes
  if (payload?.object === 'page' && Array.isArray(payload?.entry)) {
    const results = [];
    for (const entry of payload.entry) {
      const changes = entry.changes || [];
      for (const change of changes) {
        if (change.field === 'leadgen' && change.value?.leadgen_id) {
          const leadgenId = change.value.leadgen_id;
          const adId = change.value.ad_id || '';
          const formId = change.value.form_id || '';
          const pageId = change.value.page_id || '';

          logger.info(`Received Meta Leadgen notification for leadgen_id: ${leadgenId}`);

          const metaData = await fetchLeadFromGraphApi(leadgenId);
          if (metaData?.field_data) {
            const parsed = parseMetaFieldData(metaData.field_data);
            const leadResult = await submitPublicEnquiry({
              ...parsed,
              source: 'Meta',
              notes: `Meta Ad Lead (Form ID: ${formId}, Ad ID: ${adId}, Page ID: ${pageId})`
            });
            results.push(leadResult);
          } else {
            // In case token is not yet configured, record placeholder or log
            logger.info(`Leadgen ID ${leadgenId} received. Set META_PAGE_ACCESS_TOKEN in .env to auto-fetch details.`);
          }
        }
      }
    }
    return { success: true, processedCount: results.length, items: results };
  }

  // Case B: Direct / Simulated / Testing payload (e.g. from Postman, Zapier, or Pabbly webhook)
  if (payload?.name && payload?.phone) {
    logger.info('Processing direct Meta lead payload');
    const result = await submitPublicEnquiry({
      name: payload.name,
      phone: payload.phone,
      email: payload.email || '',
      state: payload.state || '',
      district: payload.district || payload.city || '',
      kva: payload.kva || null,
      company: payload.company || '',
      siteLocation: payload.siteLocation || payload.address || '',
      source: payload.source || 'Meta',
      notes: payload.notes || 'Meta Lead Form submission'
    });
    return { success: true, lead: result };
  }

  return { success: true, message: 'Webhook received but no actionable lead data found.' };
};
