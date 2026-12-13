import { Router } from 'express';
import { createRulesController } from '../controllers/rules.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import {
  createRuleSchema,
  reorderRulesSchema,
  updateRuleSchema,
} from '../validators/rules.validator.js';

export { rowToRuleRecord } from '../services/rulesEngine.js';

export function createRulesRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createRulesController();

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.list));
  router.post('/', requireRole('Admin'), validateBody(createRuleSchema), asyncHandler(controller.create));
  router.post('/reorder', requireRole('Admin'), validateBody(reorderRulesSchema), asyncHandler(controller.reorder));
  router.patch('/:id', requireRole('Admin'), validateBody(updateRuleSchema), asyncHandler(controller.update));
  router.delete('/:id', requireRole('Admin'), asyncHandler(controller.remove));

  return router;
}
