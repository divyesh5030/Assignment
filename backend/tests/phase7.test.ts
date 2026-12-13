import { beforeEach, describe, expect, it } from 'vitest';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import type { DbExecutor } from '../src/db.js';
import { escapeCsvCell, processExportCsvJob } from '../src/jobs/exportCsv.js';
import { hashPassword } from '../src/middleware/auth.js';
import { assignSharedRanks } from '../src/routes/reports.js';
import type { JobEnqueuer } from '../src/services/notifications.js';
import type { RealtimeEvent, RealtimePublisher } from '../src/services/realtime.js';
import type { StorageService } from '../src/storage.js';
import { invokeApp } from './helpers/httpInvoke.js';

function setTestEnv() {
  process.env.NODE_ENV = 'test';
  process.env.PORT = '3000';
  process.env.INSTANCE_ID = 'api-test';
  process.env.MYSQL_HOST = 'localhost';
  process.env.MYSQL_PORT = '3306';
  process.env.MYSQL_DATABASE = 'heron_grants';
  process.env.MYSQL_USER = 'heron';
  process.env.MYSQL_PASSWORD = 'heron_dev_password';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.S3_ENDPOINT = 'http://localhost:9000';
  process.env.S3_REGION = 'us-east-1';
  process.env.S3_BUCKET = 'heron-grants';
  process.env.S3_ACCESS_KEY = 'minioadmin';
  process.env.S3_SECRET_KEY = 'minioadmin';
  process.env.JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars-long';
  process.env.IBAN_ENCRYPTION_KEY =
    '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  resetConfigCache();
}

describe('Phase 7: Reports, Streaming CSV Export, Audit Log', () => {
  beforeEach(() => {
    setTestEnv();
  });

  it('assigns shared ranks cleanly when scores tie (1, 2, 2, 4)', () => {
    const ranked = assignSharedRanks([
      { id: 'a1', final_score_hundredths: 900 },
      { id: 'a2', final_score_hundredths: 850 },
      { id: 'a3', final_score_hundredths: 850 },
      { id: 'a4', final_score_hundredths: 725 },
    ]);

    expect(ranked.map((r) => ({ id: r.id, rank: r.rank, score: r.final_score }))).toEqual([
      { id: 'a1', rank: 1, score: '9.00' },
      { id: 'a2', rank: 2, score: '8.50' },
      { id: 'a3', rank: 2, score: '8.50' },
      { id: 'a4', rank: 4, score: '7.25' },
    ]);
  });

  it('streams multi-batch CSV export directly to S3 stream without loading all rows into memory', async () => {
    expect(escapeCsvCell('Hello, "World"')).toBe('"Hello, ""World"""');

    const rows = Array.from({ length: 5 }, (_, idx) => ({
      id: `app-${String(idx + 1).padStart(3, '0')}`,
      org_id: 'org-1',
      round_id: 'round-1',
      round_name: 'Spring 2027',
      applicant_id: 'appl-1',
      applicant_name: idx === 0 ? 'Oak, Trust & Co' : `Applicant ${idx + 1}`,
      applicant_type: 'Charity',
      state: 'Scored',
      processing_status: 'done',
      programme: 'Education',
      amount_requested_minor: 150000,
      amount_currency: 'GBP',
      final_score_hundredths: 825,
      awarded_amount_minor: null,
      awarded_currency: null,
      payment_reference: null,
      external_reference: `REF-${idx + 1}`,
      is_late: idx === 4 ? 1 : 0,
      received_at: new Date(`2027-01-0${idx + 1}T10:00:00Z`),
      updated_at: new Date(`2027-01-0${idx + 1}T11:00:00Z`),
    }));

    const exportsMap = new Map<string, Record<string, unknown>>([
      ['exp-1', { id: 'exp-1', org_id: 'org-1', status: 'queued', row_count: 0 }],
    ]);

    let queryCalls = 0;
    const db: DbExecutor = {
      async execute<T extends QueryResult = RowDataPacket[]>(
        sql: string,
        params: unknown[] = []
      ): Promise<[T, unknown]> {
        const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();
        if (norm.startsWith('UPDATE csv_exports SET')) {
          const id = String(params[params.length - 2]);
          const exp = exportsMap.get(id)!;
          const cols = norm
            .match(/^UPDATE csv_exports SET (.+) WHERE/)![1]!
            .split(',')
            .map((s) => s.trim().split(' = ')[0]!);
          cols.forEach((c, i) => (exp[c] = params[i]));
          return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
        }
        if (norm.includes('FROM applications a')) {
          queryCalls++;
          // Simulate sorted received_at DESC with keyset pagination
          const sorted = [...rows].sort(
            (a, b) => b.received_at.getTime() - a.received_at.getTime()
          );
          const limitMatch = norm.match(/LIMIT (\d+)$/);
          const limit = limitMatch ? Number(limitMatch[1]) : 100;
          let filtered = sorted;
          if (norm.includes('(a.received_at, a.id) < (?, ?)')) {
            const cursorDate = params[params.length - 2] as Date;
            const cursorId = String(params[params.length - 1]);
            filtered = sorted.filter(
              (r) =>
                r.received_at.getTime() < cursorDate.getTime() ||
                (r.received_at.getTime() === cursorDate.getTime() && r.id < cursorId)
            );
          }
          return [filtered.slice(0, limit) as unknown as T, undefined];
        }
        throw new Error(`Unexpected SQL: ${norm}`);
      },
    };

    const uploadedStreams = new Map<string, string>();
    const storage: StorageService = {
      async putObjectBuffer() {},
      async uploadObjectStream(key, stream) {
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        uploadedStreams.set(key, Buffer.concat(chunks).toString('utf8'));
      },
      async getObjectBuffer() {
        return Buffer.from('');
      },
      async getPresignedDownloadUrl(key) {
        return `http://localhost:9000/heron-grants/${key}`;
      },
    };

    const events: Array<Omit<RealtimeEvent, 'timestamp'>> = [];
    const realtime: RealtimePublisher = {
      async publish(e) {
        events.push(e);
      },
    };

    // Batch size 2 across 5 rows -> proves multi-batch cursor streaming (3 batches)
    await processExportCsvJob({
      db,
      storage,
      realtime,
      orgId: 'org-1',
      exportId: 'exp-1',
      filters: {},
      batchSize: 2,
    });

    expect(queryCalls).toBe(3);
    expect(exportsMap.get('exp-1')?.status).toBe('done');
    expect(exportsMap.get('exp-1')?.row_count).toBe(5);

    const csv = uploadedStreams.get('orgs/org-1/exports/applications-exp-1.csv')!;
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(6); // 1 header + 5 rows
    expect(lines[0]).toContain('id,round_id,round_name');
    expect(csv).toContain('"Oak, Trust & Co"');
    expect(csv).toContain('8.25');
    expect(events[0]?.type).toBe('export.ready');
  });

  it('enforces Admin-only access on /api/reports and /api/audit and exposes export status/download URL', async () => {
    const pw = await hashPassword('Password123!');
    const exportsMap = new Map<string, Record<string, unknown>>();

    const db: DbExecutor = {
      async execute<T extends QueryResult = RowDataPacket[]>(
        sql: string,
        params: unknown[] = []
      ): Promise<[T, unknown]> {
        const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();
        if (norm.includes('FROM users')) {
          const isOfficer = params[0] === 'officer@org1.test' || params[1] === 'officer-1';
          const row = isOfficer
            ? {
                id: 'officer-1',
                org_id: 'org-1',
                email: 'officer@org1.test',
                password_hash: pw,
                name: 'Officer',
                role: 'Officer',
                timezone: 'UTC',
                active: 1,
              }
            : {
                id: 'admin-1',
                org_id: 'org-1',
                email: 'admin@org1.test',
                password_hash: pw,
                name: 'Admin',
                role: 'Admin',
                timezone: 'UTC',
                active: 1,
              };
          return [[row] as unknown as T, undefined];
        }
        if (norm.startsWith('INSERT INTO csv_exports')) {
          const cols = norm.match(/\(([^)]+)\) VALUES/)![1]!.split(',').map((c) => c.trim());
          const row: Record<string, unknown> = { created_at: new Date() };
          cols.forEach((c, i) => (row[c] = params[i]));
          exportsMap.set(String(row.id), row);
          return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
        }
        if (norm.startsWith('SELECT * FROM csv_exports WHERE org_id = ? AND id = ?')) {
          const r = exportsMap.get(String(params[1]));
          return [(r ? [r] : []) as unknown as T, undefined];
        }
        if (norm.includes('FROM audit_logs al')) {
          return [[{
            id: 'aud-1',
            org_id: 'org-1',
            action: 'application.submitted',
            api_key_id: 'key-1',
            api_key_name: 'Partner Portal',
            created_at: new Date(),
          }] as unknown as T, undefined];
        }
        throw new Error(`Unexpected SQL: ${norm}`);
      },
    };

    const enqueuedExports: string[] = [];
    const enqueuer: JobEnqueuer = {
      async enqueueExtractApplication() {},
      async enqueueEmail() {},
      async enqueueWebhookDelivery() {},
      async enqueueCsvExport(p) {
        enqueuedExports.push(p.exportId);
      },
    };

    const storage: StorageService = {
      async putObjectBuffer() {},
      async uploadObjectStream() {},
      async getObjectBuffer() {
        return Buffer.from('');
      },
      async getPresignedDownloadUrl(key) {
        return `http://localhost:9000/heron-grants/${key}?signed=1`;
      },
    };

    const app = createApp({ db, storage, enqueuer });

    const admLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@org1.test', password: 'Password123!' },
    });
    const adminTok = admLogin.body.token as string;

    const offLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'officer@org1.test', password: 'Password123!' },
    });
    const officerTok = offLogin.body.token as string;

    // Officer blocked from reports and audit
    const offReport = await invokeApp(app, {
      method: 'GET',
      url: '/api/reports/round-ranking',
      headers: { Authorization: `Bearer ${officerTok}` },
    });
    expect(offReport.status).toBe(403);

    const offAudit = await invokeApp(app, {
      method: 'GET',
      url: '/api/audit',
      headers: { Authorization: `Bearer ${officerTok}` },
    });
    expect(offAudit.status).toBe(403);

    // Admin reads audit log showing api_key_id
    const admAudit = await invokeApp(app, {
      method: 'GET',
      url: '/api/audit',
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    expect(admAudit.status).toBe(200);
    expect(admAudit.body.audit_logs[0].api_key_id).toBe('key-1');

    // Request CSV export -> queued -> simulates worker done -> returns download_url
    const expCreate = await invokeApp(app, {
      method: 'POST',
      url: '/api/exports',
      headers: { Authorization: `Bearer ${officerTok}` },
      body: { state: 'Scored' },
    });
    expect(expCreate.status).toBe(202);
    const exportId = expCreate.body.export.id as string;
    expect(enqueuedExports).toEqual([exportId]);

    exportsMap.get(exportId)!.status = 'done';
    exportsMap.get(exportId)!.s3_key = `orgs/org-1/exports/applications-${exportId}.csv`;

    const expGet = await invokeApp(app, {
      method: 'GET',
      url: `/api/exports/${exportId}`,
      headers: { Authorization: `Bearer ${officerTok}` },
    });
    expect(expGet.status).toBe(200);
    expect(expGet.body.download_url).toContain('signed=1');
  });
});
