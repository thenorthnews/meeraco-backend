import { Queue, Worker } from 'bullmq';
import { getRedisConnection, isRedisAvailable } from '../config/redis.js';
import * as quotationService from '../modules/quotation/quotation.service.js';
import { sendLeadEmail } from '../helpers/email.helper.js';

const QUEUE_NAME = 'email-queue';

let emailQueue = null;
let emailWorker = null;

export const initEmailQueue = () => {
  if (!process.env.REDIS_URL && !process.env.REDIS_HOST) {
    console.log('ℹ️ Redis not configured in .env — email queue using async background fallback.');
    return { emailQueue: null, emailWorker: null };
  }

  const connection = getRedisConnection();

  if (!emailQueue) {
    emailQueue = new Queue(QUEUE_NAME, {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
        removeOnComplete: true,
        removeOnFail: 100,
      },
    });
  }

  if (!emailWorker) {
    emailWorker = new Worker(
      QUEUE_NAME,
      async (job) => {
        if (job.name === 'send-quotation-email') {
          const { quotationId, payload, user } = job.data;
          const result = await quotationService.emailQuotationToClient(quotationId, payload, user);
          return result;
        }
        if (job.name === 'send-lead-email') {
          const result = await sendLeadEmail(job.data);
          return result;
        }
      },
      {
        connection,
        concurrency: 5,
      }
    );

    emailWorker.on('completed', (job, result) => {
      console.log(`📧 [BullMQ] Job ${job.id} (${job.name}) completed -> ${result?.sentTo || 'ok'}`);
    });

    emailWorker.on('failed', (job, err) => {
      console.error(`❌ [BullMQ] Job ${job?.id} (${job?.name}) failed:`, err.message);
    });
  }

  return { emailQueue, emailWorker };
};

export const enqueueQuotationEmail = async ({ quotationId, payload, user }) => {
  // If Redis is connected, push to BullMQ queue
  if (isRedisAvailable() && emailQueue) {
    const job = await emailQueue.add('send-quotation-email', {
      quotationId,
      payload,
      user: user ? { _id: user._id, name: user.name, email: user.email, role: user.role } : null,
    });
    return { queued: true, mode: 'bullmq', jobId: job.id };
  }

  // Graceful fallback if Redis is not running yet: run async in background so HTTP responds immediately
  setImmediate(async () => {
    try {
      const result = await quotationService.emailQuotationToClient(quotationId, payload, user);
      console.log(`📧 [Async Fallback] Quotation email sent -> ${result?.sentTo || 'ok'}`);
    } catch (err) {
      console.error('❌ [Async Fallback] Quotation email failed:', err.message);
    }
  });

  return { queued: true, mode: 'async-fallback' };
};

export const enqueueLeadEmail = async ({ toEmail, cc, subject, message }) => {
  if (isRedisAvailable() && emailQueue) {
    const job = await emailQueue.add('send-lead-email', { toEmail, cc, subject, message });
    return { queued: true, mode: 'bullmq', jobId: job.id };
  }

  setImmediate(async () => {
    try {
      const result = await sendLeadEmail({ toEmail, cc, subject, message });
      console.log(`📧 [Async Fallback] Lead email sent -> ${result?.toEmail || toEmail}`);
    } catch (err) {
      console.error('❌ [Async Fallback] Lead email failed:', err.message);
    }
  });

  return { queued: true, mode: 'async-fallback' };
};

export const closeEmailQueue = async () => {
  if (emailWorker) await emailWorker.close();
  if (emailQueue) await emailQueue.close();
};
