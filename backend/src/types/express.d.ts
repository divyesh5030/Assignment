import type { TenantDb } from '../db.js';
import type { AuthUser } from '../middleware/auth.js';

export interface ApiKeyContext {
  keyId: string;
  orgId: string;
  name: string;
  scope: 'read' | 'write';
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      apiKeyContext?: ApiKeyContext;
      tenantDb?: TenantDb;
      validatedBody?: unknown;
      validatedQuery?: unknown;
    }
  }
}

export {};
