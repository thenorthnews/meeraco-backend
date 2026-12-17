import { Quotation } from '../models/index.js';
import logger from '../helpers/logger.js';

let expiryTimer = null;

export const runQuotationExpirySweep = async () => {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const result = await Quotation.updateMany(
      {
        status: 'Sent',
        isDeleted: { $ne: true },
        isSuperseded: { $ne: true },
        createdAt: { $lte: sevenDaysAgo }
      },
      {
        $set: { status: 'Expired' }
      }
    );
    if (result.modifiedCount > 0) {
      logger.info(`[Quotation Expiry Cron] Marked ${result.modifiedCount} quotation(s) as Expired.`);
    }
  } catch (err) {
    logger.error('[Quotation Expiry Cron] Error:', err);
  }
};

const msUntilNextIstMidnight = () => {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const nextMidnightIst = new Date(Date.UTC(
    nowIst.getUTCFullYear(),
    nowIst.getUTCMonth(),
    nowIst.getUTCDate() + 1,
    0, 0, 0, 0
  ));
  return Math.max(1000, nextMidnightIst.getTime() - nowIst.getTime());
};

const scheduleNextRun = () => {
  const delay = msUntilNextIstMidnight();
  expiryTimer = setTimeout(async () => {
    await runQuotationExpirySweep();
    scheduleNextRun();
  }, delay);
};

export const startQuotationExpiryJob = () => {
  if (expiryTimer) return;
  scheduleNextRun();
};

export const stopQuotationExpiryJob = () => {
  if (expiryTimer) {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }
};
