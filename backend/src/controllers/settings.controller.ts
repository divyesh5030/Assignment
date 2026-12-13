import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { computeClosingMomentUtc } from '../services/closing.js';
import type { UpdateSettingsInput } from '../validators/settings.validator.js';

/**
 * Controller for reading and updating organisation-level timezone, currency, and closing defaults.
 */
export function createSettingsController() {
  return {
    get: async (req: Request, res: Response): Promise<void> => {
      const settings = await req.tenantDb!.findOne<RowDataPacket>('org_settings', {});
      res.status(200).json({
        settings: settings ?? {
          org_id: req.tenantDb!.orgId,
          timezone: 'Europe/London',
          currency: 'GBP',
          default_closing_time: '17:00',
        },
      });
    },

    update: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<UpdateSettingsInput>(req);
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
    },
  };
}
