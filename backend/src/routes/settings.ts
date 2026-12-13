import { Router } from 'express';
import { createSettingsController } from '../controllers/settings.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import { updateSettingsSchema } from '../validators/settings.validator.js';

export function createSettingsRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createSettingsController();

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.get));
  router.patch('/', requireRole('Admin'), validateBody(updateSettingsSchema), asyncHandler(controller.update));

  return router;
}
