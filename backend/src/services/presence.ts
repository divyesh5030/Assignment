import type { Redis } from 'ioredis';
import { getConfig } from '../config.js';
import { getRedis } from '../redis.js';

export interface PresenceViewer {
  userId: string;
  name: string;
  role: string;
  lastSeenAt: string;
}

export interface PresenceStore {
  heartbeat(orgId: string, applicationId: string, viewer: PresenceViewer): Promise<PresenceViewer[]>;
  list(orgId: string, applicationId: string): Promise<PresenceViewer[]>;
  leave(orgId: string, applicationId: string, userId: string): Promise<PresenceViewer[]>;
}

function zsetKey(orgId: string, appId: string): string {
  return `heron:presence:${orgId}:${appId}:z`;
}

function metaKey(orgId: string, appId: string): string {
  return `heron:presence:${orgId}:${appId}:meta`;
}

export function createRedisPresenceStore(redis?: Redis): PresenceStore {
  const getClient = () => redis ?? getRedis();

  const pruneAndList = async (
    client: Redis,
    orgId: string,
    appId: string,
    nowMs: number
  ): Promise<PresenceViewer[]> => {
    const zKey = zsetKey(orgId, appId);
    const mKey = metaKey(orgId, appId);

    await client.zremrangebyscore(zKey, '-inf', nowMs);
    const activeIds = await client.zrange(zKey, 0, -1);
    if (activeIds.length === 0) {
      return [];
    }

    const rawMetas = await client.hmget(mKey, ...activeIds);
    const viewers: PresenceViewer[] = [];
    for (let i = 0; i < activeIds.length; i++) {
      const raw = rawMetas[i];
      if (!raw) continue;
      try {
        viewers.push(JSON.parse(raw) as PresenceViewer);
      } catch {
        // ignore malformed entry
      }
    }
    return viewers;
  };

  return {
    async heartbeat(orgId, applicationId, viewer) {
      const cfg = getConfig();
      const ttlMs = cfg.PRESENCE_TTL_SECONDS * 1000;
      const nowMs = Date.now();
      const client = getClient();
      const zKey = zsetKey(orgId, applicationId);
      const mKey = metaKey(orgId, applicationId);

      await client
        .multi()
        .zadd(zKey, nowMs + ttlMs, viewer.userId)
        .hset(mKey, viewer.userId, JSON.stringify(viewer))
        .expire(zKey, cfg.PRESENCE_TTL_SECONDS * 2)
        .expire(mKey, cfg.PRESENCE_TTL_SECONDS * 2)
        .exec();

      return pruneAndList(client, orgId, applicationId, nowMs);
    },

    async list(orgId, applicationId) {
      return pruneAndList(getClient(), orgId, applicationId, Date.now());
    },

    async leave(orgId, applicationId, userId) {
      const client = getClient();
      await client
        .multi()
        .zrem(zsetKey(orgId, applicationId), userId)
        .hdel(metaKey(orgId, applicationId), userId)
        .exec();
      return pruneAndList(client, orgId, applicationId, Date.now());
    },
  };
}

export function createInMemoryPresenceStore(ttlSeconds = 30): PresenceStore {
  const rooms = new Map<string, Map<string, { viewer: PresenceViewer; expiresAt: number }>>();

  const getRoom = (orgId: string, appId: string) => {
    const key = `${orgId}:${appId}`;
    let room = rooms.get(key);
    if (!room) {
      room = new Map();
      rooms.set(key, room);
    }
    const now = Date.now();
    for (const [uid, entry] of room.entries()) {
      if (entry.expiresAt <= now) room.delete(uid);
    }
    return room;
  };

  return {
    async heartbeat(orgId, applicationId, viewer) {
      const room = getRoom(orgId, applicationId);
      room.set(viewer.userId, { viewer, expiresAt: Date.now() + ttlSeconds * 1000 });
      return [...room.values()].map((v) => v.viewer);
    },
    async list(orgId, applicationId) {
      const room = getRoom(orgId, applicationId);
      return [...room.values()].map((v) => v.viewer);
    },
    async leave(orgId, applicationId, userId) {
      const room = getRoom(orgId, applicationId);
      room.delete(userId);
      return [...room.values()].map((v) => v.viewer);
    },
  };
}
