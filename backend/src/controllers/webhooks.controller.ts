import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { NotFoundError } from '../middleware/errors.js';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { findTenantRowOrThrow, parseJsonColumn } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import type { CreateWebhookInput, UpdateWebhookInput } from '../validators/webhooks.validator.js';

function formatWebhook(row: RowDataPacket) {
  return {
    id: row.id,
    org_id: row.org_id,
    url: row.url,
    events: parseJsonColumn<string[]>(row.events_json, []),
    enabled: Boolean(row.enabled),
    secret_preview: `${String(row.secret).slice(0, 6)}...`,
    created_at: row.created_at,
  };
}

/**
 * Controller for managing outbound webhook subscriptions and delivery logs.
 */
export function createWebhooksController() {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('webhooks', {}, {
        orderBy: 'created_at DESC',
      });
      res.status(200).json({ webhooks: rows.map(formatWebhook) });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateWebhookInput>(req);
      const tenantDb = req.tenantDb!;
      const id = newId();
      const secret = parsed.secret ?? `whsec_${crypto.randomBytes(24).toString('hex')}`;

      await tenantDb.transaction(async (tx) => {
        await tx.insert('webhooks', {
          id,
          url: parsed.url,
          secret,
          events_json: JSON.stringify(parsed.events),
          enabled: parsed.enabled ? 1 : 0,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'webhook',
          entityId: id,
          action: 'webhook.created',
          before: null,
          after: { url: parsed.url, events: parsed.events, enabled: parsed.enabled },
        });
      });

      const created = await tenantDb.findOne<RowDataPacket>('webhooks', { id });
      res.status(201).json({
        webhook: created ? formatWebhook(created) : null,
        secret,
      });
    },

    update: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<UpdateWebhookInput>(req);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await findTenantRowOrThrow(tx, 'webhooks', { id }, 'Webhook');

        const updates: Record<string, unknown> = {};
        if (parsed.url !== undefined) updates.url = parsed.url;
        if (parsed.events !== undefined) updates.events_json = JSON.stringify(parsed.events);
        if (parsed.enabled !== undefined) updates.enabled = parsed.enabled ? 1 : 0;

        await tx.updateById('webhooks', id, updates);
        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'webhook',
          entityId: id,
          action: 'webhook.updated',
          before: { url: existing.url, enabled: Boolean(existing.enabled) },
          after: updates,
        });
      });

      const updated = await tenantDb.findOne<RowDataPacket>('webhooks', { id });
      res.status(200).json({ webhook: updated ? formatWebhook(updated) : null });
    },

    remove: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const affected = await req.tenantDb!.deleteById('webhooks', id);
      if (affected === 0) throw new NotFoundError('Webhook not found');
      res.status(200).json({ ok: true });
    },

    listDeliveries: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      await findTenantRowOrThrow(req.tenantDb!, 'webhooks', { id }, 'Webhook');

      const deliveries = await req.tenantDb!.findMany<RowDataPacket>(
        'webhook_deliveries',
        { webhook_id: id },
        { orderBy: 'created_at DESC', limit: 100 }
      );
      res.status(200).json({ deliveries });
    },
  };
}
