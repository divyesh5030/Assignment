import { Redis } from 'ioredis';
import { getConfig } from './config.js';

let redisClient: Redis | null = null;

export function getRedis(): Redis {
  if (!redisClient) {
    const cfg = getConfig();
    redisClient = new Redis(cfg.REDIS_URL, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });
  }
  return redisClient;
}

export function createRedisConnection(forBullMq = false): Redis {
  const cfg = getConfig();
  return new Redis(cfg.REDIS_URL, {
    maxRetriesPerRequest: forBullMq ? null : 3,
    enableReadyCheck: true,
  });
}

export async function checkRedisHealth(): Promise<boolean> {
  const res = await getRedis().ping();
  return res === 'PONG';
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit();
    redisClient = null;
  }
}
