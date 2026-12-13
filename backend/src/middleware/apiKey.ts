import type { NextFunction, Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { type DbExecutor, TenantDb } from '../db.js';
import { hashApiKey } from '../services/crypto.js';
import { ForbiddenError, UnauthorizedError } from './errors.js';

export function extractRawApiKey(req: Request): string | null {
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim()) {
    return xApiKey.trim();
  }
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  return null;
}

export function createApiKeyMiddleware(dbExecutor: DbExecutor) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawKey = extractRawApiKey(req);
      if (!rawKey) {
        throw new UnauthorizedError('API key required via Authorization: Bearer or X-API-Key');
      }

      const hashed = hashApiKey(rawKey);
      const [rows] = await dbExecutor.execute<RowDataPacket[]>(
        `SELECT id, org_id, name, scope, revoked_at
         FROM api_keys
         WHERE key_hash = ?
         LIMIT 1`,
        [hashed]
      );
      const keyRow = rows[0];
      if (!keyRow || keyRow.revoked_at !== null) {
        throw new UnauthorizedError('Invalid or revoked API key');
      }

      const orgId = String(keyRow.org_id);
      const keyId = String(keyRow.id);

      req.apiKeyContext = {
        keyId,
        orgId,
        name: String(keyRow.name),
        scope: keyRow.scope as 'read' | 'write',
      };
      req.tenantDb = new TenantDb(dbExecutor, orgId);

      // Update last_used_at best-effort without blocking request
      void dbExecutor
        .execute('UPDATE api_keys SET last_used_at = ? WHERE id = ? AND org_id = ?', [
          new Date(),
          keyId,
          orgId,
        ])
        .catch(() => {});

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireApiScope(requiredScope: 'read' | 'write') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const ctx = req.apiKeyContext;
    if (!ctx) {
      next(new UnauthorizedError('API key required'));
      return;
    }
    if (requiredScope === 'write' && ctx.scope !== 'write') {
      next(new ForbiddenError('API key does not have write permission'));
      return;
    }
    next();
  };
}
