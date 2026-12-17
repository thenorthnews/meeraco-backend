import IORedis from 'ioredis';

let redisConnection = null;
let redisAvailable = false;

export const getRedisConnection = () => {
  if (redisConnection) return redisConnection;

  const redisUrl = process.env.REDIS_URL;
  const options = {
    maxRetriesPerRequest: null, // Required by BullMQ
    enableReadyCheck: false,
    retryStrategy: (times) => {
      if (times > 3) {
        redisAvailable = false;
        return null; // Stop retrying after 3 attempts so app doesn't hang
      }
      return Math.min(times * 500, 2000);
    },
  };

  redisConnection = redisUrl
    ? new IORedis(redisUrl, options)
    : new IORedis({
        host: process.env.REDIS_HOST || '127.0.0.1',
        port: Number(process.env.REDIS_PORT) || 6379,
        password: process.env.REDIS_PASSWORD || undefined,
        ...options,
      });

  redisConnection.on('ready', () => {
    redisAvailable = true;
    console.log('✅ Redis connected for BullMQ background queues');
  });

  redisConnection.on('error', (err) => {
    redisAvailable = false;
    if (err.code === 'ECONNREFUSED') {
      console.warn('⚠️ Redis not reachable (ECONNREFUSED). Background jobs will use async fallback.');
    } else {
      console.warn('⚠️ Redis error:', err.message);
    }
  });

  return redisConnection;
};

export const isRedisAvailable = () => redisAvailable;
