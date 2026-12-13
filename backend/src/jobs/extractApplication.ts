import type { RowDataPacket } from 'mysql2/promise';
import { type DbExecutor, TenantDb } from '../db.js';
import { extractFromPdfBuffer } from '../extraction/extract.js';
import type { RealtimePublisher } from '../services/realtime.js';
import type { StorageService } from '../storage.js';
import { newId } from '../utils/id.js';

export const APPLICATION_FIELD_NAMES = [
  'applicant_name',
  'charity_number',
  'project_title',
  'amount_requested',
  'project_start_date',
  'duration_months',
  'contact_email',
  'suggested_programme',
] as const;

export type ApplicationFieldName = (typeof APPLICATION_FIELD_NAMES)[number];

export async function processExtractApplicationJob(deps: {
  db: DbExecutor;
  storage: StorageService;
  realtime: RealtimePublisher;
  orgId: string;
  applicationId: string;
}): Promise<void> {
  const tenantDb = new TenantDb(deps.db, deps.orgId);

  const appRow = await tenantDb.findOne<RowDataPacket>('applications', {
    id: deps.applicationId,
  });
  if (!appRow) {
    throw new Error(`Application ${deps.applicationId} not found in org ${deps.orgId}`);
  }

  await tenantDb.updateById('applications', deps.applicationId, {
    processing_status: 'processing',
    processing_error: null,
  });

  try {
    const pdfBuffer = await deps.storage.getObjectBuffer(String(appRow.pdf_s3_key));
    const extracted = await extractFromPdfBuffer(pdfBuffer);

    await tenantDb.transaction(async (tx) => {
      const existingRows = await tx.findMany<RowDataPacket>('application_values', {
        application_id: deps.applicationId,
      });
      const existingByField = new Map<string, RowDataPacket>(
        existingRows.map((r) => [String(r.field_name), r])
      );

      const fieldPayloads: Array<{
        field: ApplicationFieldName;
        value: string | null;
        currency: string | null;
        confidence: number;
      }> = [
        {
          field: 'applicant_name',
          value: extracted.applicant_name.value,
          currency: null,
          confidence: extracted.applicant_name.confidence,
        },
        {
          field: 'charity_number',
          value: extracted.charity_number.value,
          currency: null,
          confidence: extracted.charity_number.confidence,
        },
        {
          field: 'project_title',
          value: extracted.project_title.value,
          currency: null,
          confidence: extracted.project_title.confidence,
        },
        {
          field: 'amount_requested',
          value: extracted.amount_requested.value,
          currency: extracted.amount_requested.currency,
          confidence: extracted.amount_requested.confidence,
        },
        {
          field: 'project_start_date',
          value: extracted.project_start_date.value,
          currency: null,
          confidence: extracted.project_start_date.confidence,
        },
        {
          field: 'duration_months',
          value: extracted.duration_months.value,
          currency: null,
          confidence: extracted.duration_months.confidence,
        },
        {
          field: 'contact_email',
          value: extracted.contact_email.value,
          currency: null,
          confidence: extracted.contact_email.confidence,
        },
        {
          field: 'suggested_programme',
          value: extracted.suggested_programme.value,
          currency: null,
          confidence: extracted.suggested_programme.confidence,
        },
      ];

      for (const fp of fieldPayloads) {
        const existing = existingByField.get(fp.field);
        if (existing) {
          // Never overwrite corrected_value / corrected_currency / corrected_by / corrected_at
          await tx.execute(
            `UPDATE application_values
             SET extracted_value = ?, extracted_currency = ?, confidence = ?
             WHERE id = ? AND org_id = ?`,
            [fp.value, fp.currency, fp.confidence, existing.id, tx.orgId]
          );
        } else {
          await tx.insert('application_values', {
            id: newId(),
            application_id: deps.applicationId,
            field_name: fp.field,
            extracted_value: fp.value,
            extracted_currency: fp.currency,
            confidence: fp.confidence,
            corrected_value: null,
            corrected_currency: null,
            corrected_by: null,
            corrected_at: null,
          });
        }
      }

      const settings = await tx.findOne<RowDataPacket>('org_settings', {});
      const defaultCurrency = String(settings?.currency ?? 'GBP');

      const appUpdates: Record<string, unknown> = {
        processing_status: 'done',
        processing_error: null,
      };

      const correctedProgramme = existingByField.get('suggested_programme')?.corrected_value;
      if (!correctedProgramme && extracted.suggested_programme.value) {
        appUpdates.programme = extracted.suggested_programme.value;
      }

      const correctedAmount = existingByField.get('amount_requested')?.corrected_value;
      if (!correctedAmount && extracted.amount_requested.amountMinor !== null) {
        appUpdates.amount_requested_minor = extracted.amount_requested.amountMinor;
        appUpdates.amount_currency = extracted.amount_requested.currency ?? defaultCurrency;
      }

      await tx.updateById('applications', deps.applicationId, appUpdates);
    });

    await deps.realtime.publish({
      type: 'application.extracted',
      orgId: deps.orgId,
      applicationId: deps.applicationId,
      payload: { processing_status: 'done' },
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Extraction failed';
    await tenantDb.updateById('applications', deps.applicationId, {
      processing_status: 'failed',
      processing_error: reason,
    });
    await deps.realtime.publish({
      type: 'application.extraction_failed',
      orgId: deps.orgId,
      applicationId: deps.applicationId,
      payload: { processing_status: 'failed', processing_error: reason },
    });
  }
}
