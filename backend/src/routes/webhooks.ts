import crypto from 'node:crypto';
import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, NotFoundError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import { newId } from '../utils/id.js';

const WEBHOOK_EVENTS = [
  'application.status_changed',
  'application.awarded',
  'application.disbursed',
] as const;

const createWebhookSchema = z.object({
  url: z.string().url().refine((u) => u.startsWith('http://') || u.startsWith('https://'), 'URL must use http or https'),
  secret: z.string().min(16).max(255).optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  enabled: z.boolean().default(true),
});

const updateWebhookSchema = z.object({
  url: z.string().url().optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional(),
  enabled: z.boolean().optional(),
});

function formatWebhook(row: RowDataPacket) {
  const events =
    typeof row.events_json === 'string'
      ? JSON.parse(row.events_json)
      : row.events_json;
  return {
    id: row.id,
    org_id: row.org_id,
    url: row.url,
    events,
    enabled: Boolean(row.enabled),
    secret_preview: `${String(row.secret).slice(0, 6)}...`,
    created_at: row.created_at,
  };
}

export function createWebhooksRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('webhooks', {}, {
        orderBy: 'created_at DESC',
      });
      res.status(200).json({ webhooks: rows.map(formatWebhook) });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = createWebhookSchema.parse(req.body);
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
    })
  );

  router.patch(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = updateWebhookSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findOne<RowDataPacket>('webhooks', { id });
        if (!existing) throw new NotFoundError('Webhook not found');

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
    })
  );

  router.delete(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const affected = await req.tenantDb!.deleteById('webhooks', id);
      if (affected === 0) throw new NotFoundError('Webhook not found');
      res.status(200).json({ ok: true });
    })
  );

  router.get(
    '/:id/deliveries',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const wh = await req.tenantDb!.findOne<RowDataPacket>('webhooks', { id });
      if (!wh) throw new NotFoundError('Webhook not found');

      const deliveries = await req.tenantDb!.findMany<RowDataPacket>(
        'webhook_deliveries',
        { webhook_id: id },
        { orderBy: 'created_at DESC', limit: 100 }
      );
      res.status(200).json({ deliveries });
    })
  );

  return router;
}
