import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';
import { ConflictError, ValidationError } from '../middleware/errors.js';
import { recordAudit } from './audit.js';
import type { JobEnqueuer } from './notifications.js';
import type { RealtimePublisher } from './realtime.js';

export type ApplicationState =
  | 'Submitted'
  | 'Eligibility'
  | 'In review'
  | 'Scored'
  | 'Awarded'
  | 'Declined'
  | 'Disbursed';

const ALLOWED_TRANSITIONS: Record<ApplicationState, ApplicationState[]> = {
  Submitted: ['Eligibility'],
  Eligibility: ['In review', 'Declined'],
  'In review': ['Scored', 'Declined'],
  Scored: ['Awarded', 'Declined', 'In review'],
  Awarded: ['Disbursed'],
  Declined: [],
  Disbursed: [],
};

export function canTransitionState(from: ApplicationState, to: ApplicationState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertTransitionAllowed(from: ApplicationState, to: ApplicationState): void {
  if (!canTransitionState(from, to)) {
    throw new ValidationError(`Invalid state transition from "${from}" to "${to}"`);
  }
}

export async function transitionApplicationState(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  applicationId: string;
  expectedVersion?: number;
  toState: ApplicationState;
  actorUserId: string | null;
  apiKeyId?: string | null;
  extraUpdates?: Record<string, unknown>;
  auditDetails?: Record<string, unknown>;
}): Promise<RowDataPacket> {
  const { tx, applicationId, toState } = params;
  const current = await tx.findOne<RowDataPacket>('applications', { id: applicationId });
  if (!current) {
    throw new Error(`Application ${applicationId} not found`);
  }

  if (params.expectedVersion !== undefined && Number(current.version) !== params.expectedVersion) {
    throw new ConflictError('Application has been modified by another user', {
      current,
    });
  }

  const fromState = current.state as ApplicationState;
  assertTransitionAllowed(fromState, toState);

  const updates: Record<string, unknown> = {
    state: toState,
    ...(params.extraUpdates ?? {}),
  };

  const setClauses = ['version = version + 1'];
  const values: unknown[] = [];
  for (const [k, v] of Object.entries(updates)) {
    setClauses.push(`\`${k}\` = ?`);
    values.push(v);
  }
  values.push(applicationId, tx.orgId, Number(current.version));

  const res = await tx.execute(
    `UPDATE applications SET ${setClauses.join(', ')} WHERE id = ? AND org_id = ? AND version = ?`,
    values
  );
  if (res.affectedRows === 0) {
    const fresh = await tx.findOne<RowDataPacket>('applications', { id: applicationId });
    throw new ConflictError('Application has been modified concurrently', {
      current: fresh,
    });
  }

  await recordAudit(tx, {
    actorUserId: params.actorUserId,
    apiKeyId: params.apiKeyId ?? null,
    entityType: 'application',
    entityId: applicationId,
    action: 'application.status_changed',
    before: { state: fromState },
    after: { state: toState, ...(params.auditDetails ?? {}) },
  });

  const updated = (await tx.findOne<RowDataPacket>('applications', { id: applicationId }))!;

  await params.realtime.publish({
    type: 'application.status_changed',
    orgId: tx.orgId,
    applicationId,
    payload: {
      from: fromState,
      to: toState,
      version: Number(updated.version),
    },
  });

  await params.enqueuer.enqueueWebhookDelivery({
    orgId: tx.orgId,
    event: 'application.status_changed',
    data: {
      application_id: applicationId,
      from_state: fromState,
      to_state: toState,
      changed_at: new Date().toISOString(),
    },
  });

  if (toState === 'Awarded') {
    await params.enqueuer.enqueueWebhookDelivery({
      orgId: tx.orgId,
      event: 'application.awarded',
      data: {
        application_id: applicationId,
        awarded_amount_minor: updated.awarded_amount_minor,
        awarded_currency: updated.awarded_currency,
        awarded_at: new Date().toISOString(),
      },
    });
  }

  if (toState === 'Disbursed') {
    await params.enqueuer.enqueueWebhookDelivery({
      orgId: tx.orgId,
      event: 'application.disbursed',
      data: {
        application_id: applicationId,
        awarded_amount_minor: updated.awarded_amount_minor,
        awarded_currency: updated.awarded_currency,
        payment_reference: updated.payment_reference,
        disbursed_at: new Date().toISOString(),
      },
    });
  }

  return updated;
}
