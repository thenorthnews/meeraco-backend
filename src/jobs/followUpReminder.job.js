import { FollowUp, Lead } from '../models/index.js';
import { notifyEvent, NOTIFICATION_TYPE } from '../modules/notification/notification.service.js';

const CHECK_INTERVAL_MS = 30 * 1000;
const THIRTY_MIN_MS = 30 * 60 * 1000;
const TWO_MIN_MS = 2 * 60 * 1000;
const GRACE_PAST_MS = 30 * 1000;

let timer = null;
let isRunning = false;

const formatIstTime = (date) => {
  try {
    return new Date(date).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata'
    });
  } catch {
    return '';
  }
};

export const runFollowUpReminderCheck = async () => {
  if (isRunning) return;
  isRunning = true;

  try {
    const now = Date.now();
    const upperBound = new Date(now + THIRTY_MIN_MS);
    const lowerBound = new Date(now - GRACE_PAST_MS);

    const candidates = await FollowUp.find({
      status: 'Pending',
      followUpAt: { $gte: lowerBound, $lte: upperBound },
      $or: [
        { reminder30Sent: { $ne: true } },
        { reminder2Sent: { $ne: true } }
      ]
    })
      .select('_id leadId assignedToId createdById type followUpAt createdAt reminder30Sent reminder2Sent')
      .lean();

    if (!candidates.length) return;

    const leadIds = [...new Set(candidates.map(f => f.leadId?.toString()).filter(Boolean))];
    const leads = leadIds.length
      ? await Lead.find({ _id: { $in: leadIds } }).select('name company leadNumber assignedToId').lean()
      : [];
    const leadMap = new Map(leads.map(l => [l._id.toString(), l]));

    for (const f of candidates) {
      const dueMs = new Date(f.followUpAt).getTime();
      const diffMs = dueMs - now;
      const linkedLead = f.leadId ? leadMap.get(f.leadId.toString()) : null;
      const targetUserId = f.assignedToId || linkedLead?.assignedToId || f.createdById;
      if (!targetUserId) continue;

      const commonData = {
        userId: targetUserId,
        followUpId: f._id.toString(),
        leadId: linkedLead?._id?.toString() || f.leadId?.toString() || '',
        number: linkedLead?.leadNumber || '',
        leadLabel: linkedLead?.name || linkedLead?.company || 'Lead',
        followUpType: f.type || 'Follow-Up',
        timeLabel: formatIstTime(f.followUpAt),
        actorName: 'System Reminder'
      };

      // 2-minute reminder (from -30s up to +2m before followUpAt)
      if (!f.reminder2Sent && diffMs <= TWO_MIN_MS && diffMs >= -GRACE_PAST_MS) {
        const locked = await FollowUp.findOneAndUpdate(
          { _id: f._id, reminder2Sent: { $ne: true } },
          { $set: { reminder2Sent: true } },
          { new: true }
        );
        if (locked) {
          await notifyEvent(NOTIFICATION_TYPE.FOLLOWUP_REMINDER_2M, commonData);
        }
        continue;
      }

      // 30-minute reminder (only if scheduled >= 30m in advance, from >2m up to 30m before followUpAt)
      const leadTimeMs = f.createdAt ? (dueMs - new Date(f.createdAt).getTime()) : THIRTY_MIN_MS;
      if (!f.reminder30Sent && leadTimeMs >= THIRTY_MIN_MS && diffMs > TWO_MIN_MS && diffMs <= THIRTY_MIN_MS) {
        const locked = await FollowUp.findOneAndUpdate(
          { _id: f._id, reminder30Sent: { $ne: true } },
          { $set: { reminder30Sent: true } },
          { new: true }
        );
        if (locked) {
          await notifyEvent(NOTIFICATION_TYPE.FOLLOWUP_REMINDER_30M, commonData);
        }
      }
    }
  } catch (err) {
    console.warn('Follow-up reminder job error:', err.message);
  } finally {
    isRunning = false;
  }
};

export const startFollowUpReminderJob = () => {
  if (timer) return () => stopFollowUpReminderJob();
  setTimeout(() => {
    runFollowUpReminderCheck().catch(() => {});
  }, 5000);
  timer = setInterval(() => {
    runFollowUpReminderCheck().catch(() => {});
  }, CHECK_INTERVAL_MS);
  console.log('⏰ Follow-up reminder job started (30m & 2m alerts)');
  return () => stopFollowUpReminderJob();
};

export const stopFollowUpReminderJob = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};
