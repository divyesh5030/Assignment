import type { NextFunction, Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { getConfig } from '../config.js';
import { getRedis } from '../redis.js';
import { RateLimitError } from './errors.js';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtEpochSeconds: number;
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  consume(keyId: string, limitPerMin: number): Promise<RateLimitResult>;
}

export function createRedisRateLimitStore(redis?: Redis): RateLimitStore {
  return {
    async consume(keyId: string, limitPerMin: number): Promise<RateLimitResult> {
      const client = redis ?? getRedis();
      const nowSeconds = Math.floor(Date.now() / 1000);
      const windowBucket = Math.floor(nowSeconds / 60);
      const resetAtEpochSeconds = (windowBucket + 1) * 60;
      const retryAfterSeconds = Math.max(1, resetAtEpochSeconds - nowSeconds);
      const redisKey = `heron:ratelimit:${keyId}:${windowBucket}`;

      const count = await client.incr(redisKey);
      if (count === 1) {
        await client.expire(redisKey, 65);
      }

      return {
        allowed: count <= limitPerMin,
        limit: limitPerMin,
        remaining: Math.max(0, limitPerMin - count),
        resetAtEpochSeconds,
        retryAfterSeconds,
      };
    },
  };
}

export function createInMemoryRateLimitStore(): RateLimitStore {
  const buckets = new Map<string, number>();

  return {
    async consume(keyId: string, limitPerMin: number): Promise<RateLimitResult> {
      const nowSeconds = Math.floor(Date.now() / 1000);
      const windowBucket = Math.floor(nowSeconds / 60);
      const resetAtEpochSeconds = (windowBucket + 1) * 60;
      const retryAfterSeconds = Math.max(1, resetAtEpochSeconds - nowSeconds);
      const mapKey = `${keyId}:${windowBucket}`;
      const count = (buckets.get(mapKey) ?? 0) + 1;
      buckets.set(mapKey, count);

      return {
        allowed: count <= limitPerMin,
        limit: limitPerMin,
        remaining: Math.max(0, limitPerMin - count),
        resetAtEpochSeconds,
        retryAfterSeconds,
      };
    },
  };
}

export function createRateLimitMiddleware(store: RateLimitStore) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const keyId = req.apiKeyContext?.keyId ?? req.ip ?? 'anonymous';
      const limitPerMin = getConfig().PUBLIC_API_RATE_LIMIT_PER_MIN;
      const result = await store.consume(keyId, limitPerMin);

      res.setHeader('X-RateLimit-Limit', String(result.limit));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader('X-RateLimit-Reset', String(result.resetAtEpochSeconds));

      if (!result.allowed) {
        throw new RateLimitError(
          `Rate limit of ${result.limit} requests/minute exceeded`,
          result.retryAfterSeconds
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
