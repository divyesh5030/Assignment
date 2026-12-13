import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getValidatedBody, getValidatedQuery } from '../middleware/validate.js';
import { intakeApplicationPdf } from '../services/applicationIntake.js';
import {
  buildApplicationCursorPage,
  buildApplicationListQuery,
} from '../services/applicationList.js';
import { disburseApplication } from '../services/budget.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { formatScoreHundredths } from '../services/scoring.js';
import type { StorageService } from '../storage.js';
import { parseOptionalTimestamp } from '../utils/dates.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import type {
  PublicListQuery,
  PublicPaymentInput,
  PublicUploadInput,
} from '../validators/publicApi.validator.js';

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

/**
 * Controller for partner API-key authenticated /api/v1/applications endpoints.
 */
export function createPublicApiController(
  storage: StorageService,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher
) {
  return {
    listApplications: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedQuery<PublicListQuery>(req);
      const changedSince = parseOptionalTimestamp(parsed.changed_since, 'changed_since timestamp');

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
      const page = buildApplicationCursorPage(rows, built);

      res.status(200).json({
        applications: page.items.map(toPublicApplication),
        next_cursor: page.nextCursor,
        has_more: page.hasMore,
      });
    },

    getApplicationById: async (req: Request, res: Response): Promise<void> => {
      const row = await findTenantRowOrThrow(
        req.tenantDb!,
        'applications',
        { id: String(req.params.id) },
        'Application'
      );
      res.status(200).json({ application: toPublicApplication(row) });
    },

    createApplication: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<PublicUploadInput>(req);
      const created = await intakeApplicationPdf({
        tenantDb: req.tenantDb!,
        storage,
        enqueuer,
        realtime,
        file: req.file!,
        roundId: parsed.round_id,
        applicantId: parsed.applicant_id,
        externalReference: parsed.external_reference,
        actorUserId: null,
        apiKeyId: req.apiKeyContext!.keyId,
      });

      res.status(201).json({ application: created ? toPublicApplication(created) : null });
    },

    recordPayment: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<PublicPaymentInput>(req);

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
    },
  };
}
