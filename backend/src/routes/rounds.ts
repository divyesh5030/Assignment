import { Decimal } from 'decimal.js';
import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import { computeClosingMomentUtc } from '../services/closing.js';
import { newId } from '../utils/id.js';

const createRoundSchema = z
  .object({
    name: z.string().min(1).max(255),
    budget_minor: z.number().int().nonnegative().optional(),
    budget: z.union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d{1,2})?$/)]).optional(),
    currency: z
      .string()
      .regex(/^[A-Za-z]{3}$/)
      .transform((s) => s.toUpperCase())
      .optional(),
    closing_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'closing_date must be YYYY-MM-DD'),
    closing_time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'closing_time must be HH:MM')
      .optional(),
  })
  .refine((d) => d.budget_minor !== undefined || d.budget !== undefined, {
    message: 'Either budget_minor or budget is required',
  });

const updateRoundSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  budget_minor: z.number().int().nonnegative().optional(),
  budget: z.union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d{1,2})?$/)]).optional(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .transform((s) => s.toUpperCase())
    .optional(),
  closing_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  closing_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
});

function resolveBudgetMinor(input: { budget_minor?: number; budget?: number | string }): number | undefined {
  if (input.budget_minor !== undefined) return input.budget_minor;
  if (input.budget !== undefined) {
    return new Decimal(String(input.budget)).mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  }
  return undefined;
}

function formatRound(row: RowDataPacket) {
  const closingUtc = row.closing_at_utc instanceof Date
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

export function createRoundsRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('funding_rounds', {}, {
        orderBy: 'closing_at_utc DESC',
      });
      res.status(200).json({ rounds: rows.map(formatRound) });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const row = await req.tenantDb!.findOne<RowDataPacket>('funding_rounds', { id });
      if (!row) {
        throw new NotFoundError('Funding round not found');
      }
      res.status(200).json({ round: formatRound(row) });
    })
  );

  router.post(
    '/',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const parsed = createRoundSchema.parse(req.body);
      const budgetMinor = resolveBudgetMinor(parsed);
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
    })
  );

  router.patch(
    '/:id',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = updateRoundSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      const existing = await tenantDb.findOne<RowDataPacket>('funding_rounds', { id });
      if (!existing) {
        throw new NotFoundError('Funding round not found');
      }

      const settings = await tenantDb.findOne<RowDataPacket>('org_settings', {});
      const orgTimezone = String(settings?.timezone ?? 'Europe/London');

      const nextClosingDate = parsed.closing_date ?? String(existing.closing_date);
      const nextClosingTime = parsed.closing_time ?? String(existing.closing_time);
      const nextClosingAtUtc = computeClosingMomentUtc(
        nextClosingDate,
        nextClosingTime,
        orgTimezone
      );
      const nextBudgetMinor = resolveBudgetMinor(parsed) ?? Number(existing.budget_minor);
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
    })
  );

  return router;
}
