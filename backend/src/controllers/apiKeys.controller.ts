import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { hashApiKey } from '../services/crypto.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import type { CreateApiKeyInput } from '../validators/apiKeys.validator.js';

const KEY_COLUMNS = [
  'id',
  'org_id',
  'name',
  'key_prefix',
  'scope',
  'created_by',
  'revoked_at',
  'last_used_at',
  'created_at',
];

/**
 * Controller for issuing, listing, and revoking public API keys.
 */
export function createApiKeysController() {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const keys = await req.tenantDb!.findMany<RowDataPacket>('api_keys', {}, {
        columns: KEY_COLUMNS,
        orderBy: 'created_at DESC',
      });
      res.status(200).json({ api_keys: keys });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateApiKeyInput>(req);
      const tenantDb = req.tenantDb!;
      const id = newId();
      const rawKey = `hg_${crypto.randomBytes(24).toString('hex')}`;
      const prefix = rawKey.slice(0, 12);
      const keyHash = hashApiKey(rawKey);
      const name = parsed.name.trim();

      await tenantDb.transaction(async (tx) => {
        await tx.insert('api_keys', {
          id,
          name,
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
          after: { name, key_prefix: prefix, scope: parsed.scope },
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
    },

    revoke: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await findTenantRowOrThrow(tx, 'api_keys', { id }, 'API key');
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

      const updated = await tenantDb.findOne<RowDataPacket>('api_keys', { id }, KEY_COLUMNS);
      res.status(200).json({ api_key: updated });
    },
  };
}
