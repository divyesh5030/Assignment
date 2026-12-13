import { Router } from 'express';
import { createWebhooksController } from '../controllers/webhooks.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import { createWebhookSchema, updateWebhookSchema } from '../validators/webhooks.validator.js';

export function createWebhooksRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createWebhooksController();

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get('/', asyncHandler(controller.list));
  router.post('/', validateBody(createWebhookSchema), asyncHandler(controller.create));
  router.patch('/:id', validateBody(updateWebhookSchema), asyncHandler(controller.update));
  router.delete('/:id', asyncHandler(controller.remove));
  router.get('/:id/deliveries', asyncHandler(controller.listDeliveries));

  return router;
}
