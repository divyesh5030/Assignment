import { Decimal } from 'decimal.js';
import { Router } from 'express';
import multer from 'multer';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { APPLICATION_FIELD_NAMES } from '../jobs/extractApplication.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, ConflictError, NotFoundError, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import { isApplicationLate } from '../services/closing.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import type { StorageService } from '../storage.js';
import { newId } from '../utils/id.js';
import { hasPdfMagicBytes, sanitizePdfFilename } from '../utils/pdfMagic.js';

const MAX_PDF_BYTES = 10 * 1024 * 1024;

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES },
});

const uploadBodySchema = z.object({
  round_id: z.string().min(1),
  applicant_id: z.string().min(1).optional(),
  external_reference: z.string().max(128).optional(),
});

const correctValuesSchema = z.object({
  version: z.number().int().positive(),
  values: z
    .array(
      z.object({
        field_name: z.enum(APPLICATION_FIELD_NAMES),
        corrected_value: z.string().max(1000).nullable(),
        corrected_currency: z
          .string()
          .regex(/^[A-Za-z]{3}$/)
          .transform((s) => s.toUpperCase())
          .nullable()
          .optional(),
      })
    )
    .min(1),
});

export function createApplicationsRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.post(
    '/',
    requireRole('Officer', 'Admin'),
    uploadMiddleware.single('file'),
    asyncHandler(async (req, res) => {
      if (!req.file) {
        throw new ValidationError('PDF file is required in "file" multipart field');
      }
      if (!hasPdfMagicBytes(req.file.buffer)) {
        throw new ValidationError('Invalid file: only PDF files starting with %PDF- are accepted');
      }

      const parsed = uploadBodySchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      const round = await tenantDb.findOne<RowDataPacket>('funding_rounds', {
        id: parsed.round_id,
      });
      if (!round) {
        throw new NotFoundError('Funding round not found');
      }

      if (parsed.applicant_id) {
        const applicant = await tenantDb.findOne<RowDataPacket>('applicants', {
          id: parsed.applicant_id,
        });
        if (!applicant) {
          throw new NotFoundError('Applicant not found');
        }
      }

      const appId = newId();
      const receivedAt = new Date();
      const closingAt =
        round.closing_at_utc instanceof Date
          ? round.closing_at_utc
          : new Date(String(round.closing_at_utc));
      const isLate = isApplicationLate(receivedAt, closingAt);

      const safeFilename = sanitizePdfFilename(req.file.originalname || 'application.pdf');
      const s3Key = `orgs/${tenantDb.orgId}/applications/${appId}/${safeFilename}`;

      await storage.putObjectBuffer(s3Key, req.file.buffer, 'application/pdf');

      await tenantDb.transaction(async (tx) => {
        await tx.insert('applications', {
          id: appId,
          round_id: parsed.round_id,
          applicant_id: parsed.applicant_id ?? null,
          state: 'Submitted',
          processing_status: 'queued',
          pdf_s3_key: s3Key,
          pdf_filename: safeFilename,
          pdf_size_bytes: req.file!.size,
          external_reference: parsed.external_reference?.trim() || null,
          received_at: receivedAt,
          is_late: isLate ? 1 : 0,
          version: 1,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: appId,
          action: 'application.submitted',
          before: null,
          after: {
            state: 'Submitted',
            round_id: parsed.round_id,
            applicant_id: parsed.applicant_id ?? null,
            is_late: isLate,
            received_at: receivedAt.toISOString(),
          },
        });
      });

      await enqueuer.enqueueExtractApplication({
        orgId: tenantDb.orgId,
        applicationId: appId,
      });
      await realtime.publish({
        type: 'application.created',
        orgId: tenantDb.orgId,
        applicationId: appId,
        payload: { state: 'Submitted', is_late: isLate },
      });

      const created = await tenantDb.findOne<RowDataPacket>('applications', { id: appId });
      res.status(201).json({ application: created });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const appRow = await req.tenantDb!.findOne<RowDataPacket>('applications', { id });
      if (!appRow) {
        throw new NotFoundError('Application not found');
      }
      const values = await req.tenantDb!.findMany<RowDataPacket>('application_values', {
        application_id: id,
      });
      res.status(200).json({ application: appRow, values });
    })
  );

  router.get(
    '/:id/values',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const appRow = await req.tenantDb!.findOne<RowDataPacket>('applications', { id });
      if (!appRow) {
        throw new NotFoundError('Application not found');
      }
      const values = await req.tenantDb!.findMany<RowDataPacket>('application_values', {
        application_id: id,
      });
      res.status(200).json({ values, version: Number(appRow.version) });
    })
  );

  router.patch(
    '/:id/values',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = correctValuesSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      const result = await tenantDb.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) {
          throw new NotFoundError('Application not found');
        }
        if (Number(appRow.version) !== parsed.version) {
          throw new ConflictError('Application was updated by someone else', {
            current: appRow,
          });
        }

        const existingRows = await tx.findMany<RowDataPacket>('application_values', {
          application_id: id,
        });
        const existingMap = new Map<string, RowDataPacket>(
          existingRows.map((r) => [String(r.field_name), r])
        );

        const appUpdates: Record<string, unknown> = {};
        const now = new Date();

        for (const item of parsed.values) {
          if (item.field_name === 'amount_requested' && item.corrected_value !== null) {
            if (!/^\d+(?:\.\d{1,2})?$/.test(item.corrected_value.trim())) {
              throw new ValidationError('amount_requested must be a valid decimal number');
            }
            appUpdates.amount_requested_minor = new Decimal(item.corrected_value.trim())
              .mul(100)
              .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
              .toNumber();
            if (item.corrected_currency) {
              appUpdates.amount_currency = item.corrected_currency;
            }
          }

          if (item.field_name === 'suggested_programme' && item.corrected_value !== null) {
            const allowed = ['Education', 'Health', 'Environment', 'Arts and culture', 'Community', 'Other'];
            if (!allowed.includes(item.corrected_value)) {
              throw new ValidationError(`Invalid programme: ${item.corrected_value}`);
            }
            appUpdates.programme = item.corrected_value;
          }

          const existing = existingMap.get(item.field_name);
          if (existing) {
            await tx.execute(
              `UPDATE application_values
               SET corrected_value = ?, corrected_currency = ?, corrected_by = ?, corrected_at = ?
               WHERE id = ? AND org_id = ?`,
              [
                item.corrected_value,
                item.corrected_currency ?? null,
                req.authUser!.id,
                now,
                existing.id,
                tx.orgId,
              ]
            );
          } else {
            await tx.insert('application_values', {
              id: newId(),
              application_id: id,
              field_name: item.field_name,
              extracted_value: null,
              extracted_currency: null,
              confidence: 0,
              corrected_value: item.corrected_value,
              corrected_currency: item.corrected_currency ?? null,
              corrected_by: req.authUser!.id,
              corrected_at: now,
            });
          }
        }

        const setClauses = ['version = version + 1'];
        const setParams: unknown[] = [];
        for (const [k, v] of Object.entries(appUpdates)) {
          setClauses.push(`\`${k}\` = ?`);
          setParams.push(v);
        }
        setParams.push(id, tx.orgId, parsed.version);

        const updateHeader = await tx.execute(
          `UPDATE applications SET ${setClauses.join(', ')} WHERE id = ? AND org_id = ? AND version = ?`,
          setParams
        );
        if (updateHeader.affectedRows === 0) {
          const fresh = await tx.findOne<RowDataPacket>('applications', { id });
          throw new ConflictError('Application was updated by someone else', { current: fresh });
        }

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.values_corrected',
          before: null,
          after: {
            fields: parsed.values.map((v) => ({
              field_name: v.field_name,
              corrected_value: v.corrected_value,
              corrected_currency: v.corrected_currency ?? null,
            })),
          },
        });

        const freshApp = await tx.findOne<RowDataPacket>('applications', { id });
        const freshValues = await tx.findMany<RowDataPacket>('application_values', {
          application_id: id,
        });
        return { application: freshApp, values: freshValues };
      });

      await realtime.publish({
        type: 'application.updated',
        orgId: tenantDb.orgId,
        applicationId: id,
        payload: { version: Number(result.application?.version) },
      });

      res.status(200).json(result);
    })
  );

  router.post(
    '/:id/re-extract',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const appRow = await tenantDb.findOne<RowDataPacket>('applications', { id });
      if (!appRow) {
        throw new NotFoundError('Application not found');
      }

      await tenantDb.updateById('applications', id, {
        processing_status: 'queued',
        processing_error: null,
      });

      await enqueuer.enqueueExtractApplication({
        orgId: tenantDb.orgId,
        applicationId: id,
      });

      res.status(202).json({ ok: true, processing_status: 'queued' });
    })
  );

  return router;
}
