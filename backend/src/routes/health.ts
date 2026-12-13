import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller.js';
import { asyncHandler } from '../middleware/errors.js';

export interface HealthChecks {
  checkDb: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
  checkStorage: () => Promise<boolean>;
}

export function createHealthRouter(checks: HealthChecks): Router {
  const router = Router();
  const controller = createHealthController(checks);

  router.get('/healthz', controller.healthz);
  router.get('/readyz', asyncHandler(controller.readyz));

  return router;
}
