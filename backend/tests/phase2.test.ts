import { beforeEach, describe, expect, it } from 'vitest';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import type { DbExecutor } from '../src/db.js';
import { hashPassword } from '../src/middleware/auth.js';
import { decryptIban, encryptIban } from '../src/services/crypto.js';
import type { EmailJobPayload, JobEnqueuer } from '../src/services/notifications.js';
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

function buildMultipart(
  fields: Record<string, string>,
  file?: { fieldName: string; filename: string; contentType: string; content: Buffer }
): { body: Buffer; contentType: string } {
  const boundary = '----HeronTestBoundary12345';
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        'utf8'
      )
    );
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    chunks.push(file.content);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

class InMemoryPhase2Db implements DbExecutor {
  users = new Map<string, Record<string, unknown>>();
  orgSettings = new Map<string, Record<string, unknown>>();
  applicants = new Map<string, Record<string, unknown>>();
  rounds = new Map<string, Record<string, unknown>>();
  applications = new Map<string, Record<string, unknown>>();
  auditLogs: Array<Record<string, unknown>> = [];

  private tableMap(table: string): Map<string, Record<string, unknown>> | null {
    switch (table) {
      case 'users':
        return this.users;
      case 'org_settings':
        return this.orgSettings;
      case 'applicants':
        return this.applicants;
      case 'funding_rounds':
        return this.rounds;
      case 'applications':
        return this.applications;
      default:
        return null;
    }
  }

  async execute<T extends QueryResult = RowDataPacket[]>(
    sql: string,
    params: unknown[] = []
  ): Promise<[T, unknown]> {
    const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, org_id, email, password_hash, name, role, timezone, active FROM users WHERE email = ?')) {
      const email = String(params[0]);
      const match = [...this.users.values()].filter((u) => u.email === email);
      return [match as unknown as T, undefined];
    }

    const insertMatch = norm.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)$/);
    if (insertMatch) {
      const table = insertMatch[1]!;
      const cols = insertMatch[2]!.split(',').map((c) => c.trim());
      const row: Record<string, unknown> = { created_at: new Date(), updated_at: new Date() };
      cols.forEach((c, idx) => {
        row[c] = params[idx];
      });
      if (table === 'audit_logs') {
        this.auditLogs.push(row);
      } else if (table === 'org_settings') {
        this.orgSettings.set(String(row.org_id), row);
      } else {
        this.tableMap(table)?.set(String(row.id), row);
      }
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    if (norm.startsWith('UPDATE org_settings SET timezone = ?, currency = ?, default_closing_time = ? WHERE org_id = ?')) {
      const orgId = String(params[3]);
      const s = this.orgSettings.get(orgId);
      if (s) {
        s.timezone = params[0];
        s.currency = params[1];
        s.default_closing_time = params[2];
        return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
      }
      return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
    }

    const updateByIdMatch = norm.match(/^UPDATE (\w+) SET (.+) WHERE id = \? AND org_id = \?$/);
    if (updateByIdMatch) {
      const table = updateByIdMatch[1]!;
      const map = this.tableMap(table);
      const id = String(params[params.length - 2]);
      const orgId = String(params[params.length - 1]);
      const existing = map?.get(id);
      if (!existing || existing.org_id !== orgId) {
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      }
      const cols = updateByIdMatch[2]!.split(',').map((s) => s.trim().split(' = ')[0]!);
      cols.forEach((col, i) => {
        existing[col] = params[i];
      });
      existing.updated_at = new Date();
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const selectMatch = norm.match(/^SELECT .+ FROM (\w+) WHERE (.+?)(?: ORDER BY .+)?(?: LIMIT (\d+))?$/);
    if (selectMatch) {
      const table = selectMatch[1]!;
      const wherePart = selectMatch[2]!;
      const limit = selectMatch[3] ? Number(selectMatch[3]) : undefined;
      const source =
        table === 'audit_logs'
          ? this.auditLogs
          : [...(this.tableMap(table)?.values() ?? [])];

      const conditions = wherePart.split(' AND ').map((c) => c.trim());
      let paramIdx = 0;
      const filtered = source.filter((row) => {
        let idx = paramIdx;
        for (const cond of conditions) {
          if (cond.endsWith(' IS NULL')) {
            const col = cond.replace(' IS NULL', '').trim();
            if (row[col] !== null && row[col] !== undefined) return false;
          } else {
            const col = cond.split(' = ')[0]!.trim();
            if (row[col] !== params[idx++]) return false;
          }
        }
        return true;
      });
      const result = typeof limit === 'number' ? filtered.slice(0, limit) : filtered;
      return [result as unknown as T, undefined];
    }

    throw new Error(`Unhandled SQL in InMemoryPhase2Db: ${norm}`);
  }
}

describe('Phase 2: Applicants, IBAN Crypto & Auditing, Rounds, Settings, PDF Upload', () => {
  beforeEach(() => {
    setTestEnv();
  });

  it('encrypts and decrypts IBAN with AES-256-GCM', () => {
    const encrypted = encryptIban('gb82 west 1234 5698 7654 32');
    expect(encrypted).not.toContain('GB82');
    expect(encrypted.split(':')).toHaveLength(3);
    expect(decryptIban(encrypted)).toBe('GB82WEST12345698765432');
  });

  it('allows Officers to write IBAN but only Admins to read it, auditing reads and emailing Admins on change', async () => {
    const db = new InMemoryPhase2Db();
    db.orgSettings.set('org-1', {
      org_id: 'org-1',
      timezone: 'Europe/London',
      currency: 'GBP',
      default_closing_time: '17:00',
    });

    const pwHash = await hashPassword('SecretPass123!');
    db.users.set('officer-1', {
      id: 'officer-1',
      org_id: 'org-1',
      email: 'officer@org1.test',
      password_hash: pwHash,
      name: 'Olivia Officer',
      role: 'Officer',
      timezone: 'Europe/London',
      active: 1,
    });
    db.users.set('admin-1', {
      id: 'admin-1',
      org_id: 'org-1',
      email: 'admin1@org1.test',
      password_hash: pwHash,
      name: 'Adam Admin',
      role: 'Admin',
      timezone: 'Europe/London',
      active: 1,
    });
    db.users.set('admin-2', {
      id: 'admin-2',
      org_id: 'org-1',
      email: 'admin2@org1.test',
      password_hash: pwHash,
      name: 'Ada Admin',
      role: 'Admin',
      timezone: 'Europe/London',
      active: 1,
    });

    const sentEmails: EmailJobPayload[] = [];
    const enqueuer: JobEnqueuer = {
      async enqueueExtractApplication() {},
      async enqueueEmail(p) {
        sentEmails.push(p);
      },
      async enqueueWebhookDelivery() {},
      async enqueueCsvExport() {},
    };

    const app = createApp({ db, enqueuer });

    const offLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'officer@org1.test', password: 'SecretPass123!' },
    });
    const officerToken = offLogin.body.token as string;

    const admLogin = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin1@org1.test', password: 'SecretPass123!' },
    });
    const adminToken = admLogin.body.token as string;

    // Officer creates applicant with IBAN
    const createRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/applicants',
      headers: { Authorization: `Bearer ${officerToken}` },
      body: {
        name: 'River Trust',
        type: 'Charity',
        charity_number: '1122334',
        iban: 'GB82 WEST 1234 5698 7654 32',
      },
    });
    expect(createRes.status).toBe(201);
    expect(createRes.body.applicant.has_iban).toBe(true);
    expect(createRes.body.applicant.iban).toBeUndefined();
    expect(createRes.body.applicant.iban_encrypted).toBeUndefined();
    const applicantId = createRes.body.applicant.id as string;

    // Admins notified via email
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.to).toEqual(['admin1@org1.test', 'admin2@org1.test']);
    expect(sentEmails[0]!.text).not.toContain('GB82WEST');

    // Audit rows never store plain IBAN
    const ibanChangeLogs = db.auditLogs.filter((l) => l.action === 'applicant.iban_changed');
    expect(ibanChangeLogs).toHaveLength(1);
    expect(JSON.stringify(ibanChangeLogs[0])).not.toContain('GB82WEST');

    // Officer cannot read IBAN back
    const offRead = await invokeApp(app, {
      method: 'GET',
      url: `/api/applicants/${applicantId}/iban`,
      headers: { Authorization: `Bearer ${officerToken}` },
    });
    expect(offRead.status).toBe(403);

    // Admin reads IBAN -> succeeds and writes audit row
    const admRead = await invokeApp(app, {
      method: 'GET',
      url: `/api/applicants/${applicantId}/iban`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(admRead.status).toBe(200);
    expect(admRead.body.iban).toBe('GB82WEST12345698765432');
    expect(db.auditLogs.some((l) => l.action === 'applicant.iban_viewed')).toBe(true);
  });

  it('validates PDF magic bytes, max size, stores in S3, and computes closing/late status', async () => {
    const db = new InMemoryPhase2Db();
    db.orgSettings.set('org-1', {
      org_id: 'org-1',
      timezone: 'Europe/London',
      currency: 'GBP',
      default_closing_time: '17:00',
    });

    const pwHash = await hashPassword('SecretPass123!');
    db.users.set('admin-1', {
      id: 'admin-1',
      org_id: 'org-1',
      email: 'admin@org1.test',
      password_hash: pwHash,
      name: 'Admin',
      role: 'Admin',
      timezone: 'Europe/London',
      active: 1,
    });

    const s3Objects = new Map<string, Buffer>();
    const storage: StorageService = {
      async putObjectBuffer(key, body) {
        s3Objects.set(key, body);
      },
      async uploadObjectStream() {},
      async getObjectBuffer(key) {
        return s3Objects.get(key)!;
      },
      async getPresignedDownloadUrl(key) {
        return `http://localhost:9000/heron-grants/${key}`;
      },
    };

    const queuedExtractions: Array<{ orgId: string; applicationId: string }> = [];
    const enqueuer: JobEnqueuer = {
      async enqueueExtractApplication(p) {
        queuedExtractions.push(p);
      },
      async enqueueEmail() {},
      async enqueueWebhookDelivery() {},
      async enqueueCsvExport() {},
    };

    const app = createApp({ db, storage, enqueuer });

    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@org1.test', password: 'SecretPass123!' },
    });
    const token = loginRes.body.token as string;

    // Create a round closing in the future (2099-07-15 17:00 Europe/London -> 16:00Z BST)
    const roundRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/rounds',
      headers: { Authorization: `Bearer ${token}` },
      body: {
        name: 'Summer 2099',
        budget_minor: 5000000,
        closing_date: '2099-07-15',
      },
    });
    expect(roundRes.status).toBe(201);
    expect(roundRes.body.round.closing_at_utc).toBe('2099-07-15T16:00:00.000Z');
    const roundId = roundRes.body.round.id as string;

    // Reject non-PDF disguised as .pdf
    const fakeUpload = buildMultipart(
      { round_id: roundId },
      {
        fieldName: 'file',
        filename: 'fake.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('NOT_A_PDF_HEADER', 'utf8'),
      }
    );
    const badRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications',
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': fakeUpload.contentType,
      },
      rawBody: fakeUpload.body,
    });
    expect(badRes.status).toBe(400);

    // Accept valid PDF
    const validUpload = buildMultipart(
      { round_id: roundId },
      {
        fieldName: 'file',
        filename: 'grant-app.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('%PDF-1.4\n%fake body\n%%EOF', 'utf8'),
      }
    );
    const okRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications',
      headers: {
        Authorization: `Bearer ${token}`,
        'content-type': validUpload.contentType,
      },
      rawBody: validUpload.body,
    });
    expect(okRes.status).toBe(201);
    expect(okRes.body.application.state).toBe('Submitted');
    expect(okRes.body.application.processing_status).toBe('queued');
    expect(okRes.body.application.is_late).toBe(0);
    expect(s3Objects.size).toBe(1);
    expect(queuedExtractions).toHaveLength(1);
  });
});
