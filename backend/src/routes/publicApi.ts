import { Router } from 'express';
import multer from 'multer';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createApiKeyMiddleware, requireApiScope } from '../middleware/apiKey.js';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errors.js';
import { createRateLimitMiddleware, type RateLimitStore } from '../middleware/rateLimit.js';
import { requireTenant } from '../middleware/tenant.js';
import {
  buildApplicationListQuery,
  encodeCursor,
  extractCursorValueFromRow,
} from '../services/applicationList.js';
import { recordAudit } from '../services/audit.js';
import { disburseApplication } from '../services/budget.js';
import { isApplicationLate } from '../services/closing.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { formatScoreHundredths } from '../services/scoring.js';
import type { StorageService } from '../storage.js';
import { newId } from '../utils/id.js';
import { hasPdfMagicBytes, sanitizePdfFilename } from '../utils/pdfMagic.js';

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const publicListQuerySchema = z.object({
  round_id: z.string().min(1).optional(),
  state: z
    .enum(['Submitted', 'Eligibility', 'In review', 'Scored', 'Awarded', 'Declined', 'Disbursed'])
    .optional(),
  changed_since: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const publicUploadSchema = z.object({
  round_id: z.string().min(1),
  applicant_id: z.string().min(1).optional(),
  external_reference: z.string().max(128).optional(),
});

const publicPaymentSchema = z.object({
  payment_reference: z.string().min(1).max(255),
});

function toPublicApplication(row: RowDataPacket) {
  return {
    id: row.id,
    round_id: row.round_id,
    applicant_id: row.applicant_id ?? null,
    state: row.state,
    processing_status: row.processing_status,
    final_score: formatScoreHundredths(row.final_score_hundredths as number | null),
    programme: row.programme ?? null,
    amount_requested_minor:
      row.amount_requested_minor !== null && row.amount_requested_minor !== undefined
        ? Number(row.amount_requested_minor)
        : null,
    amount_currency: row.amount_currency ?? null,
    awarded_amount_minor:
      row.awarded_amount_minor !== null && row.awarded_amount_minor !== undefined
        ? Number(row.awarded_amount_minor)
        : null,
    awarded_currency: row.awarded_currency ?? null,
    payment_reference: row.payment_reference ?? null,
    external_reference: row.external_reference ?? null,
    is_late: Boolean(row.is_late),
    received_at: row.received_at,
    updated_at: row.updated_at,
  };
}

export function createPublicApiRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher,
  rateLimitStore: RateLimitStore
): Router {
  const router = Router();
  const requireApiKey = createApiKeyMiddleware(dbExecutor);
  const rateLimiter = createRateLimitMiddleware(rateLimitStore);

  router.use(requireApiKey, requireTenant, rateLimiter);

  router.get(
    '/applications',
    asyncHandler(async (req, res) => {
      const parsed = publicListQuerySchema.parse(req.query);
      let changedSince: Date | undefined;
      if (parsed.changed_since) {
        changedSince = new Date(parsed.changed_since);
        if (Number.isNaN(changedSince.getTime())) {
          throw new ValidationError('Invalid changed_since timestamp');
        }
      }

      const built = buildApplicationListQuery({
        orgId: req.tenantDb!.orgId,
        roundId: parsed.round_id,
        state: parsed.state,
        changedSince,
        sortBy: 'updated_at',
        sortDir: 'desc',
        cursor: parsed.cursor,
        limit: parsed.limit,
      });

      const rows = await req.tenantDb!.query<RowDataPacket[]>(built.sql, built.params);
      const hasMore = rows.length > built.limit;
      const items = hasMore ? rows.slice(0, built.limit) : rows;
      const lastItem = items[items.length - 1];
      const nextCursor =
        hasMore && lastItem
          ? encodeCursor({
              sortBy: built.sortBy,
              sortDir: built.sortDir,
              v: extractCursorValueFromRow(lastItem, built.sortBy),
              id: String(lastItem.id),
            })
          : null;

      res.status(200).json({
        applications: items.map(toPublicApplication),
        next_cursor: nextCursor,
        has_more: hasMore,
      });
    })
  );

  router.get(
    '/applications/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const row = await req.tenantDb!.findOne<RowDataPacket>('applications', { id });
      if (!row) {
        throw new NotFoundError('Application not found');
      }
      res.status(200).json({ application: toPublicApplication(row) });
    })
  );

  router.post(
    '/applications',
    requireApiScope('write'),
    uploadMiddleware.single('file'),
    asyncHandler(async (req, res) => {
      if (!req.file) {
        throw new ValidationError('PDF file is required in "file" multipart field');
      }
      if (!hasPdfMagicBytes(req.file.buffer)) {
        throw new ValidationError('Invalid file: only PDF files starting with %PDF- are accepted');
      }

      const parsed = publicUploadSchema.parse(req.body);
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
          actorUserId: null,
          apiKeyId: req.apiKeyContext!.keyId,
          entityType: 'application',
          entityId: appId,
          action: 'application.submitted',
          before: null,
          after: {
            state: 'Submitted',
            round_id: parsed.round_id,
            external_reference: parsed.external_reference?.trim() || null,
            is_late: isLate,
            via_public_api: true,
          },
        });
      });

      await enqueuer.enqueueExtractApplication({ orgId: tenantDb.orgId, applicationId: appId });
      await realtime.publish({
        type: 'application.created',
        orgId: tenantDb.orgId,
        applicationId: appId,
        payload: { state: 'Submitted', is_late: isLate },
      });

      const created = await tenantDb.findOne<RowDataPacket>('applications', { id: appId });
      res.status(201).json({ application: created ? toPublicApplication(created) : null });
    })
  );

  router.post(
    '/applications/:id/payment',
    requireApiScope('write'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = publicPaymentSchema.parse(req.body);

      const updated = await req.tenantDb!.transaction((tx) =>
        disburseApplication({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          paymentReference: parsed.payment_reference,
          actorUserId: null,
          apiKeyId: req.apiKeyContext!.keyId,
        })
      );

      res.status(200).json({ application: toPublicApplication(updated) });
    })
  );

  return router;
}
