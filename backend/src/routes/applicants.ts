import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import {
  decryptIban,
  encryptIban,
  isValidIbanFormat,
  normalizeIban,
} from '../services/crypto.js';
import { type JobEnqueuer, notifyAdminsIbanChanged } from '../services/notifications.js';
import { newId } from '../utils/id.js';

const applicantTypeSchema = z.enum([
  'Charity',
  'Social enterprise',
  'Community group',
  'School',
]);

const ibanInputSchema = z
  .string()
  .min(1)
  .transform((val) => normalizeIban(val))
  .refine(isValidIbanFormat, 'Invalid IBAN format');

const createApplicantSchema = z.object({
  name: z.string().min(1).max(255),
  type: applicantTypeSchema,
  charity_number: z.string().max(64).nullable().optional(),
  iban: ibanInputSchema.nullable().optional(),
});

const updateApplicantSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  type: applicantTypeSchema.optional(),
  charity_number: z.string().max(64).nullable().optional(),
  iban: ibanInputSchema.nullable().optional(),
});

function toPublicApplicant(row: RowDataPacket) {
  return {
    id: row.id,
    org_id: row.org_id,
    name: row.name,
    type: row.type,
    charity_number: row.charity_number ?? null,
    has_iban: Boolean(row.iban_encrypted),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createApplicantsRouter(
  dbExecutor: DbExecutor,
  enqueuer: JobEnqueuer
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('applicants', {}, {
        columns: ['id', 'org_id', 'name', 'type', 'charity_number', 'iban_encrypted', 'created_at', 'updated_at'],
        orderBy: 'name ASC',
      });
      res.status(200).json({ applicants: rows.map(toPublicApplicant) });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const row = await req.tenantDb!.findOne<RowDataPacket>('applicants', { id }, [
        'id',
        'org_id',
        'name',
        'type',
        'charity_number',
        'iban_encrypted',
        'created_at',
        'updated_at',
      ]);
      if (!row) {
        throw new NotFoundError('Applicant not found');
      }
      res.status(200).json({ applicant: toPublicApplicant(row) });
    })
  );

  // Only Admins can read decrypted IBAN, and every read is audited
  router.get(
    '/:id/iban',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const row = await tenantDb.findOne<RowDataPacket>('applicants', { id }, [
        'id',
        'org_id',
        'name',
        'iban_encrypted',
      ]);
      if (!row) {
        throw new NotFoundError('Applicant not found');
      }

      const plainIban = row.iban_encrypted ? decryptIban(String(row.iban_encrypted)) : null;

      await recordAudit(tenantDb, {
        actorUserId: req.authUser!.id,
        entityType: 'applicant',
        entityId: id,
        action: 'applicant.iban_viewed',
        before: null,
        after: { has_iban: plainIban !== null },
      });

      res.status(200).json({ id, iban: plainIban });
    })
  );

  router.post(
    '/',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const parsed = createApplicantSchema.parse(req.body);
      const tenantDb = req.tenantDb!;
      const id = newId();
      const encryptedIban = parsed.iban ? encryptIban(parsed.iban) : null;

      await tenantDb.transaction(async (tx) => {
        await tx.insert('applicants', {
          id,
          name: parsed.name.trim(),
          type: parsed.type,
          charity_number: parsed.charity_number?.trim() || null,
          iban_encrypted: encryptedIban,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'applicant',
          entityId: id,
          action: 'applicant.created',
          before: null,
          after: {
            name: parsed.name.trim(),
            type: parsed.type,
            charity_number: parsed.charity_number?.trim() || null,
            has_iban: Boolean(encryptedIban),
          },
        });

        if (encryptedIban) {
          await recordAudit(tx, {
            actorUserId: req.authUser!.id,
            entityType: 'applicant',
            entityId: id,
            action: 'applicant.iban_changed',
            before: { has_iban: false },
            after: { has_iban: true },
          });
        }
      });

      if (encryptedIban) {
        await notifyAdminsIbanChanged(tenantDb, enqueuer, {
          applicantId: id,
          applicantName: parsed.name.trim(),
          changedByEmail: req.authUser!.email,
          isNew: true,
        });
      }

      const created = await tenantDb.findOne<RowDataPacket>('applicants', { id });
      res.status(201).json({ applicant: created ? toPublicApplicant(created) : null });
    })
  );

  router.patch(
    '/:id',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = updateApplicantSchema.parse(req.body);
      if (
        parsed.name === undefined &&
        parsed.type === undefined &&
        parsed.charity_number === undefined &&
        parsed.iban === undefined
      ) {
        throw new ValidationError('Provide at least one field to update');
      }

      const tenantDb = req.tenantDb!;
      let ibanChanged = false;
      let hadIbanBefore = false;
      let hasIbanAfter = false;
      let applicantName = '';

      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findOne<RowDataPacket>('applicants', { id });
        if (!existing) {
          throw new NotFoundError('Applicant not found');
        }

        const updates: Record<string, unknown> = {};
        if (parsed.name !== undefined) updates.name = parsed.name.trim();
        if (parsed.type !== undefined) updates.type = parsed.type;
        if (parsed.charity_number !== undefined) {
          updates.charity_number = parsed.charity_number?.trim() || null;
        }

        applicantName = String(updates.name ?? existing.name);
        hadIbanBefore = Boolean(existing.iban_encrypted);
        hasIbanAfter = hadIbanBefore;

        if (parsed.iban !== undefined) {
          const prevPlain = existing.iban_encrypted
            ? decryptIban(String(existing.iban_encrypted))
            : null;
          const nextPlain = parsed.iban;
          if (prevPlain !== nextPlain) {
            ibanChanged = true;
            hasIbanAfter = nextPlain !== null;
            updates.iban_encrypted = nextPlain ? encryptIban(nextPlain) : null;
          }
        }

        if (Object.keys(updates).length > 0) {
          await tx.updateById('applicants', id, updates);
        }

        if (ibanChanged) {
          await recordAudit(tx, {
            actorUserId: req.authUser!.id,
            entityType: 'applicant',
            entityId: id,
            action: 'applicant.iban_changed',
            before: { has_iban: hadIbanBefore },
            after: { has_iban: hasIbanAfter },
          });
        } else {
          await recordAudit(tx, {
            actorUserId: req.authUser!.id,
            entityType: 'applicant',
            entityId: id,
            action: 'applicant.updated',
            before: {
              name: existing.name,
              type: existing.type,
              charity_number: existing.charity_number ?? null,
            },
            after: {
              name: updates.name ?? existing.name,
              type: updates.type ?? existing.type,
              charity_number:
                updates.charity_number !== undefined
                  ? updates.charity_number
                  : existing.charity_number ?? null,
            },
          });
        }
      });

      if (ibanChanged) {
        await notifyAdminsIbanChanged(tenantDb, enqueuer, {
          applicantId: id,
          applicantName,
          changedByEmail: req.authUser!.email,
          isNew: !hadIbanBefore,
        });
      }

      const updated = await tenantDb.findOne<RowDataPacket>('applicants', { id });
      res.status(200).json({ applicant: updated ? toPublicApplicant(updated) : null });
    })
  );

  return router;
}
