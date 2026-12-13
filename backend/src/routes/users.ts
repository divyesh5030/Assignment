import { Router } from 'express';
import { createUsersController } from '../controllers/users.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import { createUserSchema, updateUserSchema } from '../validators/users.validator.js';

export function createUsersRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createUsersController(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.list));
  router.get('/:id', asyncHandler(controller.getById));
  router.post('/', requireRole('Admin'), validateBody(createUserSchema), asyncHandler(controller.create));
  router.patch('/:id', requireRole('Admin'), validateBody(updateUserSchema), asyncHandler(controller.update));

  return router;
}
