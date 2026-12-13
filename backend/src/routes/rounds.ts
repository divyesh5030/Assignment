import { Router } from 'express';
import { createRoundsController } from '../controllers/rounds.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import { createRoundSchema, updateRoundSchema } from '../validators/rounds.validator.js';

export function createRoundsRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createRoundsController();

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.list));
  router.get('/:id', asyncHandler(controller.getById));
  router.post('/', requireRole('Admin'), validateBody(createRoundSchema), asyncHandler(controller.create));
  router.patch('/:id', requireRole('Admin'), validateBody(updateRoundSchema), asyncHandler(controller.update));

  return router;
}
