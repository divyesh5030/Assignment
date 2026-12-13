import { Router } from 'express';
import { createApplicationsController } from '../controllers/applications.controller.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { uploadSinglePdf } from '../middleware/upload.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { PresenceStore } from '../services/presence.js';
import type { RealtimePublisher } from '../services/realtime.js';
import type { StorageService } from '../storage.js';
import {
  assignOfficerSchema,
  awardApplicationSchema,
  correctValuesSchema,
  disburseApplicationSchema,
  linkApplicantSchema,
  listApplicationsQuerySchema,
  reasonSchema,
  uploadApplicationSchema,
  versionOnlySchema,
} from '../validators/applications.validator.js';

export function createApplicationsRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher,
  presence: PresenceStore
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);
  const controller = createApplicationsController(storage, enqueuer, realtime, presence);

  router.use(requireAuth, requireTenant);

  router.get('/', validateQuery(listApplicationsQuerySchema), asyncHandler(controller.list));
  router.post(
    '/',
    requireRole('Officer', 'Admin'),
    ...uploadSinglePdf,
    validateBody(uploadApplicationSchema),
    asyncHandler(controller.create)
  );

  router.get('/:id', asyncHandler(controller.getById));
  router.get('/:id/document-url', asyncHandler(controller.getDocumentUrl));

  router.get('/:id/presence', asyncHandler(controller.listPresence));
  router.post('/:id/presence', asyncHandler(controller.heartbeatPresence));
  router.delete('/:id/presence', asyncHandler(controller.leavePresence));

  router.get('/:id/values', asyncHandler(controller.listValues));
  router.patch(
    '/:id/values',
    requireRole('Officer', 'Admin'),
    validateBody(correctValuesSchema),
    asyncHandler(controller.correctValues)
  );

  router.post(
    '/:id/link-applicant',
    requireRole('Officer', 'Admin'),
    validateBody(linkApplicantSchema),
    asyncHandler(controller.linkApplicant)
  );
  router.post('/:id/re-extract', requireRole('Officer', 'Admin'), asyncHandler(controller.reExtract));
  router.post(
    '/:id/pickup',
    requireRole('Officer', 'Admin'),
    validateBody(versionOnlySchema),
    asyncHandler(controller.pickup)
  );
  router.post(
    '/:id/assign',
    requireRole('Admin'),
    validateBody(assignOfficerSchema),
    asyncHandler(controller.assign)
  );
  router.post(
    '/:id/accept-late',
    requireRole('Admin'),
    validateBody(reasonSchema),
    asyncHandler(controller.acceptLate)
  );
  router.post(
    '/:id/decline-ineligible',
    requireRole('Officer', 'Admin'),
    validateBody(reasonSchema),
    asyncHandler(controller.declineIneligible)
  );
  router.post(
    '/:id/send-to-review',
    requireRole('Officer', 'Admin'),
    validateBody(versionOnlySchema),
    asyncHandler(controller.sendToReview)
  );

  router.post('/:id/reviews/claim', asyncHandler(controller.claimReview));
  router.post(
    '/:id/award',
    requireRole('Admin'),
    validateBody(awardApplicationSchema),
    asyncHandler(controller.award)
  );
  router.post(
    '/:id/decline',
    requireRole('Admin'),
    validateBody(reasonSchema),
    asyncHandler(controller.decline)
  );
  router.post(
    '/:id/disburse',
    requireRole('Admin'),
    validateBody(disburseApplicationSchema),
    asyncHandler(controller.disburse)
  );

  return router;
}
