import type { Request, Response } from 'express';
import { getConfig } from '../config.js';
import type { EventSubscriber } from '../routes/events.js';

/**
 * Controller for Server-Sent Events streaming real-time organisation updates.
 */
export function createEventsController(subscriber: EventSubscriber) {
  return {
    stream: (req: Request, res: Response): void => {
      const cfg = getConfig();
      const orgId = req.tenantDb!.orgId;

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const writeEvent = (eventName: string, payload: unknown) => {
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      writeEvent('connected', {
        orgId,
        instance: cfg.INSTANCE_ID,
        timestamp: new Date().toISOString(),
      });

      const unsubscribe = subscriber(orgId, (ev) => {
        writeEvent(ev.type, ev);
      });

      const keepalive = setInterval(() => {
        res.write(': keepalive\n\n');
      }, 20_000);

      req.on('close', () => {
        clearInterval(keepalive);
        void unsubscribe();
      });
    },
  };
}
