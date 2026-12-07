import mongoose from 'mongoose';

let cachedAutoCap = null;
let cacheExpiresAt = 0;

/**
 * Capitalizes the first letter of each word in a string (Title Case).
 */
export const capitalizeWords = (str) => {
  if (!str || typeof str !== 'string') return str;
  const trimmed = str.trim();
  if (!trimmed) return '';
  return trimmed
    .split(/\s+/)
    .map(word => (word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : ''))
    .join(' ');
};

export const invalidateFormatSettingCache = () => {
  cachedAutoCap = null;
  cacheExpiresAt = 0;
};

/**
 * Checks global GeneralSetting.autoCapitalizeNames (cached for 5s, defaults to true).
 */
export const isAutoCapitalizeEnabled = async () => {
  const now = Date.now();
  if (cachedAutoCap !== null && now < cacheExpiresAt) {
    return cachedAutoCap;
  }
  try {
    const GeneralSetting = mongoose.models.GeneralSetting;
    if (!GeneralSetting) return true;
    const doc = await GeneralSetting.findOne().select('autoCapitalizeNames').lean();
    cachedAutoCap = doc ? doc.autoCapitalizeNames !== false : true;
    cacheExpiresAt = now + 5000;
    return cachedAutoCap;
  } catch {
    return true;
  }
};

/**
 * Normalizes specified fields on a Mongoose document before save.
 */
export const applyTitleCaseToDoc = async (doc, fields = []) => {
  if (!doc || !Array.isArray(fields) || !fields.length) return;
  const enabled = await isAutoCapitalizeEnabled();
  if (!enabled) return;

  for (const field of fields) {
    const val = doc[field];
    if (typeof val === 'string' && val.trim()) {
      doc[field] = capitalizeWords(val);
    } else if (Array.isArray(val)) {
      doc[field] = val.map(item => (typeof item === 'string' && item.trim() ? capitalizeWords(item) : item));
    }
  }
};

/**
 * Normalizes specified fields on a Mongoose findOneAndUpdate payload.
 */
export const applyTitleCaseToUpdate = async (update, fields = []) => {
  if (!update || !Array.isArray(fields) || !fields.length) return;
  const enabled = await isAutoCapitalizeEnabled();
  if (!enabled) return;

  const normalizeTarget = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const field of fields) {
      const val = obj[field];
      if (typeof val === 'string' && val.trim()) {
        obj[field] = capitalizeWords(val);
      } else if (Array.isArray(val)) {
        obj[field] = val.map(item => (typeof item === 'string' && item.trim() ? capitalizeWords(item) : item));
      }
    }
  };

  normalizeTarget(update);
  if (update.$set) normalizeTarget(update.$set);
};
