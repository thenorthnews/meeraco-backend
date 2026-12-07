const DEFAULT_ALLOWED_ORIGINS = [
  'https://meeraco.cloud',
  'https://www.meeraco.cloud'
];

const LOCAL_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?$/i;

/**
 * Returns true if the request origin is allowed by CLIENT_URL, production domain, or local dev/LAN.
 */
export const isOriginAllowed = (origin) => {
  if (!origin) return true; // Mobile apps, server-to-server, curl/Postman

  const configuredOrigins = (process.env.CLIENT_URL || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const allowedSet = new Set([...DEFAULT_ALLOWED_ORIGINS, ...configuredOrigins]);
  if (allowedSet.has(origin)) return true;

  return LOCAL_ORIGIN_REGEX.test(origin);
};
