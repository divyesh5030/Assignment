import { beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import type { DbExecutor } from '../src/db.js';
import { hashPassword } from '../src/middleware/auth.js';
import {
  buildApplicationListQuery,
  decodeCursor,
  encodeCursor,
} from '../src/services/applicationList.js';
import { createInMemoryPresenceStore } from '../src/services/presence.js';
import type { RealtimeEvent } from '../src/services/realtime.js';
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

describe('Phase 5: Keyset Pagination, Presigned Detail, Presence, SSE, Optimistic Locking', () => {
  beforeEach(() => {
    setTestEnv();
  });

  it('builds keyset cursor SQL cleanly without OFFSET and handles nullable final_score cursor', () => {
    const q1 = buildApplicationListQuery({
      orgId: 'org-1',
      roundId: 'round-1',
      state: 'Scored',
      programme: 'Education',
      isLate: true,
      sortBy: 'final_score',
      sortDir: 'desc',
      limit: 20,
    });

    expect(q1.sql).not.toMatch(/\bOFFSET\b/i);
    expect(q1.sql).toContain('LIMIT 21');
    expect(q1.sql).toContain('ORDER BY a.final_score_hundredths DESC, a.id DESC');

    const cursor = encodeCursor({
      sortBy: 'final_score',
      sortDir: 'desc',
      v: 850,
      id: 'app-050',
    });
    expect(decodeCursor(cursor)).toEqual({
      sortBy: 'final_score',
      sortDir: 'desc',
      v: 850,
      id: 'app-050',
    });

    const q2 = buildApplicationListQuery({
      orgId: 'org-1',
      sortBy: 'final_score',
      sortDir: 'desc',
      cursor,
      limit: 20,
    });
    expect(q2.sql).toContain('a.final_score_hundredths < ?');
    expect(q2.sql).toContain('a.final_score_hundredths IS NULL');
  });

  it('returns 409 Conflict with current state on version mismatch without overwriting', async () => {
    const pw = await hashPassword('Password123!');
    const applications = new Map<string, Record<string, unknown>>([
      [
        'app-1',
        {
          id: 'app-1',
          org_id: 'org-1',
          round_id: 'round-1',
          applicant_id: null,
          state: 'Submitted',
          processing_status: 'done',
          pdf_s3_key: 'orgs/org-1/applications/app-1/test.pdf',
          pdf_filename: 'test.pdf',
          received_at: new Date('2026-06-01T12:00:00Z'),
          is_late: 0,
          version: 3, // already updated twice!
          created_at: new Date(),
          updated_at: new Date(),
        },
      ],
    ]);

    const db: DbExecutor = {
      async execute<T extends QueryResult = RowDataPacket[]>(
        sql: string,
        params: unknown[] = []
      ): Promise<[T, unknown]> {
        const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();
        if (norm.includes('FROM users WHERE email = ?') || norm.includes('FROM users WHERE org_id = ? AND id = ?')) {
          return [[{
            id: 'officer-1',
            org_id: 'org-1',
            email: 'officer@org1.test',
            password_hash: pw,
            name: 'Officer',
            role: 'Officer',
            timezone: 'UTC',
            active: 1,
          }] as unknown as T, undefined];
        }
        if (norm.startsWith('SELECT * FROM applications WHERE org_id = ? AND id = ?')) {
          const row = applications.get(String(params[1]));
          return [(row && row.org_id === params[0] ? [row] : []) as unknown as T, undefined];
        }
        throw new Error(`Unexpected SQL: ${norm}`);
      },
    };

    const app = createApp({ db, presence: createInMemoryPresenceStore() });
    const login = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'officer@org1.test', password: 'Password123!' },
    });
    const token = login.body.token as string;

    // Stale version=1 submitted when DB is on version=3 -> 409 Conflict with current state
    const staleRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/pickup',
      headers: { Authorization: `Bearer ${token}` },
      body: { version: 1 },
    });
    expect(staleRes.status).toBe(409);
    expect(staleRes.body.error.code).toBe('CONFLICT');
    expect(staleRes.body.error.details.current.version).toBe(3);
    expect(staleRes.body.error.details.current.state).toBe('Submitted');
  });

  it('tracks viewer presence, presigned URL, history, and streams org events over SSE', async () => {
    const pw = await hashPassword('Password123!');
    const appRow: Record<string, unknown> = {
      id: 'app-1',
      org_id: 'org-1',
      round_id: 'round-1',
      applicant_id: null,
      state: 'Submitted',
      processing_status: 'done',
      pdf_s3_key: 'orgs/org-1/applications/app-1/grant.pdf',
      pdf_filename: 'grant.pdf',
      received_at: new Date('2026-06-01T12:00:00Z'),
      is_late: 0,
      version: 1,
    };

    const db: DbExecutor = {
      async execute<T extends QueryResult = RowDataPacket[]>(
        sql: string,
        params: unknown[] = []
      ): Promise<[T, unknown]> {
        const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();
        if (norm.includes('FROM users')) {
          return [[{
            id: 'admin-1',
            org_id: 'org-1',
            email: 'admin@org1.test',
            password_hash: pw,
            name: 'Admin User',
            role: 'Admin',
            timezone: 'UTC',
            active: 1,
          }] as unknown as T, undefined];
        }
        if (norm.includes('FROM applications WHERE org_id = ? AND id = ?')) {
          return [(params[1] === 'app-1' ? [appRow] : []) as unknown as T, undefined];
        }
        if (norm.includes('FROM application_values')) return [[] as unknown as T, undefined];
        if (norm.includes('FROM reviews')) return [[] as unknown as T, undefined];
        if (norm.includes('FROM funding_rounds')) {
          return [[{ id: 'round-1', org_id: 'org-1', name: 'Round 1' }] as unknown as T, undefined];
        }
        if (norm.includes('FROM audit_logs')) {
          return [[{ id: 'aud-1', action: 'application.submitted', created_at: new Date() }] as unknown as T, undefined];
        }
        throw new Error(`Unexpected SQL: ${norm}`);
      },
    };

    const storage: StorageService = {
      async putObjectBuffer() {},
      async uploadObjectStream() {},
      async getObjectBuffer() {
        return Buffer.from('');
      },
      async getPresignedDownloadUrl(key) {
        return `http://localhost:9000/heron-grants/${key}?X-Amz-Signature=abc`;
      },
    };

    const listeners: Array<(e: RealtimeEvent) => void> = [];
    const presence = createInMemoryPresenceStore(30);

    const app = createApp({
      db,
      storage,
      presence,
      eventSubscriber: (_orgId, cb) => {
        listeners.push(cb);
        return async () => {
          const idx = listeners.indexOf(cb);
          if (idx >= 0) listeners.splice(idx, 1);
        };
      },
    });

    const login = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@org1.test', password: 'Password123!' },
    });
    const token = login.body.token as string;

    // Detail returns document_url and history
    const detail = await invokeApp(app, {
      method: 'GET',
      url: '/api/applications/app-1',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(detail.status).toBe(200);
    expect(detail.body.document_url).toContain('X-Amz-Signature=abc');
    expect(detail.body.history).toHaveLength(1);

    // Presence heartbeat + leave
    const hb = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/presence',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(hb.status).toBe(200);
    expect(hb.body.viewers).toHaveLength(1);
    expect(hb.body.viewers[0].name).toBe('Admin User');

    const leave = await invokeApp(app, {
      method: 'DELETE',
      url: '/api/applications/app-1/presence',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(leave.status).toBe(200);
    expect(leave.body.viewers).toHaveLength(0);

    // SSE stream test via in-process IncomingMessage/ServerResponse
    const sseData = await new Promise<string>((resolve) => {
      const reqStream = new PassThrough();
      const resSocket = new PassThrough();
      const chunks: Buffer[] = [];
      resSocket.write = ((chunk: any) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.includes('application.status_changed')) {
          reqStream.emit('close');
          resolve(text);
        }
        return true;
      }) as any;
      Object.assign(resSocket, {
        remoteAddress: '127.0.0.1',
        cork: () => {},
        uncork: () => {},
        setTimeout: () => resSocket,
        setNoDelay: () => resSocket,
        setKeepAlive: () => resSocket,
      });

      const req = new http.IncomingMessage(reqStream as any);
      req.method = 'GET';
      req.url = '/api/events';
      req.headers = { authorization: `Bearer ${token}` };
      const res = new http.ServerResponse(req);
      res.assignSocket(resSocket as any);

      app(req as any, res as any);

      setTimeout(() => {
        for (const fn of listeners) {
          fn({
            type: 'application.status_changed',
            orgId: 'org-1',
            applicationId: 'app-1',
            payload: { to: 'Eligibility' },
            timestamp: new Date().toISOString(),
          });
        }
      }, 40);
    });

    expect(sseData).toContain('event: connected');
    expect(sseData).toContain('event: application.status_changed');
    expect(sseData.toLowerCase()).toContain('x-accel-buffering: no');
  });
});
