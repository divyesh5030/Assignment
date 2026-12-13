import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, isValidTimezone, requireRole } from '../middleware/auth.js';
import { asyncHandler, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import { computeClosingMomentUtc } from '../services/closing.js';

const updateSettingsSchema = z.object({
  timezone: z.string().refine(isValidTimezone, 'Invalid IANA timezone').optional(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter ISO code')
    .transform((s) => s.toUpperCase())
    .optional(),
  default_closing_time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (24h)')
    .optional(),
});

export function createSettingsRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const settings = await req.tenantDb!.findOne<RowDataPacket>('org_settings', {});
      res.status(200).json({
        settings: settings ?? {
          org_id: req.tenantDb!.orgId,
          timezone: 'Europe/London',
          currency: 'GBP',
          default_closing_time: '17:00',
        },
      });
    })
  );

  router.patch(
    '/',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const parsed = updateSettingsSchema.parse(req.body);
      if (!parsed.timezone && !parsed.currency && !parsed.default_closing_time) {
        throw new ValidationError('Provide at least one setting field to update');
      }

      const tenantDb = req.tenantDb!;
      const updated = await tenantDb.transaction(async (tx) => {
        const current = await tx.findOne<RowDataPacket>('org_settings', {});
        const nextTimezone = parsed.timezone ?? String(current?.timezone ?? 'Europe/London');
        const nextCurrency = parsed.currency ?? String(current?.currency ?? 'GBP');
        const nextClosingTime =
          parsed.default_closing_time ?? String(current?.default_closing_time ?? '17:00');

        if (!current) {
          await tx.insert('org_settings', {
            timezone: nextTimezone,
            currency: nextCurrency,
            default_closing_time: nextClosingTime,
          });
        } else {
          await tx.execute(
            'UPDATE org_settings SET timezone = ?, currency = ?, default_closing_time = ? WHERE org_id = ?',
            [nextTimezone, nextCurrency, nextClosingTime, tx.orgId]
          );
        }

        if (parsed.timezone && parsed.timezone !== current?.timezone) {
          const rounds = await tx.findMany<RowDataPacket>('funding_rounds', {});
          for (const round of rounds) {
            const nextClosingUtc = computeClosingMomentUtc(
              String(round.closing_date),
              String(round.closing_time),
              nextTimezone
            );
            await tx.updateById('funding_rounds', String(round.id), {
              closing_at_utc: nextClosingUtc,
            });
          }
        }

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'org_settings',
          entityId: tx.orgId,
          action: 'org_settings.updated',
          before: current ?? null,
          after: {
            timezone: nextTimezone,
            currency: nextCurrency,
            default_closing_time: nextClosingTime,
          },
        });

        return {
          org_id: tx.orgId,
          timezone: nextTimezone,
          currency: nextCurrency,
          default_closing_time: nextClosingTime,
        };
      });

      res.status(200).json({ settings: updated });
    })
  );

  return router;
}
