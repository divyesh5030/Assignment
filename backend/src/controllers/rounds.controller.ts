import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { ValidationError } from '../middleware/errors.js';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { computeClosingMomentUtc } from '../services/closing.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import { resolveMinorAmount } from '../utils/money.js';
import type { CreateRoundInput, UpdateRoundInput } from '../validators/rounds.validator.js';

function formatRound(row: RowDataPacket) {
  const closingUtc =
    row.closing_at_utc instanceof Date
      ? row.closing_at_utc
      : new Date(String(row.closing_at_utc));
  return {
    id: row.id,
    org_id: row.org_id,
    name: row.name,
    budget_minor: Number(row.budget_minor),
    currency: row.currency,
    closing_date: row.closing_date,
    closing_time: row.closing_time,
    closing_at_utc: closingUtc.toISOString(),
    is_closed: Date.now() >= closingUtc.getTime(),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Controller for funding round lifecycle and budget configuration.
 */
export function createRoundsController() {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('funding_rounds', {}, {
        orderBy: 'closing_at_utc DESC',
      });
      res.status(200).json({ rounds: rows.map(formatRound) });
    },

    getById: async (req: Request, res: Response): Promise<void> => {
      const row = await findTenantRowOrThrow(
        req.tenantDb!,
        'funding_rounds',
        { id: String(req.params.id) },
        'Funding round'
      );
      res.status(200).json({ round: formatRound(row) });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateRoundInput>(req);
      const budgetMinor = resolveMinorAmount({
        minor: parsed.budget_minor,
        major: parsed.budget,
      });
      if (budgetMinor === undefined) {
        throw new ValidationError('Invalid budget');
      }

      const tenantDb = req.tenantDb!;
      const settings = await tenantDb.findOne<RowDataPacket>('org_settings', {});
      const orgTimezone = String(settings?.timezone ?? 'Europe/London');
      const orgCurrency = String(settings?.currency ?? 'GBP');
      const defaultClosingTime = String(settings?.default_closing_time ?? '17:00');

      const closingTime = parsed.closing_time ?? defaultClosingTime;
      const closingAtUtc = computeClosingMomentUtc(
        parsed.closing_date,
        closingTime,
        orgTimezone
      );

      const id = newId();
      await tenantDb.transaction(async (tx) => {
        await tx.insert('funding_rounds', {
          id,
          name: parsed.name.trim(),
          budget_minor: budgetMinor,
          currency: parsed.currency ?? orgCurrency,
          closing_date: parsed.closing_date,
          closing_time: closingTime,
          closing_at_utc: closingAtUtc,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'funding_round',
          entityId: id,
          action: 'round.created',
          before: null,
          after: {
            name: parsed.name.trim(),
            budget_minor: budgetMinor,
            currency: parsed.currency ?? orgCurrency,
            closing_date: parsed.closing_date,
            closing_time: closingTime,
            closing_at_utc: closingAtUtc.toISOString(),
          },
        });
      });

      const created = await tenantDb.findOne<RowDataPacket>('funding_rounds', { id });
      res.status(201).json({ round: created ? formatRound(created) : null });
    },

    update: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<UpdateRoundInput>(req);
      const tenantDb = req.tenantDb!;

      const existing = await findTenantRowOrThrow(tenantDb, 'funding_rounds', { id }, 'Funding round');
      const settings = await tenantDb.findOne<RowDataPacket>('org_settings', {});
      const orgTimezone = String(settings?.timezone ?? 'Europe/London');

      const nextClosingDate = parsed.closing_date ?? String(existing.closing_date);
      const nextClosingTime = parsed.closing_time ?? String(existing.closing_time);
      const nextClosingAtUtc = computeClosingMomentUtc(
        nextClosingDate,
        nextClosingTime,
        orgTimezone
      );
      const nextBudgetMinor =
        resolveMinorAmount({ minor: parsed.budget_minor, major: parsed.budget }) ??
        Number(existing.budget_minor);
      const nextName = parsed.name?.trim() ?? String(existing.name);
      const nextCurrency = parsed.currency ?? String(existing.currency);

      await tenantDb.transaction(async (tx) => {
        await tx.updateById('funding_rounds', id, {
          name: nextName,
          budget_minor: nextBudgetMinor,
          currency: nextCurrency,
          closing_date: nextClosingDate,
          closing_time: nextClosingTime,
          closing_at_utc: nextClosingAtUtc,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'funding_round',
          entityId: id,
          action: 'round.updated',
          before: {
            name: existing.name,
            budget_minor: Number(existing.budget_minor),
            currency: existing.currency,
            closing_date: existing.closing_date,
            closing_time: existing.closing_time,
          },
          after: {
            name: nextName,
            budget_minor: nextBudgetMinor,
            currency: nextCurrency,
            closing_date: nextClosingDate,
            closing_time: nextClosingTime,
          },
        });
      });

      const updated = await tenantDb.findOne<RowDataPacket>('funding_rounds', { id });
      res.status(200).json({ round: updated ? formatRound(updated) : null });
    },
  };
}
