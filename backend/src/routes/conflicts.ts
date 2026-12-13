import { Router } from 'express';
import { createConflictsController } from '../controllers/conflicts.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { createConflictSchema } from '../validators/conflicts.validator.js';

export function createConflictsRouter(
  dbExecutor: DbExecutor,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createConflictsController(enqueuer, realtime);

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.list));
  router.post('/', validateBody(createConflictSchema), asyncHandler(controller.create));
  router.delete('/:id', asyncHandler(controller.remove));

  return router;
}
