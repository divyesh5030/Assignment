import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import { getConfig } from '../config.js';
import { closePool, getPool } from '../db.js';
import { putObjectBuffer } from '../storage.js';
import { newId } from '../utils/id.js';
import { runMigrations } from './migrate.js';
import { SEED_IDS } from './seed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const LARGE_SEED_COUNT = 200_000;
export const LARGE_SEED_BATCH_SIZE = 1_000;

const STATES = [
  'Submitted',
  'Eligibility',
  'In review',
  'Scored',
  'Awarded',
  'Declined',
  'Disbursed',
] as const;

const PROGRAMMES = [
  'Education',
  'Health',
  'Environment',
  'Arts and culture',
  'Community',
  'Other',
] as const;

export function buildBatchRows(params: {
  startIndex: number;
  count: number;
  orgId: string;
  roundIds: [string, string];
  applicantIds: [string, string, string];
  pdfKey: string;
  pdfSizeBytes: number;
  baseTimestampMs: number;
}): unknown[][] {
  const rows: unknown[][] = [];
  for (let offset = 0; offset < params.count; offset++) {
    const i = params.startIndex + offset;
    const id = newId(params.baseTimestampMs + i);
    const state = STATES[i % STATES.length]!;
    const programme = PROGRAMMES[i % PROGRAMMES.length]!;
    const roundId = i % 5 === 0 ? params.roundIds[0] : params.roundIds[1];
    const applicantId = params.applicantIds[i % params.applicantIds.length]!;
    const isLate = i % 10 === 0 ? 1 : 0;
    const receivedAt = new Date(params.baseTimestampMs - (LARGE_SEED_COUNT - i) * 60_000);
    const amountRequestedMinor = ((i % 40) + 1) * 100_000;
    const finalScore =
      state === 'Scored' || state === 'Awarded' || state === 'Disbursed'
        ? 500 + (i % 501)
        : null;
    const awardedMinor =
      state === 'Awarded' || state === 'Disbursed' ? 1000 : null;
    const paymentRef = state === 'Disbursed' ? `BULK-PAY-${i}` : null;
    const decidedAt =
      state === 'Awarded' || state === 'Declined' || state === 'Disbursed'
        ? new Date(receivedAt.getTime() + 4 * 86400_000)
        : null;

    rows.push([
      id,
      params.orgId,
      roundId,
      applicantId,
      state,
      'done',
      params.pdfKey,
      'sample-01-standard-education.pdf',
      params.pdfSizeBytes,
      `BULK-${String(i).padStart(6, '0')}`,
      receivedAt,
      isLate,
      programme,
      amountRequestedMinor,
      'GBP',
      finalScore,
      awardedMinor,
      awardedMinor ? 'GBP' : null,
      awardedMinor ? decidedAt : null,
      paymentRef,
      paymentRef ? decidedAt : null,
      decidedAt,
      1,
    ]);
  }
  return rows;
}

async function loadSharedPdf(): Promise<Buffer> {
  const cfg = getConfig();
  const candidates = [
    cfg.SAMPLES_DIR ? path.join(cfg.SAMPLES_DIR, 'sample-01-standard-education.pdf') : '',
    '/samples/sample-01-standard-education.pdf',
    path.resolve(__dirname, '../../../samples/sample-01-standard-education.pdf'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      return await fs.readFile(p);
    } catch {
      // continue
    }
  }
  return Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
}

async function seedLarge(): Promise<void> {
  const startMs = Date.now();
  await runMigrations();
  const pool = getPool();

  // Verify Org 1 exists (if user didn't run seed yet, fail cleanly with clear instruction)
  const [orgRows] = await pool.execute<RowDataPacket[]>(
    'SELECT id FROM organisations WHERE id = ? LIMIT 1',
    [SEED_IDS.org1]
  );
  if (orgRows.length === 0) {
    throw new Error('Organisation 1 not found. Run "npm run seed" first.');
  }

  const pdfBuffer = await loadSharedPdf();
  const sharedPdfKey = `orgs/${SEED_IDS.org1}/shared/seed-large-sample.pdf`;
  await putObjectBuffer(sharedPdfKey, pdfBuffer, 'application/pdf');

  const conn = await pool.getConnection();
  try {
    // Tune session for rapid bulk insert while keeping FK/durability valid
    await conn.query('SET unique_checks = 0');

    const baseTs = Date.now() - LARGE_SEED_COUNT * 1000;
    const placeholdersPerRow =
      '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

    let inserted = 0;
    while (inserted < LARGE_SEED_COUNT) {
      const batchCount = Math.min(LARGE_SEED_BATCH_SIZE, LARGE_SEED_COUNT - inserted);
      const batchRows = buildBatchRows({
        startIndex: inserted,
        count: batchCount,
        orgId: SEED_IDS.org1,
        roundIds: [SEED_IDS.org1RoundClosed, SEED_IDS.org1RoundOpen],
        applicantIds: [SEED_IDS.org1App1, SEED_IDS.org1App2, SEED_IDS.org1App3],
        pdfKey: sharedPdfKey,
        pdfSizeBytes: pdfBuffer.length,
        baseTimestampMs: baseTs,
      });

      const flatParams = batchRows.flat();
      const valuesSql = Array.from({ length: batchCount }, () => placeholdersPerRow).join(', ');
      const sql = `
        INSERT INTO applications (
          id, org_id, round_id, applicant_id, state, processing_status,
          pdf_s3_key, pdf_filename, pdf_size_bytes, external_reference,
          received_at, is_late, programme, amount_requested_minor, amount_currency,
          final_score_hundredths, awarded_amount_minor, awarded_currency, awarded_at,
          payment_reference, disbursed_at, decided_at, version
        ) VALUES ${valuesSql}
      `;
      await conn.query(sql, flatParams);
      inserted += batchCount;

      if (inserted % 20_000 === 0) {
        const elapsed = ((Date.now() - startMs) / 1000).toFixed(2);
        console.log(`Inserted ${inserted.toLocaleString()} / ${LARGE_SEED_COUNT.toLocaleString()} rows (${elapsed}s)`);
      }
    }

    await conn.query('SET unique_checks = 1');
  } finally {
    conn.release();
  }

  const totalSec = ((Date.now() - startMs) / 1000).toFixed(2);
  console.log(`Loaded ${LARGE_SEED_COUNT.toLocaleString()} applications into Org 1 in ${totalSec}s`);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntrypoint) {
  seedLarge()
    .then(async () => {
      await closePool();
    })
    .catch(async (err) => {
      console.error('Large seed failed:', err);
      await closePool();
      process.exit(1);
    });
}
