import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';
import { ConflictError, NotFoundError, ValidationError } from '../middleware/errors.js';
import { newId } from '../utils/id.js';
import type { JobEnqueuer } from './notifications.js';
import type { RealtimePublisher } from './realtime.js';
import { transitionApplicationState } from './workflow.js';

export async function awardApplicationWithBudgetCheck(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  applicationId: string;
  amountMinor: number;
  expectedVersion: number;
  actorUserId: string;
}): Promise<RowDataPacket> {
  const { tx, applicationId, amountMinor, expectedVersion, actorUserId } = params;

  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new ValidationError('Award amount_minor must be a positive integer');
  }

  const appRow = await tx.findOne<RowDataPacket>('applications', { id: applicationId });
  if (!appRow) {
    throw new NotFoundError('Application not found');
  }
  if (Number(appRow.version) !== expectedVersion) {
    throw new ConflictError('Application has been modified by another user', { current: appRow });
  }
  if (appRow.state !== 'Scored') {
    throw new ValidationError(`Cannot award application in state "${appRow.state}"; must be "Scored"`);
  }

  if (
    appRow.amount_requested_minor !== null &&
    appRow.amount_requested_minor !== undefined &&
    amountMinor > Number(appRow.amount_requested_minor)
  ) {
    throw new ValidationError(
      `Award amount (${amountMinor}) cannot exceed amount requested (${Number(appRow.amount_requested_minor)})`
    );
  }

  // Lock the funding round row inside the transaction to serialize concurrent awards
  const lockedRounds = await tx.query<RowDataPacket[]>(
    'SELECT * FROM funding_rounds WHERE org_id = ? AND id = ? FOR UPDATE',
    [tx.orgId, appRow.round_id]
  );
  const round = lockedRounds[0];
  if (!round) {
    throw new NotFoundError('Funding round not found');
  }

  const sumRows = await tx.query<RowDataPacket[]>(
    `SELECT COALESCE(SUM(awarded_amount_minor), 0) AS committed_minor
     FROM applications
     WHERE org_id = ? AND round_id = ? AND state IN ('Awarded', 'Disbursed')`,
    [tx.orgId, appRow.round_id]
  );
  const committedMinor = Number(sumRows[0]?.committed_minor ?? 0);
  const budgetMinor = Number(round.budget_minor);

  if (committedMinor + amountMinor > budgetMinor) {
    const remaining = Math.max(0, budgetMinor - committedMinor);
    throw new ConflictError(
      `Round budget exceeded: budget is ${budgetMinor} minor units, already committed ${committedMinor}, remaining ${remaining}, requested award ${amountMinor}`
    );
  }

  const now = new Date();
  return transitionApplicationState({
    tx,
    enqueuer: params.enqueuer,
    realtime: params.realtime,
    applicationId,
    expectedVersion,
    toState: 'Awarded',
    actorUserId,
    extraUpdates: {
      awarded_amount_minor: amountMinor,
      awarded_currency: round.currency,
      awarded_at: now,
      decided_by: actorUserId,
      decided_at: now,
    },
    auditDetails: {
      awarded_amount_minor: amountMinor,
      awarded_currency: round.currency,
    },
  });
}

export async function disburseApplication(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  applicationId: string;
  paymentReference: string;
  expectedVersion?: number;
  actorUserId: string | null;
  apiKeyId?: string | null;
}): Promise<RowDataPacket> {
  const { tx, applicationId, paymentReference } = params;
  const trimmedRef = paymentReference.trim();
  if (!trimmedRef) {
    throw new ValidationError('payment_reference is required');
  }

  const appRow = await tx.findOne<RowDataPacket>('applications', { id: applicationId });
  if (!appRow) {
    throw new NotFoundError('Application not found');
  }
  if (appRow.state !== 'Awarded') {
    throw new ValidationError(`Cannot disburse application in state "${appRow.state}"; must be "Awarded"`);
  }

  const now = new Date();
  return transitionApplicationState({
    tx,
    enqueuer: params.enqueuer,
    realtime: params.realtime,
    applicationId,
    expectedVersion: params.expectedVersion,
    toState: 'Disbursed',
    actorUserId: params.actorUserId,
    apiKeyId: params.apiKeyId,
    extraUpdates: {
      payment_reference: trimmedRef,
      disbursed_at: now,
    },
    auditDetails: {
      payment_reference: trimmedRef,
      disbursed_at: now.toISOString(),
    },
  });
}

export function buildReviewPlaceRow(params: {
  applicationId: string;
  placeNumber: number;
  eligibleGroupType: 'all_reviewers' | 'all_admins' | 'named_users';
  eligibleUserIds: string[];
  priority: 'Low' | 'Normal' | 'High' | 'Urgent';
}) {
  return {
    id: newId(),
    application_id: params.applicationId,
    place_number: params.placeNumber,
    status: 'open',
    eligible_group_type: params.eligibleGroupType,
    eligible_user_ids_json:
      params.eligibleGroupType === 'named_users'
        ? JSON.stringify(params.eligibleUserIds)
        : null,
    priority: params.priority,
    reviewer_id: null,
    claimed_at: null,
    submitted_at: null,
    impact_score: null,
    feasibility_score: null,
    vfm_score: null,
    weighted_score_hundredths: null,
    comments: null,
    void_reason: null,
    voided_at: null,
  };
}
