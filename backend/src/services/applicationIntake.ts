import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';
import type { StorageService } from '../storage.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import { sanitizePdfFilename } from '../utils/pdfMagic.js';
import { recordAudit } from './audit.js';
import { isApplicationLate } from './closing.js';
import type { JobEnqueuer } from './notifications.js';
import type { RealtimePublisher } from './realtime.js';

export interface IntakeApplicationPdfInput {
  tenantDb: TenantDb;
  storage: StorageService;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  file: Express.Multer.File;
  roundId: string;
  applicantId?: string;
  externalReference?: string;
  actorUserId: string | null;
  apiKeyId?: string | null;
}

/**
 * Shared application PDF intake flow used by both internal authenticated and public API routes.
 */
export async function intakeApplicationPdf(
  input: IntakeApplicationPdfInput
): Promise<RowDataPacket | null> {
  const {
    tenantDb,
    storage,
    enqueuer,
    realtime,
    file,
    roundId,
    applicantId,
    externalReference,
    actorUserId,
    apiKeyId = null,
  } = input;

  const round = await findTenantRowOrThrow(tenantDb, 'funding_rounds', { id: roundId }, 'Funding round');
  if (applicantId) {
    await findTenantRowOrThrow(tenantDb, 'applicants', { id: applicantId }, 'Applicant');
  }

  const appId = newId();
  const receivedAt = new Date();
  const closingAt =
    round.closing_at_utc instanceof Date
      ? round.closing_at_utc
      : new Date(String(round.closing_at_utc));
  const isLate = isApplicationLate(receivedAt, closingAt);

  const safeFilename = sanitizePdfFilename(file.originalname || 'application.pdf');
  const s3Key = `orgs/${tenantDb.orgId}/applications/${appId}/${safeFilename}`;
  const trimmedExtRef = externalReference?.trim() || null;

  await storage.putObjectBuffer(s3Key, file.buffer, 'application/pdf');

  await tenantDb.transaction(async (tx) => {
    await tx.insert('applications', {
      id: appId,
      round_id: roundId,
      applicant_id: applicantId ?? null,
      state: 'Submitted',
      processing_status: 'queued',
      pdf_s3_key: s3Key,
      pdf_filename: safeFilename,
      pdf_size_bytes: file.size,
      external_reference: trimmedExtRef,
      received_at: receivedAt,
      is_late: isLate ? 1 : 0,
      version: 1,
    });

    await recordAudit(tx, {
      actorUserId,
      apiKeyId,
      entityType: 'application',
      entityId: appId,
      action: 'application.submitted',
      before: null,
      after: {
        state: 'Submitted',
        round_id: roundId,
        applicant_id: applicantId ?? null,
        external_reference: trimmedExtRef,
        is_late: isLate,
        received_at: receivedAt.toISOString(),
        ...(apiKeyId ? { via_public_api: true } : {}),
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

  return tenantDb.findOne<RowDataPacket>('applications', { id: appId });
}
