import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import type { RowDataPacket } from 'mysql2/promise';
import { type DbExecutor, TenantDb } from '../db.js';
import {
  buildApplicationListQuery,
  encodeCursor,
  extractCursorValueFromRow,
  type ApplicationListFilters,
} from '../services/applicationList.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { formatScoreHundredths } from '../services/scoring.js';
import type { StorageService } from '../storage.js';

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = value instanceof Date ? value.toISOString() : String(value);
  if (/[",\r\n]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_HEADERS = [
  'id',
  'round_id',
  'round_name',
  'applicant_id',
  'applicant_name',
  'applicant_type',
  'state',
  'processing_status',
  'programme',
  'amount_requested_minor',
  'amount_currency',
  'final_score',
  'awarded_amount_minor',
  'awarded_currency',
  'payment_reference',
  'external_reference',
  'is_late',
  'received_at',
  'updated_at',
];

function rowToCsvLine(row: Record<string, unknown>): string {
  const cells = [
    row.id,
    row.round_id,
    row.round_name,
    row.applicant_id,
    row.applicant_name,
    row.applicant_type,
    row.state,
    row.processing_status,
    row.programme,
    row.amount_requested_minor,
    row.amount_currency,
    formatScoreHundredths(row.final_score_hundredths as number | null),
    row.awarded_amount_minor,
    row.awarded_currency,
    row.payment_reference,
    row.external_reference,
    row.is_late ? 'true' : 'false',
    row.received_at,
    row.updated_at,
  ];
  return `${cells.map(escapeCsvCell).join(',')}\n`;
}

export async function processExportCsvJob(deps: {
  db: DbExecutor;
  storage: StorageService;
  realtime: RealtimePublisher;
  orgId: string;
  exportId: string;
  filters: Record<string, unknown>;
  batchSize?: number;
}): Promise<void> {
  const tenantDb = new TenantDb(deps.db, deps.orgId);
  const batchSize = deps.batchSize ?? 2000;

  await tenantDb.updateById('csv_exports', deps.exportId, {
    status: 'processing',
    error_message: null,
  });

  const s3Key = `orgs/${deps.orgId}/exports/applications-${deps.exportId}.csv`;
  const passThrough = new PassThrough();

  try {
    const uploadPromise = deps.storage.uploadObjectStream(s3Key, passThrough, 'text/csv');

    const writeChunk = async (chunk: string) => {
      if (!passThrough.write(chunk, 'utf8')) {
        await once(passThrough, 'drain');
      }
    };

    await writeChunk(`${CSV_HEADERS.join(',')}\n`);

    let cursor: string | undefined;
    let totalRows = 0;

    const listFilters: ApplicationListFilters = {
      orgId: deps.orgId,
      roundId: typeof deps.filters.round_id === 'string' ? deps.filters.round_id : undefined,
      state: typeof deps.filters.state === 'string' ? deps.filters.state : undefined,
      programme: typeof deps.filters.programme === 'string' ? deps.filters.programme : undefined,
      reviewerId:
        typeof deps.filters.reviewer_id === 'string' ? deps.filters.reviewer_id : undefined,
      isLate:
        typeof deps.filters.is_late === 'boolean' ? deps.filters.is_late : undefined,
      dateFrom:
        typeof deps.filters.date_from === 'string'
          ? new Date(
              /^\d{4}-\d{2}-\d{2}$/.test(deps.filters.date_from)
                ? `${deps.filters.date_from}T00:00:00.000Z`
                : deps.filters.date_from
            )
          : undefined,
      dateTo:
        typeof deps.filters.date_to === 'string'
          ? new Date(
              /^\d{4}-\d{2}-\d{2}$/.test(deps.filters.date_to)
                ? `${deps.filters.date_to}T23:59:59.999Z`
                : deps.filters.date_to
            )
          : undefined,
      search: typeof deps.filters.search === 'string' ? deps.filters.search : undefined,
      excludeConflictedForUserId:
        typeof deps.filters.exclude_conflicted_user_id === 'string'
          ? deps.filters.exclude_conflicted_user_id
          : undefined,
      sortBy:
        (deps.filters.sort_by as ApplicationListFilters['sortBy']) ?? 'received_at',
      sortDir:
        (deps.filters.sort_dir as ApplicationListFilters['sortDir']) ?? 'desc',
    };

    while (true) {
      const built = buildApplicationListQuery(
        {
          ...listFilters,
          cursor,
          limit: batchSize,
        },
        { unlimited: true }
      );
      // Add explicit batch limit + 1 without capping at 100
      const batchSql = `${built.sql} LIMIT ${batchSize + 1}`;
      const rows = await tenantDb.query<RowDataPacket[]>(batchSql, built.params);
      const hasMore = rows.length > batchSize;
      const chunkRows = hasMore ? rows.slice(0, batchSize) : rows;

      if (chunkRows.length === 0) break;

      let bufferStr = '';
      for (const row of chunkRows) {
        bufferStr += rowToCsvLine(row);
        totalRows++;
      }
      await writeChunk(bufferStr);

      if (!hasMore) break;
      const last = chunkRows[chunkRows.length - 1]!;
      cursor = encodeCursor({
        sortBy: built.sortBy,
        sortDir: built.sortDir,
        v: extractCursorValueFromRow(last, built.sortBy),
        id: String(last.id),
      });
    }

    passThrough.end();
    await uploadPromise;

    await tenantDb.updateById('csv_exports', deps.exportId, {
      status: 'done',
      row_count: totalRows,
      s3_key: s3Key,
      completed_at: new Date(),
    });

    await deps.realtime.publish({
      type: 'export.ready',
      orgId: deps.orgId,
      payload: { exportId: deps.exportId, rowCount: totalRows },
    });
  } catch (err) {
    passThrough.destroy();
    const message = err instanceof Error ? err.message : 'CSV export failed';
    await tenantDb.updateById('csv_exports', deps.exportId, {
      status: 'failed',
      error_message: message.slice(0, 1000),
    });
    throw err;
  }
}
