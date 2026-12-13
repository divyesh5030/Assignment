import { Router } from 'express';
import { createReportsController } from '../controllers/reports.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateQuery } from '../middleware/validate.js';
import { reportFilterSchema } from '../validators/reports.validator.js';

export { assignSharedRanks, type RankableApplication } from '../services/reporting.js';

export function createReportsRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createReportsController();

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get('/round-ranking', validateQuery(reportFilterSchema), asyncHandler(controller.roundRanking));
  router.get('/budget-use', validateQuery(reportFilterSchema), asyncHandler(controller.budgetUse));
  router.get('/decision-times', validateQuery(reportFilterSchema), asyncHandler(controller.decisionTimes));
  router.get('/pending-reviews', validateQuery(reportFilterSchema), asyncHandler(controller.pendingReviews));

  return router;
}
