import { Router } from 'express';
import { createReviewsController } from '../controllers/reviews.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { reassignReviewSchema, submitReviewSchema } from '../validators/reviews.validator.js';

export function createReviewsRouter(
  dbExecutor: DbExecutor,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createReviewsController(enqueuer, realtime);

  router.use(requireAuth, requireTenant);

  router.get('/mine', asyncHandler(controller.listMine));
  router.post('/:reviewId/submit', validateBody(submitReviewSchema), asyncHandler(controller.submit));
  router.post(
    '/:reviewId/reassign',
    requireRole('Admin'),
    validateBody(reassignReviewSchema),
    asyncHandler(controller.reassign)
  );

  return router;
}
