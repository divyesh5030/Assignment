import type { Redis } from 'ioredis';
import { createRedisConnection, getRedis } from '../redis.js';

export interface RealtimeEvent {
  type: string;
  orgId: string;
  applicationId?: string;
  payload?: Record<string, unknown>;
  timestamp: string;
}

export function orgEventsChannel(orgId: string): string {
  return `heron:org:${orgId}:events`;
}

export interface RealtimePublisher {
  publish(event: Omit<RealtimeEvent, 'timestamp'>): Promise<void>;
}

export function createRedisRealtimePublisher(redis?: Redis): RealtimePublisher {
  return {
    async publish(event) {
      const client = redis ?? getRedis();
      const fullEvent: RealtimeEvent = {
        ...event,
        timestamp: new Date().toISOString(),
      };
      await client.publish(orgEventsChannel(event.orgId), JSON.stringify(fullEvent));
    },
  };
}

export const noopRealtimePublisher: RealtimePublisher = {
  async publish() {},
};

export function subscribeOrgEvents(
  orgId: string,
  onEvent: (event: RealtimeEvent) => void
): () => Promise<void> {
  const sub = createRedisConnection(false);
  const channel = orgEventsChannel(orgId);

  sub.on('message', (ch, msg) => {
    if (ch !== channel) return;
    try {
      const parsed = JSON.parse(msg) as RealtimeEvent;
      onEvent(parsed);
    } catch {
      // ignore malformed messages
    }
  });

  void sub.subscribe(channel);

  return async () => {
    try {
      await sub.unsubscribe(channel);
      await sub.quit();
    } catch {
      sub.disconnect();
    }
  };
}
