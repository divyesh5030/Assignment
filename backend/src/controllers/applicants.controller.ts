import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { decryptIban, encryptIban } from '../services/crypto.js';
import { type JobEnqueuer, notifyAdminsIbanChanged } from '../services/notifications.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import type {
  CreateApplicantInput,
  UpdateApplicantInput,
} from '../validators/applicants.validator.js';

const PUBLIC_APPLICANT_COLUMNS = [
  'id',
  'org_id',
  'name',
  'type',
  'charity_number',
  'iban_encrypted',
  'created_at',
  'updated_at',
];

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

/**
 * Controller for applicant directory management, encrypted IBAN writes, and audited Admin IBAN reads.
 */
export function createApplicantsController(enqueuer: JobEnqueuer) {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('applicants', {}, {
        columns: PUBLIC_APPLICANT_COLUMNS,
        orderBy: 'name ASC',
      });
      res.status(200).json({ applicants: rows.map(toPublicApplicant) });
    },

    getById: async (req: Request, res: Response): Promise<void> => {
      const row = await findTenantRowOrThrow(
        req.tenantDb!,
        'applicants',
        { id: String(req.params.id) },
        'Applicant',
        PUBLIC_APPLICANT_COLUMNS
      );
      res.status(200).json({ applicant: toPublicApplicant(row) });
    },

    getIban: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const row = await findTenantRowOrThrow(
        tenantDb,
        'applicants',
        { id },
        'Applicant',
        ['id', 'org_id', 'name', 'iban_encrypted']
      );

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
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateApplicantInput>(req);
      const tenantDb = req.tenantDb!;
      const id = newId();
      const encryptedIban = parsed.iban ? encryptIban(parsed.iban) : null;
      const trimmedName = parsed.name.trim();
      const trimmedCharity = parsed.charity_number?.trim() || null;

      await tenantDb.transaction(async (tx) => {
        await tx.insert('applicants', {
          id,
          name: trimmedName,
          type: parsed.type,
          charity_number: trimmedCharity,
          iban_encrypted: encryptedIban,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'applicant',
          entityId: id,
          action: 'applicant.created',
          before: null,
          after: {
            name: trimmedName,
            type: parsed.type,
            charity_number: trimmedCharity,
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
          applicantName: trimmedName,
          changedByEmail: req.authUser!.email,
          isNew: true,
        });
      }

      const created = await tenantDb.findOne<RowDataPacket>('applicants', { id });
      res.status(201).json({ applicant: created ? toPublicApplicant(created) : null });
    },

    update: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<UpdateApplicantInput>(req);
      const tenantDb = req.tenantDb!;

      let ibanChanged = false;
      let hadIbanBefore = false;
      let hasIbanAfter = false;
      let applicantName = '';

      await tenantDb.transaction(async (tx) => {
        const existing = await findTenantRowOrThrow(tx, 'applicants', { id }, 'Applicant');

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
    },
  };
}
