import { Router } from 'express';
import { createApplicantsController } from '../controllers/applicants.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { validateBody } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import { createApplicantSchema, updateApplicantSchema } from '../validators/applicants.validator.js';

export function createApplicantsRouter(dbExecutor: DbExecutor, enqueuer: JobEnqueuer): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createApplicantsController(enqueuer);

  router.use(requireAuth, requireTenant);

  router.get('/', asyncHandler(controller.list));
  router.get('/:id', asyncHandler(controller.getById));
  // Only Admins can read decrypted IBAN, and every read is audited
  router.get('/:id/iban', requireRole('Admin'), asyncHandler(controller.getIban));
  router.post(
    '/',
    requireRole('Officer', 'Admin'),
    validateBody(createApplicantSchema),
    asyncHandler(controller.create)
  );
  router.patch(
    '/:id',
    requireRole('Officer', 'Admin'),
    validateBody(updateApplicantSchema),
    asyncHandler(controller.update)
  );

  return router;
}
