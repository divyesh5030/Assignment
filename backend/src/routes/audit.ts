import { Router } from 'express';
import { createAuditController } from '../controllers/audit.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateQuery } from '../middleware/validate.js';
import { auditQuerySchema } from '../validators/audit.validator.js';

export function createAuditRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createAuditController();

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get('/', validateQuery(auditQuerySchema), asyncHandler(controller.list));

  return router;
}
