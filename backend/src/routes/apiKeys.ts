import { Router } from 'express';
import { createApiKeysController } from '../controllers/apiKeys.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import { createApiKeySchema } from '../validators/apiKeys.validator.js';

export function createApiKeysRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createApiKeysController();

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get('/', asyncHandler(controller.list));
  router.post('/', validateBody(createApiKeySchema), asyncHandler(controller.create));
  router.post('/:id/revoke', asyncHandler(controller.revoke));

  return router;
}
