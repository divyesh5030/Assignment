import { Router } from 'express';
import { createPublicApiController } from '../controllers/publicApi.controller.js';
import type { DbExecutor } from '../db.js';
import { createApiKeyMiddleware, requireApiScope } from '../middleware/apiKey.js';
import { asyncHandler } from '../middleware/errors.js';
import { createRateLimitMiddleware, type RateLimitStore } from '../middleware/rateLimit.js';
import { requireTenant } from '../middleware/tenant.js';
import { uploadSinglePdf } from '../middleware/upload.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import type { StorageService } from '../storage.js';
import {
  publicListQuerySchema,
  publicPaymentSchema,
  publicUploadSchema,
} from '../validators/publicApi.validator.js';

export function createPublicApiRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher,
  rateLimitStore: RateLimitStore
): Router {
  const router = Router();
  const requireApiKey = createApiKeyMiddleware(dbExecutor);
  const rateLimiter = createRateLimitMiddleware(rateLimitStore);
  const controller = createPublicApiController(storage, enqueuer, realtime);

  router.use(requireApiKey, requireTenant, rateLimiter);

  router.get('/applications', validateQuery(publicListQuerySchema), asyncHandler(controller.listApplications));
  router.get('/applications/:id', asyncHandler(controller.getApplicationById));
  router.post(
    '/applications',
    requireApiScope('write'),
    ...uploadSinglePdf,
    validateBody(publicUploadSchema),
    asyncHandler(controller.createApplication)
  );
  router.post(
    '/applications/:id/payment',
    requireApiScope('write'),
    validateBody(publicPaymentSchema),
    asyncHandler(controller.recordPayment)
  );

  return router;
}
