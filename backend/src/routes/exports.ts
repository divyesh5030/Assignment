import { Router } from 'express';
import { createExportsController } from '../controllers/exports.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { StorageService } from '../storage.js';
import { createExportSchema } from '../validators/exports.validator.js';

export function createExportsRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createExportsController(storage, enqueuer);

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.list));
  router.post('/', validateBody(createExportSchema), asyncHandler(controller.create));
  router.get('/:id', asyncHandler(controller.getById));

  return router;
}
