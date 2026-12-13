import { useEffect, useRef } from 'react';

export interface SseMessage {
  type: string;
  orgId: string;
  applicationId?: string;
  payload?: Record<string, unknown>;
  timestamp: string;
}

const EVENT_TYPES = [
  'application.created',
  'application.updated',
  'application.extracted',
  'application.extraction_failed',
  'application.status_changed',
  'review.claimed',
  'review.submitted',
  'review.reassigned',
  'review.voided',
  'export.ready',
];

export function useOrgEvents(enabled: boolean, onEvent: (ev: SseMessage) => void): void {
  const cbRef = useRef(onEvent);
  cbRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;

    const es = new EventSource('/api/events', { withCredentials: true });
    const handlers: Array<[string, EventListener]> = [];

    for (const type of EVENT_TYPES) {
      const listener: EventListener = (e) => {
        const msgEvent = e as MessageEvent;
        try {
          const parsed = JSON.parse(String(msgEvent.data)) as SseMessage;
          cbRef.current(parsed);
        } catch {
          // ignore parse errors
        }
      };
      es.addEventListener(type, listener);
      handlers.push([type, listener]);
    }

    return () => {
      for (const [type, listener] of handlers) {
        es.removeEventListener(type, listener);
      }
      es.close();
    };
  }, [enabled]);
}
