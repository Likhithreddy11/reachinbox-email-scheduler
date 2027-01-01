import Redis, { RedisOptions } from 'ioredis';
import { getEnv } from '../config/env';
import { logger } from '../config/logger';

let sharedRedisClient: Redis | null = null;

export function createRedisClient(url?: string, options?: RedisOptions): Redis {
  const redisUrl = url ?? getEnv().REDIS_URL;
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null, // Required by BullMQ
    enableReadyCheck: true,
    retryStrategy(times) {
      return Math.min(times * 200, 3000);
    },
    ...options,
  });

  client.on('error', (err) => {
    logger.error({ err: { message: err.message } }, 'Redis connection error');
  });

  return client;
}

export function getRedisClient(): Redis {
  if (!sharedRedisClient) {
    sharedRedisClient = createRedisClient();
  }
  return sharedRedisClient;
}

export async function disconnectRedis(): Promise<void> {
  if (sharedRedisClient) {
    try {
      await sharedRedisClient.quit();
    } catch {
      sharedRedisClient.disconnect();
    }
    sharedRedisClient = null;
  }
}

export async function checkRedisHealth(): Promise<boolean> {
  try {
    const client = getRedisClient();
    const pong = await client.ping();
    return pong === 'PONG';
  } catch (err) {
    logger.error({ err }, 'Redis health check failed');
    return false;
  }
}
