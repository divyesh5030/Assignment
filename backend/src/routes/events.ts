import { Router } from 'express';
import { createEventsController } from '../controllers/events.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { requireTenant } from '../middleware/tenant.js';
import { subscribeOrgEvents, type RealtimeEvent } from '../services/realtime.js';

export type EventSubscriber = (
  orgId: string,
  onEvent: (event: RealtimeEvent) => void
) => () => Promise<void>;

export function createEventsRouter(
  dbExecutor: DbExecutor,
  subscriber: EventSubscriber = subscribeOrgEvents
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createEventsController(subscriber);

  router.get('/', requireAuth, requireTenant, controller.stream);

  return router;
}
