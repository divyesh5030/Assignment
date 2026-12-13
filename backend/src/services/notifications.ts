import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';

export interface EmailJobPayload {
  to: string[];
  subject: string;
  text: string;
  html?: string;
}

export interface JobEnqueuer {
  enqueueExtractApplication(payload: { orgId: string; applicationId: string }): Promise<void>;
  enqueueEmail(payload: EmailJobPayload): Promise<void>;
  enqueueWebhookDelivery(payload: {
    orgId: string;
    event: string;
    data: Record<string, unknown>;
  }): Promise<void>;
  enqueueCsvExport(payload: { orgId: string; exportId: string; filters: Record<string, unknown> }): Promise<void>;
}

export const noopJobEnqueuer: JobEnqueuer = {
  async enqueueExtractApplication() {},
  async enqueueEmail() {},
  async enqueueWebhookDelivery() {},
  async enqueueCsvExport() {},
};

export async function notifyAdminsIbanChanged(
  tenantDb: TenantDb,
  enqueuer: JobEnqueuer,
  params: {
    applicantId: string;
    applicantName: string;
    changedByEmail: string;
    isNew: boolean;
  }
): Promise<void> {
  const admins = await tenantDb.findMany<RowDataPacket>(
    'users',
    { role: 'Admin', active: 1 },
    { columns: ['email', 'name'] }
  );
  const emails = admins.map((a) => String(a.email)).filter(Boolean);
  if (emails.length === 0) return;

  const verb = params.isNew ? 'added' : 'updated';
  await enqueuer.enqueueEmail({
    to: emails,
    subject: `[Heron Grants] Applicant IBAN ${verb}: ${params.applicantName}`,
    text: `An applicant bank account (IBAN) was ${verb}.\n\nApplicant: ${params.applicantName} (${params.applicantId})\nChanged by: ${params.changedByEmail}\nTime (UTC): ${new Date().toISOString()}\n\nPlease review the audit log if this change was unexpected.`,
  });
}
