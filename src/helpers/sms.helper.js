import logger from './logger.js';

/**
 * Send 6-digit login OTP SMS via 2Factor.in API.
 * Gracefully skips if TWOFACTOR_API_KEY is not configured.
 */
export const sendPhoneOTPSMS = async (mobile, otp) => {
  const apiKey = (process.env.TWOFACTOR_API_KEY || '').trim();
  if (!apiKey) {
    logger.info(`[2FACTOR SMS SKIPPED] TWOFACTOR_API_KEY not set (Mobile: +91${mobile})`);
    return { skipped: true };
  }

  const templateName = (process.env.TWOFACTOR_TEMPLATE_NAME || '').trim();
  const baseUrl = `https://2factor.in/API/V1/${encodeURIComponent(apiKey)}/SMS/+91${encodeURIComponent(mobile)}/${encodeURIComponent(otp)}`;
  const url = templateName ? `${baseUrl}/${encodeURIComponent(templateName)}` : baseUrl;

  try {
    const response = await fetch(url, { method: 'GET' });
    const data = await response.json().catch(() => ({}));

    if (!response.ok || data?.Status === 'Error') {
      logger.warn(`[2FACTOR SMS FAILED] Mobile: +91${mobile} | Details: ${data?.Details || response.statusText}`);
      return { success: false, details: data?.Details || response.statusText };
    }

    logger.info(`[2FACTOR SMS SENT] Mobile: +91${mobile} | SessionId: ${data?.Details || 'ok'}`);
    return { success: true, details: data?.Details };
  } catch (error) {
    logger.error(`[2FACTOR SMS ERROR] Mobile: +91${mobile} | ${error.message}`);
    return { success: false, details: error.message };
  }
};
