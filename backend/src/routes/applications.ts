import { Router } from 'express';
import multer from 'multer';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import { isApplicationLate } from '../services/closing.js';
import type { JobEnqueuer } from '../services/notifications.js';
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

export function createApplicationsRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer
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
      res.status(200).json({ application: appRow });
    })
  );

  return router;
}
