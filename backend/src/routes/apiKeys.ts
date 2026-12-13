import crypto from 'node:crypto';
import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, NotFoundError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import { hashApiKey } from '../services/crypto.js';
import { newId } from '../utils/id.js';

const createKeySchema = z.object({
  name: z.string().min(1).max(255),
  scope: z.enum(['read', 'write']).default('read'),
});

export function createApiKeysRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const keys = await req.tenantDb!.findMany<RowDataPacket>('api_keys', {}, {
        columns: ['id', 'org_id', 'name', 'key_prefix', 'scope', 'created_by', 'revoked_at', 'last_used_at', 'created_at'],
        orderBy: 'created_at DESC',
      });
      res.status(200).json({ api_keys: keys });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = createKeySchema.parse(req.body);
      const tenantDb = req.tenantDb!;
      const id = newId();
      const rawKey = `hg_${crypto.randomBytes(24).toString('hex')}`;
      const prefix = rawKey.slice(0, 12);
      const keyHash = hashApiKey(rawKey);

      await tenantDb.transaction(async (tx) => {
        await tx.insert('api_keys', {
          id,
          name: parsed.name.trim(),
          key_prefix: prefix,
          key_hash: keyHash,
          scope: parsed.scope,
          created_by: req.authUser!.id,
          revoked_at: null,
          last_used_at: null,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'api_key',
          entityId: id,
          action: 'api_key.created',
          before: null,
          after: { name: parsed.name.trim(), key_prefix: prefix, scope: parsed.scope },
        });
      });

      const created = await tenantDb.findOne<RowDataPacket>(
        'api_keys',
        { id },
        ['id', 'org_id', 'name', 'key_prefix', 'scope', 'created_by', 'revoked_at', 'created_at']
      );

      res.status(201).json({
        api_key: created,
        secret_key: rawKey,
      });
    })
  );

  router.post(
    '/:id/revoke',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findOne<RowDataPacket>('api_keys', { id });
        if (!existing) {
          throw new NotFoundError('API key not found');
        }
        if (!existing.revoked_at) {
          const now = new Date();
          await tx.updateById('api_keys', id, { revoked_at: now });
          await recordAudit(tx, {
            actorUserId: req.authUser!.id,
            entityType: 'api_key',
            entityId: id,
            action: 'api_key.revoked',
            before: { revoked_at: null },
            after: { revoked_at: now.toISOString(), key_prefix: existing.key_prefix },
          });
        }
      });

      const updated = await tenantDb.findOne<RowDataPacket>(
        'api_keys',
        { id },
        ['id', 'org_id', 'name', 'key_prefix', 'scope', 'created_by', 'revoked_at', 'last_used_at', 'created_at']
      );
      res.status(200).json({ api_key: updated });
    })
  );

  return router;
}
