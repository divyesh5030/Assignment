import { Decimal } from 'decimal.js';
import { Router } from 'express';
import multer from 'multer';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { APPLICATION_FIELD_NAMES } from '../jobs/extractApplication.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import {
  asyncHandler,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import {
  buildApplicationListQuery,
  encodeCursor,
  extractCursorValueFromRow,
  type ApplicationSortBy,
  type SortDirection,
} from '../services/applicationList.js';
import { recordAudit } from '../services/audit.js';
import {
  awardApplicationWithBudgetCheck,
  buildReviewPlaceRow,
  disburseApplication,
} from '../services/budget.js';
import { isApplicationLate } from '../services/closing.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { PresenceStore } from '../services/presence.js';
import type { RealtimePublisher } from '../services/realtime.js';
import {
  claimReviewPlace,
  filterReviewsForViewer,
  hasApplicantConflict,
  notifyReviewGroup,
} from '../services/reviewAssign.js';
import { evaluateRulesEngine } from '../services/rulesEngine.js';
import { transitionApplicationState } from '../services/workflow.js';
import type { StorageService } from '../storage.js';
import { newId } from '../utils/id.js';
import { hasPdfMagicBytes, sanitizePdfFilename } from '../utils/pdfMagic.js';
import { rowToRuleRecord } from './rules.js';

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

const versionOnlySchema = z.object({
  version: z.number().int().positive(),
});

const assignOfficerSchema = z.object({
  officer_id: z.string().min(1),
  version: z.number().int().positive(),
});

const linkApplicantSchema = z.object({
  applicant_id: z.string().min(1).nullable(),
  version: z.number().int().positive(),
});

const reasonSchema = z.object({
  reason: z.string().min(1).max(2000),
  version: z.number().int().positive(),
});

const awardSchema = z
  .object({
    amount_minor: z.number().int().positive().optional(),
    amount: z.union([z.number().positive(), z.string().regex(/^\d+(\.\d{1,2})?$/)]).optional(),
    version: z.number().int().positive(),
  })
  .refine((d) => d.amount_minor !== undefined || d.amount !== undefined, {
    message: 'amount_minor or amount is required',
  });

const disburseSchema = z.object({
  payment_reference: z.string().min(1).max(255),
  version: z.number().int().positive(),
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

const listQuerySchema = z.object({
  round_id: z.string().min(1).optional(),
  state: z
    .enum(['Submitted', 'Eligibility', 'In review', 'Scored', 'Awarded', 'Declined', 'Disbursed'])
    .optional(),
  programme: z
    .enum(['Education', 'Health', 'Environment', 'Arts and culture', 'Community', 'Other'])
    .optional(),
  reviewer_id: z.string().min(1).optional(),
  is_late: z.enum(['true', 'false']).optional(),
  date_from: z.string().optional(),
  date_to: z.string().optional(),
  search: z.string().max(128).optional(),
  sort_by: z.enum(['received_at', 'final_score', 'amount_requested', 'updated_at']).optional(),
  sort_dir: z.enum(['asc', 'desc']).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export function createApplicationsRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher,
  presence: PresenceStore
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = listQuerySchema.parse(req.query);
      const tenantDb = req.tenantDb!;

      const parseDateFilter = (raw?: string, endOfDay = false): Date | undefined => {
        if (!raw) return undefined;
        const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw)
          ? `${raw}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`
          : raw;
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) {
          throw new ValidationError(`Invalid date filter: ${raw}`);
        }
        return d;
      };

      const built = buildApplicationListQuery({
        orgId: tenantDb.orgId,
        roundId: parsed.round_id,
        state: parsed.state,
        programme: parsed.programme,
        reviewerId: parsed.reviewer_id,
        isLate: parsed.is_late === undefined ? undefined : parsed.is_late === 'true',
        dateFrom: parseDateFilter(parsed.date_from, false),
        dateTo: parseDateFilter(parsed.date_to, true),
        search: parsed.search,
        excludeConflictedForUserId:
          req.authUser!.role === 'Reviewer' ? req.authUser!.id : undefined,
        sortBy: parsed.sort_by as ApplicationSortBy | undefined,
        sortDir: parsed.sort_dir as SortDirection | undefined,
        cursor: parsed.cursor,
        limit: parsed.limit,
      });

      const rows = await tenantDb.query<RowDataPacket[]>(built.sql, built.params);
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
        applications: items,
        next_cursor: nextCursor,
        has_more: hasMore,
      });
    })
  );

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
      const tenantDb = req.tenantDb!;
      const appRow = await tenantDb.findOne<RowDataPacket>('applications', { id });
      if (!appRow) {
        throw new NotFoundError('Application not found');
      }

      if (
        req.authUser!.role === 'Reviewer' &&
        (await hasApplicantConflict(tenantDb, req.authUser!.id, appRow.applicant_id as string | null))
      ) {
        throw new ForbiddenError('Access denied due to declared conflict of interest');
      }

      const [values, reviews, round, applicant, history, documentUrl] = await Promise.all([
        tenantDb.findMany<RowDataPacket>('application_values', { application_id: id }),
        tenantDb.findMany<RowDataPacket>('reviews', { application_id: id }, { orderBy: 'place_number ASC' }),
        tenantDb.findOne<RowDataPacket>('funding_rounds', { id: String(appRow.round_id) }),
        appRow.applicant_id
          ? tenantDb.findOne<RowDataPacket>(
              'applicants',
              { id: String(appRow.applicant_id) },
              ['id', 'org_id', 'name', 'type', 'charity_number', 'created_at']
            )
          : Promise.resolve(null),
        tenantDb.query<RowDataPacket[]>(
          `SELECT al.*, u.name AS actor_name, u.email AS actor_email
           FROM audit_logs al
           LEFT JOIN users u ON u.id = al.actor_user_id AND u.org_id = al.org_id
           WHERE al.org_id = ? AND al.entity_type = 'application' AND al.entity_id = ?
           ORDER BY al.created_at DESC`,
          [tenantDb.orgId, id]
        ),
        appRow.pdf_s3_key
          ? storage.getPresignedDownloadUrl(
              String(appRow.pdf_s3_key),
              900,
              String(appRow.pdf_filename || 'application.pdf')
            )
          : Promise.resolve(null),
      ]);

      res.status(200).json({
        application: appRow,
        values,
        reviews: filterReviewsForViewer(reviews, req.authUser!),
        round,
        applicant,
        history,
        document_url: documentUrl,
      });
    })
  );

  router.get(
    '/:id/document-url',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const appRow = await tenantDb.findOne<RowDataPacket>('applications', { id });
      if (!appRow) {
        throw new NotFoundError('Application not found');
      }
      if (
        req.authUser!.role === 'Reviewer' &&
        (await hasApplicantConflict(tenantDb, req.authUser!.id, appRow.applicant_id as string | null))
      ) {
        throw new ForbiddenError('Access denied due to declared conflict of interest');
      }
      const expiresInSeconds = 900;
      const url = await storage.getPresignedDownloadUrl(
        String(appRow.pdf_s3_key),
        expiresInSeconds,
        String(appRow.pdf_filename)
      );
      res.status(200).json({
        url,
        filename: appRow.pdf_filename,
        expires_in_seconds: expiresInSeconds,
      });
    })
  );

  router.get(
    '/:id/presence',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const appRow = await tenantDb.findOne<RowDataPacket>('applications', { id }, ['id', 'applicant_id']);
      if (!appRow) throw new NotFoundError('Application not found');
      if (
        req.authUser!.role === 'Reviewer' &&
        (await hasApplicantConflict(tenantDb, req.authUser!.id, appRow.applicant_id as string | null))
      ) {
        throw new ForbiddenError('Access denied due to declared conflict of interest');
      }
      const viewers = await presence.list(tenantDb.orgId, id);
      res.status(200).json({ viewers });
    })
  );

  router.post(
    '/:id/presence',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const appRow = await tenantDb.findOne<RowDataPacket>('applications', { id }, ['id', 'applicant_id']);
      if (!appRow) throw new NotFoundError('Application not found');
      if (
        req.authUser!.role === 'Reviewer' &&
        (await hasApplicantConflict(tenantDb, req.authUser!.id, appRow.applicant_id as string | null))
      ) {
        throw new ForbiddenError('Access denied due to declared conflict of interest');
      }
      const viewers = await presence.heartbeat(tenantDb.orgId, id, {
        userId: req.authUser!.id,
        name: req.authUser!.name,
        role: req.authUser!.role,
        lastSeenAt: new Date().toISOString(),
      });
      res.status(200).json({ viewers });
    })
  );

  router.delete(
    '/:id/presence',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const viewers = await presence.leave(req.tenantDb!.orgId, id, req.authUser!.id);
      res.status(200).json({ viewers });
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
      if (
        req.authUser!.role === 'Reviewer' &&
        (await hasApplicantConflict(req.tenantDb!, req.authUser!.id, appRow.applicant_id as string | null))
      ) {
        throw new ForbiddenError('Access denied due to declared conflict of interest');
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
    '/:id/link-applicant',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = linkApplicantSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      const updated = await tenantDb.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');
        if (Number(appRow.version) !== parsed.version) {
          throw new ConflictError('Application was updated by someone else', { current: appRow });
        }

        if (parsed.applicant_id) {
          const applicant = await tx.findOne<RowDataPacket>('applicants', {
            id: parsed.applicant_id,
          });
          if (!applicant) throw new NotFoundError('Applicant not found');
        }

        const header = await tx.execute(
          'UPDATE applications SET applicant_id = ?, version = version + 1 WHERE id = ? AND org_id = ? AND version = ?',
          [parsed.applicant_id, id, tx.orgId, parsed.version]
        );
        if (header.affectedRows === 0) {
          const fresh = await tx.findOne<RowDataPacket>('applications', { id });
          throw new ConflictError('Application was updated by someone else', { current: fresh });
        }

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.applicant_linked',
          before: { applicant_id: appRow.applicant_id ?? null },
          after: { applicant_id: parsed.applicant_id },
        });

        return (await tx.findOne<RowDataPacket>('applications', { id }))!;
      });

      await realtime.publish({
        type: 'application.updated',
        orgId: tenantDb.orgId,
        applicationId: id,
        payload: { version: Number(updated.version) },
      });

      res.status(200).json({ application: updated });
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

  router.post(
    '/:id/pickup',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = versionOnlySchema.parse(req.body);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');

        return transitionApplicationState({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          expectedVersion: parsed.version,
          toState: 'Eligibility',
          actorUserId: req.authUser!.id,
          extraUpdates: { assigned_officer_id: req.authUser!.id },
          auditDetails: { assigned_officer_id: req.authUser!.id },
        });
      });

      res.status(200).json({ application: updated });
    })
  );

  router.post(
    '/:id/assign',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = assignOfficerSchema.parse(req.body);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');
        if (Number(appRow.version) !== parsed.version) {
          throw new ConflictError('Application was updated by someone else', { current: appRow });
        }

        const officer = await tx.findOne<RowDataPacket>('users', { id: parsed.officer_id });
        if (!officer || !officer.active || !['Officer', 'Admin'].includes(String(officer.role))) {
          throw new ValidationError('Target assignee must be an active Officer or Admin');
        }

        if (appRow.state === 'Submitted') {
          return transitionApplicationState({
            tx,
            enqueuer,
            realtime,
            applicationId: id,
            expectedVersion: parsed.version,
            toState: 'Eligibility',
            actorUserId: req.authUser!.id,
            extraUpdates: { assigned_officer_id: parsed.officer_id },
            auditDetails: { assigned_officer_id: parsed.officer_id },
          });
        }

        const resHeader = await tx.execute(
          'UPDATE applications SET assigned_officer_id = ?, version = version + 1 WHERE id = ? AND org_id = ? AND version = ?',
          [parsed.officer_id, id, tx.orgId, parsed.version]
        );
        if (resHeader.affectedRows === 0) {
          const fresh = await tx.findOne<RowDataPacket>('applications', { id });
          throw new ConflictError('Application was updated by someone else', { current: fresh });
        }

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.officer_assigned',
          before: { assigned_officer_id: appRow.assigned_officer_id ?? null },
          after: { assigned_officer_id: parsed.officer_id },
        });

        return (await tx.findOne<RowDataPacket>('applications', { id }))!;
      });

      res.status(200).json({ application: updated });
    })
  );

  router.post(
    '/:id/accept-late',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = reasonSchema.parse(req.body);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');
        if (Number(appRow.version) !== parsed.version) {
          throw new ConflictError('Application was updated by someone else', { current: appRow });
        }
        if (!appRow.is_late) {
          throw new ValidationError('Application is not late');
        }

        const now = new Date();
        const header = await tx.execute(
          `UPDATE applications
           SET late_accepted_reason = ?, late_accepted_by = ?, late_accepted_at = ?, version = version + 1
           WHERE id = ? AND org_id = ? AND version = ?`,
          [parsed.reason.trim(), req.authUser!.id, now, id, tx.orgId, parsed.version]
        );
        if (header.affectedRows === 0) {
          const fresh = await tx.findOne<RowDataPacket>('applications', { id });
          throw new ConflictError('Application was updated by someone else', { current: fresh });
        }

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.late_accepted',
          before: { late_accepted_at: null },
          after: { reason: parsed.reason.trim(), late_accepted_at: now.toISOString() },
        });

        return (await tx.findOne<RowDataPacket>('applications', { id }))!;
      });

      await realtime.publish({
        type: 'application.updated',
        orgId: req.tenantDb!.orgId,
        applicationId: id,
        payload: { version: Number(updated.version) },
      });

      res.status(200).json({ application: updated });
    })
  );

  router.post(
    '/:id/decline-ineligible',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = reasonSchema.parse(req.body);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');
        if (appRow.state !== 'Eligibility') {
          throw new ValidationError(`Application must be in "Eligibility" state to decline as ineligible`);
        }
        if (
          req.authUser!.role === 'Officer' &&
          appRow.assigned_officer_id &&
          appRow.assigned_officer_id !== req.authUser!.id
        ) {
          throw new ForbiddenError('Only the assigned Officer or an Admin can decline this application');
        }

        const now = new Date();
        return transitionApplicationState({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          expectedVersion: parsed.version,
          toState: 'Declined',
          actorUserId: req.authUser!.id,
          extraUpdates: {
            decline_reason: parsed.reason.trim(),
            decided_by: req.authUser!.id,
            decided_at: now,
          },
          auditDetails: { decline_reason: parsed.reason.trim() },
        });
      });

      res.status(200).json({ application: updated });
    })
  );

  router.post(
    '/:id/send-to-review',
    requireRole('Officer', 'Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = versionOnlySchema.parse(req.body);

      const result = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');
        if (Number(appRow.version) !== parsed.version) {
          throw new ConflictError('Application was updated by someone else', { current: appRow });
        }
        if (appRow.state !== 'Eligibility') {
          throw new ValidationError(
            `Application must be in "Eligibility" state before sending to review (current: "${appRow.state}")`
          );
        }
        if (
          req.authUser!.role === 'Officer' &&
          appRow.assigned_officer_id &&
          appRow.assigned_officer_id !== req.authUser!.id
        ) {
          throw new ForbiddenError('Only the assigned Officer or an Admin can send this application to review');
        }

        if (appRow.is_late && !appRow.late_accepted_at) {
          throw new ValidationError(
            'Late application cannot be sent to review unless an Admin accepts it with a reason'
          );
        }

        const applicant = appRow.applicant_id
          ? await tx.findOne<RowDataPacket>('applicants', { id: String(appRow.applicant_id) })
          : null;

        const ruleRows = await tx.findMany<RowDataPacket>('review_rules', {}, {
          orderBy: 'sort_order ASC',
        });
        const rules = ruleRows.map(rowToRuleRecord);

        const decision = evaluateRulesEngine(rules, {
          amountMinor:
            appRow.amount_requested_minor !== null && appRow.amount_requested_minor !== undefined
              ? Number(appRow.amount_requested_minor)
              : null,
          programme: appRow.programme ? String(appRow.programme) : null,
          applicantType: applicant?.type ? String(applicant.type) : null,
          applicantId: appRow.applicant_id ? String(appRow.applicant_id) : null,
        });

        if (decision.outcome === 'decline') {
          const now = new Date();
          const declinedApp = await transitionApplicationState({
            tx,
            enqueuer,
            realtime,
            applicationId: id,
            expectedVersion: parsed.version,
            toState: 'Declined',
            actorUserId: req.authUser!.id,
            extraUpdates: {
              deciding_rule_id: decision.decidingRuleId,
              decline_reason: decision.declineReason,
              decided_by: req.authUser!.id,
              decided_at: now,
            },
            auditDetails: {
              deciding_rule_id: decision.decidingRuleId,
              decline_reason: decision.declineReason,
              auto_declined_by_rule: true,
            },
          });
          return { application: declinedApp, ruleDecision: decision, reviews: [] };
        }

        const updatedApp = await transitionApplicationState({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          expectedVersion: parsed.version,
          toState: 'In review',
          actorUserId: req.authUser!.id,
          extraUpdates: {
            sent_to_review_by: req.authUser!.id,
            deciding_rule_id: decision.decidingRuleId,
            required_reviews: decision.reviewCount,
            review_priority: decision.priority,
          },
          auditDetails: {
            deciding_rule_id: decision.decidingRuleId,
            required_reviews: decision.reviewCount,
            reviewer_group: decision.reviewerGroupType,
            priority: decision.priority,
          },
        });

        for (let place = 1; place <= decision.reviewCount; place++) {
          await tx.insert(
            'reviews',
            buildReviewPlaceRow({
              applicationId: id,
              placeNumber: place,
              eligibleGroupType: decision.reviewerGroupType,
              eligibleUserIds: decision.namedUserIds,
              priority: decision.priority,
            })
          );
        }

        await notifyReviewGroup(tx, enqueuer, {
          applicationId: id,
          applicantId: (appRow.applicant_id as string | null) ?? null,
          sentByUserId: req.authUser!.id,
          groupType: decision.reviewerGroupType,
          namedUserIds: decision.namedUserIds,
          priority: decision.priority,
          reviewCount: decision.reviewCount,
        });

        const createdReviews = await tx.findMany<RowDataPacket>(
          'reviews',
          { application_id: id },
          { orderBy: 'place_number ASC' }
        );

        return { application: updatedApp, ruleDecision: decision, reviews: createdReviews };
      });

      res.status(200).json(result);
    })
  );

  router.post(
    '/:id/reviews/claim',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const claimed = await req.tenantDb!.transaction((tx) =>
        claimReviewPlace({
          tx,
          realtime,
          applicationId: id,
          user: req.authUser!,
        })
      );
      res.status(200).json({ review: claimed });
    })
  );

  router.post(
    '/:id/award',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = awardSchema.parse(req.body);
      const amountMinor =
        parsed.amount_minor !== undefined
          ? parsed.amount_minor
          : new Decimal(String(parsed.amount))
              .mul(100)
              .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
              .toNumber();

      const updated = await req.tenantDb!.transaction((tx) =>
        awardApplicationWithBudgetCheck({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          amountMinor,
          expectedVersion: parsed.version,
          actorUserId: req.authUser!.id,
        })
      );

      res.status(200).json({ application: updated });
    })
  );

  router.post(
    '/:id/decline',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = reasonSchema.parse(req.body);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');

        const now = new Date();
        return transitionApplicationState({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          expectedVersion: parsed.version,
          toState: 'Declined',
          actorUserId: req.authUser!.id,
          extraUpdates: {
            decline_reason: parsed.reason.trim(),
            decided_by: req.authUser!.id,
            decided_at: now,
          },
          auditDetails: { decline_reason: parsed.reason.trim() },
        });
      });

      res.status(200).json({ application: updated });
    })
  );

  router.post(
    '/:id/disburse',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = disburseSchema.parse(req.body);

      const updated = await req.tenantDb!.transaction((tx) =>
        disburseApplication({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          paymentReference: parsed.payment_reference,
          expectedVersion: parsed.version,
          actorUserId: req.authUser!.id,
        })
      );

      res.status(200).json({ application: updated });
    })
  );

  return router;
}
