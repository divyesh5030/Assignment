import type { NextFunction, Request, Response } from 'express';
import { TenantDb } from '../db.js';
import { UnauthorizedError } from './errors.js';

/**
 * Ensures every authenticated route handler accesses the database strictly
 * through a caller-org-scoped TenantDb instance.
 */
export function requireTenant(req: Request, _res: Response, next: NextFunction): void {
  const orgId = req.authUser?.orgId ?? req.apiKeyContext?.orgId;
  if (!orgId || !req.tenantDb || !(req.tenantDb instanceof TenantDb)) {
    next(new UnauthorizedError('Missing tenant context'));
    return;
  }
  if (req.tenantDb.orgId !== orgId) {
    next(new UnauthorizedError('Tenant mismatch'));
    return;
  }
  next();
}
