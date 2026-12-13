import { Router } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import { loginSchema, updateMeSchema } from '../validators/auth.validator.js';

export function createAuthRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createAuthController(dbExecutor);

  router.post('/login', validateBody(loginSchema), asyncHandler(controller.login));
  router.post('/logout', controller.logout);
  router.get('/me', requireAuth, requireTenant, asyncHandler(controller.me));
  router.patch(
    '/me',
    requireAuth,
    requireTenant,
    validateBody(updateMeSchema),
    asyncHandler(controller.updateMe)
  );

  return router;
}
