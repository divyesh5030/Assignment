import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';
import { NotFoundError, ValidationError } from '../middleware/errors.js';
import { getValidatedBody, getValidatedQuery } from '../middleware/validate.js';
import {
  assertOfficerCanProcessApplication,
  getAccessibleApplicationOrThrow,
} from '../services/applicationAccess.js';
import { intakeApplicationPdf } from '../services/applicationIntake.js';
import {
  buildApplicationCursorPage,
  buildApplicationListQuery,
  type ApplicationSortBy,
  type SortDirection,
} from '../services/applicationList.js';
import { recordAudit } from '../services/audit.js';
import {
  awardApplicationWithBudgetCheck,
  buildReviewPlaceRow,
  disburseApplication,
} from '../services/budget.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { PresenceStore } from '../services/presence.js';
import type { RealtimePublisher } from '../services/realtime.js';
import {
  claimReviewPlace,
  filterReviewsForViewer,
  notifyReviewGroup,
} from '../services/reviewAssign.js';
import { evaluateRulesEngine, rowToRuleRecord } from '../services/rulesEngine.js';
import { transitionApplicationState } from '../services/workflow.js';
import type { StorageService } from '../storage.js';
import { parseDateBoundary } from '../utils/dates.js';
import {
  assertApplicationVersion,
  executeVersionedApplicationUpdate,
  findTenantRowOrThrow,
} from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import { majorToMinor, resolveMinorAmount } from '../utils/money.js';
import type {
  AssignOfficerInput,
  AwardApplicationInput,
  CorrectValuesInput,
  DisburseApplicationInput,
  LinkApplicantInput,
  ListApplicationsQuery,
  ReasonInput,
  UploadApplicationInput,
  VersionOnlyInput,
} from '../validators/applications.validator.js';
import { PROGRAMMES } from '../validators/common.js';

async function declineApplicationInTx(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  applicationId: string;
  expectedVersion: number;
  reason: string;
  actorUserId: string;
  extraUpdates?: Record<string, unknown>;
  auditDetails?: Record<string, unknown>;
}) {
  const now = new Date();
  return transitionApplicationState({
    tx: params.tx,
    enqueuer: params.enqueuer,
    realtime: params.realtime,
    applicationId: params.applicationId,
    expectedVersion: params.expectedVersion,
    toState: 'Declined',
    actorUserId: params.actorUserId,
    extraUpdates: {
      decline_reason: params.reason.trim(),
      decided_by: params.actorUserId,
      decided_at: now,
      ...params.extraUpdates,
    },
    auditDetails: {
      decline_reason: params.reason.trim(),
      ...params.auditDetails,
    },
  });
}

/**
 * Controller for grant application listing, PDF intake, field corrections, presence, and workflow transitions.
 */
export function createApplicationsController(
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher,
  presence: PresenceStore
) {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedQuery<ListApplicationsQuery>(req);
      const tenantDb = req.tenantDb!;

      const built = buildApplicationListQuery({
        orgId: tenantDb.orgId,
        roundId: parsed.round_id,
        state: parsed.state,
        programme: parsed.programme,
        reviewerId: parsed.reviewer_id,
        isLate: parsed.is_late === undefined ? undefined : parsed.is_late === 'true',
        dateFrom: parseDateBoundary(parsed.date_from, false, 'date filter'),
        dateTo: parseDateBoundary(parsed.date_to, true, 'date filter'),
        search: parsed.search,
        excludeConflictedForUserId:
          req.authUser!.role === 'Reviewer' ? req.authUser!.id : undefined,
        sortBy: parsed.sort_by as ApplicationSortBy | undefined,
        sortDir: parsed.sort_dir as SortDirection | undefined,
        cursor: parsed.cursor,
        limit: parsed.limit,
      });

      const rows = await tenantDb.query<RowDataPacket[]>(built.sql, built.params);
      const page = buildApplicationCursorPage(rows, built);

      res.status(200).json({
        applications: page.items,
        next_cursor: page.nextCursor,
        has_more: page.hasMore,
      });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<UploadApplicationInput>(req);
      const created = await intakeApplicationPdf({
        tenantDb: req.tenantDb!,
        storage,
        enqueuer,
        realtime,
        file: req.file!,
        roundId: parsed.round_id,
        applicantId: parsed.applicant_id,
        externalReference: parsed.external_reference,
        actorUserId: req.authUser!.id,
      });

      res.status(201).json({ application: created });
    },

    getById: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      const appRow = await getAccessibleApplicationOrThrow(tenantDb, id, req.authUser!);

      const [values, reviews, round, applicant, history, documentUrl] = await Promise.all([
        tenantDb.findMany<RowDataPacket>('application_values', { application_id: id }),
        tenantDb.findMany<RowDataPacket>(
          'reviews',
          { application_id: id },
          { orderBy: 'place_number ASC' }
        ),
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
    },

    getDocumentUrl: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const appRow = await getAccessibleApplicationOrThrow(req.tenantDb!, id, req.authUser!);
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
    },

    listPresence: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      await getAccessibleApplicationOrThrow(req.tenantDb!, id, req.authUser!, ['id', 'applicant_id']);
      const viewers = await presence.list(req.tenantDb!.orgId, id);
      res.status(200).json({ viewers });
    },

    heartbeatPresence: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      await getAccessibleApplicationOrThrow(req.tenantDb!, id, req.authUser!, ['id', 'applicant_id']);
      const viewers = await presence.heartbeat(req.tenantDb!.orgId, id, {
        userId: req.authUser!.id,
        name: req.authUser!.name,
        role: req.authUser!.role,
        lastSeenAt: new Date().toISOString(),
      });
      res.status(200).json({ viewers });
    },

    leavePresence: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const viewers = await presence.leave(req.tenantDb!.orgId, id, req.authUser!.id);
      res.status(200).json({ viewers });
    },

    listValues: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const appRow = await getAccessibleApplicationOrThrow(req.tenantDb!, id, req.authUser!);
      const values = await req.tenantDb!.findMany<RowDataPacket>('application_values', {
        application_id: id,
      });
      res.status(200).json({ values, version: Number(appRow.version) });
    },

    correctValues: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<CorrectValuesInput>(req);
      const tenantDb = req.tenantDb!;

      const result = await tenantDb.transaction(async (tx) => {
        const appRow = await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');
        assertApplicationVersion(appRow, parsed.version);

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
            appUpdates.amount_requested_minor = majorToMinor(item.corrected_value.trim());
            if (item.corrected_currency) {
              appUpdates.amount_currency = item.corrected_currency;
            }
          }

          if (item.field_name === 'suggested_programme' && item.corrected_value !== null) {
            if (!(PROGRAMMES as readonly string[]).includes(item.corrected_value)) {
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

        const freshApp = await executeVersionedApplicationUpdate(
          tx,
          id,
          parsed.version,
          appUpdates
        );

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
    },

    linkApplicant: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<LinkApplicantInput>(req);
      const tenantDb = req.tenantDb!;

      const updated = await tenantDb.transaction(async (tx) => {
        const appRow = await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');
        assertApplicationVersion(appRow, parsed.version);

        if (parsed.applicant_id) {
          await findTenantRowOrThrow(tx, 'applicants', { id: parsed.applicant_id }, 'Applicant');
        }

        const freshApp = await executeVersionedApplicationUpdate(tx, id, parsed.version, {
          applicant_id: parsed.applicant_id,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.applicant_linked',
          before: { applicant_id: appRow.applicant_id ?? null },
          after: { applicant_id: parsed.applicant_id },
        });

        return freshApp;
      });

      await realtime.publish({
        type: 'application.updated',
        orgId: tenantDb.orgId,
        applicationId: id,
        payload: { version: Number(updated.version) },
      });

      res.status(200).json({ application: updated });
    },

    reExtract: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;
      await findTenantRowOrThrow(tenantDb, 'applications', { id }, 'Application');

      await tenantDb.updateById('applications', id, {
        processing_status: 'queued',
        processing_error: null,
      });

      await enqueuer.enqueueExtractApplication({
        orgId: tenantDb.orgId,
        applicationId: id,
      });

      res.status(202).json({ ok: true, processing_status: 'queued' });
    },

    pickup: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<VersionOnlyInput>(req);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');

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
    },

    assign: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<AssignOfficerInput>(req);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');
        assertApplicationVersion(appRow, parsed.version);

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

        const freshApp = await executeVersionedApplicationUpdate(tx, id, parsed.version, {
          assigned_officer_id: parsed.officer_id,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.officer_assigned',
          before: { assigned_officer_id: appRow.assigned_officer_id ?? null },
          after: { assigned_officer_id: parsed.officer_id },
        });

        return freshApp;
      });

      res.status(200).json({ application: updated });
    },

    acceptLate: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<ReasonInput>(req);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');
        assertApplicationVersion(appRow, parsed.version);
        if (!appRow.is_late) {
          throw new ValidationError('Application is not late');
        }

        const now = new Date();
        const trimmedReason = parsed.reason.trim();
        const freshApp = await executeVersionedApplicationUpdate(tx, id, parsed.version, {
          late_accepted_reason: trimmedReason,
          late_accepted_by: req.authUser!.id,
          late_accepted_at: now,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'application',
          entityId: id,
          action: 'application.late_accepted',
          before: { late_accepted_at: null },
          after: { reason: trimmedReason, late_accepted_at: now.toISOString() },
        });

        return freshApp;
      });

      await realtime.publish({
        type: 'application.updated',
        orgId: req.tenantDb!.orgId,
        applicationId: id,
        payload: { version: Number(updated.version) },
      });

      res.status(200).json({ application: updated });
    },

    declineIneligible: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<ReasonInput>(req);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');
        if (appRow.state !== 'Eligibility') {
          throw new ValidationError(
            'Application must be in "Eligibility" state to decline as ineligible'
          );
        }
        assertOfficerCanProcessApplication(appRow, req.authUser!, 'decline this application');

        return declineApplicationInTx({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          expectedVersion: parsed.version,
          reason: parsed.reason,
          actorUserId: req.authUser!.id,
        });
      });

      res.status(200).json({ application: updated });
    },

    sendToReview: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<VersionOnlyInput>(req);

      const result = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await findTenantRowOrThrow(tx, 'applications', { id }, 'Application');
        assertApplicationVersion(appRow, parsed.version);

        if (appRow.state !== 'Eligibility') {
          throw new ValidationError(
            `Application must be in "Eligibility" state before sending to review (current: "${appRow.state}")`
          );
        }
        assertOfficerCanProcessApplication(
          appRow,
          req.authUser!,
          'send this application to review'
        );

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
        const decision = evaluateRulesEngine(ruleRows.map(rowToRuleRecord), {
          amountMinor:
            appRow.amount_requested_minor !== null && appRow.amount_requested_minor !== undefined
              ? Number(appRow.amount_requested_minor)
              : null,
          programme: appRow.programme ? String(appRow.programme) : null,
          applicantType: applicant?.type ? String(applicant.type) : null,
          applicantId: appRow.applicant_id ? String(appRow.applicant_id) : null,
        });

        if (decision.outcome === 'decline') {
          const declinedApp = await declineApplicationInTx({
            tx,
            enqueuer,
            realtime,
            applicationId: id,
            expectedVersion: parsed.version,
            reason: decision.declineReason,
            actorUserId: req.authUser!.id,
            extraUpdates: { deciding_rule_id: decision.decidingRuleId },
            auditDetails: {
              deciding_rule_id: decision.decidingRuleId,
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
    },

    claimReview: async (req: Request, res: Response): Promise<void> => {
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
    },

    award: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<AwardApplicationInput>(req);
      const amountMinor = resolveMinorAmount({
        minor: parsed.amount_minor,
        major: parsed.amount,
      });
      if (amountMinor === undefined) {
        throw new ValidationError('Invalid award amount');
      }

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
    },

    decline: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<ReasonInput>(req);

      const updated = await req.tenantDb!.transaction(async (tx) => {
        const appRow = await tx.findOne<RowDataPacket>('applications', { id });
        if (!appRow) throw new NotFoundError('Application not found');

        return declineApplicationInTx({
          tx,
          enqueuer,
          realtime,
          applicationId: id,
          expectedVersion: parsed.version,
          reason: parsed.reason,
          actorUserId: req.authUser!.id,
        });
      });

      res.status(200).json({ application: updated });
    },

    disburse: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<DisburseApplicationInput>(req);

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
    },
  };
}
