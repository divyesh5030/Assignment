import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import type { DbExecutor } from '../src/db.js';
import { hashPassword } from '../src/middleware/auth.js';
import { createInMemoryRateLimitStore } from '../src/middleware/rateLimit.js';
import type { JobEnqueuer } from '../src/services/notifications.js';
import { deliverWebhookEvent } from '../src/services/webhookSender.js';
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
  process.env.PUBLIC_API_RATE_LIMIT_PER_MIN = '3';
  resetConfigCache();
}

function buildMultipart(
  fields: Record<string, string>,
  file: { fieldName: string; filename: string; contentType: string; content: Buffer }
): { body: Buffer; contentType: string } {
  const boundary = '----HeronPubBoundary999';
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
        'utf8'
      )
    );
  }
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      'utf8'
    )
  );
  chunks.push(file.content);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

class InMemoryPhase6Db implements DbExecutor {
  users = new Map<string, Record<string, unknown>>();
  rounds = new Map<string, Record<string, unknown>>();
  applications = new Map<string, Record<string, unknown>>();
  apiKeys = new Map<string, Record<string, unknown>>();
  webhooks = new Map<string, Record<string, unknown>>();
  webhookDeliveries = new Map<string, Record<string, unknown>>();
  auditLogs: Array<Record<string, unknown>> = [];

  private tableMap(table: string): Map<string, Record<string, unknown>> | null {
    switch (table) {
      case 'users':
        return this.users;
      case 'funding_rounds':
        return this.rounds;
      case 'applications':
        return this.applications;
      case 'api_keys':
        return this.apiKeys;
      case 'webhooks':
        return this.webhooks;
      case 'webhook_deliveries':
        return this.webhookDeliveries;
      default:
        return null;
    }
  }

  async execute<T extends QueryResult = RowDataPacket[]>(
    sql: string,
    params: unknown[] = []
  ): Promise<[T, unknown]> {
    const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, org_id, email, password_hash')) {
      return [[...this.users.values()].filter((u) => u.email === params[0]) as unknown as T, undefined];
    }
    if (norm.startsWith('SELECT id, org_id, name, scope, revoked_at FROM api_keys WHERE key_hash = ?')) {
      return [[...this.apiKeys.values()].filter((k) => k.key_hash === params[0]) as unknown as T, undefined];
    }
    if (norm.startsWith('UPDATE api_keys SET last_used_at = ?')) {
      const k = this.apiKeys.get(String(params[1]));
      if (k) k.last_used_at = params[0];
      return [{ affectedRows: k ? 1 : 0 } as ResultSetHeader as T, undefined];
    }

    if (norm.includes('FROM applications a')) {
      const orgId = String(params[0]);
      const rows = [...this.applications.values()].filter((a) => a.org_id === orgId);
      return [rows as unknown as T, undefined];
    }

    const insertMatch = norm.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)$/);
    if (insertMatch) {
      const table = insertMatch[1]!;
      const cols = insertMatch[2]!.split(',').map((c) => c.trim());
      const row: Record<string, unknown> = { created_at: new Date(), updated_at: new Date() };
      cols.forEach((c, i) => (row[c] = params[i]));
      if (table === 'audit_logs') this.auditLogs.push(row);
      else this.tableMap(table)?.set(String(row.id), row);
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const versionUpdateMatch = norm.match(/^UPDATE applications SET (.+) WHERE id = \? AND org_id = \? AND version = \?$/);
    if (versionUpdateMatch) {
      const id = String(params[params.length - 3]);
      const orgId = String(params[params.length - 2]);
      const ver = Number(params[params.length - 1]);
      const app = this.applications.get(id);
      if (!app || app.org_id !== orgId || Number(app.version) !== ver) {
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      }
      const sets = versionUpdateMatch[1]!.split(',').map((s) => s.trim());
      let pIdx = 0;
      for (const s of sets) {
        if (s === 'version = version + 1') app.version = Number(app.version) + 1;
        else app[s.split(' = ')[0]!.trim()] = params[pIdx++];
      }
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const updateByIdMatch = norm.match(/^UPDATE (\w+) SET (.+) WHERE id = \? AND org_id = \?$/);
    if (updateByIdMatch) {
      const table = updateByIdMatch[1]!;
      const id = String(params[params.length - 2]);
      const orgId = String(params[params.length - 1]);
      const existing = this.tableMap(table)?.get(id);
      if (!existing || existing.org_id !== orgId) {
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      }
      const cols = updateByIdMatch[2]!.split(',').map((s) => s.trim().split(' = ')[0]!);
      cols.forEach((c, i) => (existing[c] = params[i]));
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const selectMatch = norm.match(/^SELECT .+ FROM (\w+) WHERE (.+?)(?: ORDER BY .+)?(?: LIMIT (\d+))?$/);
    if (selectMatch) {
      const table = selectMatch[1]!;
      const wherePart = selectMatch[2]!;
      const source = [...(this.tableMap(table)?.values() ?? [])];
      const conds = wherePart.split(' AND ').map((c) => c.trim());
      const filtered = source.filter((row) => {
        let idx = 0;
        for (const c of conds) {
          const col = c.split(' = ')[0]!.trim();
          if (row[col] !== params[idx++]) return false;
        }
        return true;
      });
      return [filtered as unknown as T, undefined];
    }

    throw new Error(`Unhandled SQL in InMemoryPhase6Db: ${norm}`);
  }
}

describe('Phase 6: Public API, Rate Limiting, OpenAPI, Webhooks', () => {
  beforeEach(() => {
    setTestEnv();
  });

  it('creates/revokes API keys, enforces read/write scopes, logs api_key_id, triggers 429 Retry-After, and serves OpenAPI docs', async () => {
    const db = new InMemoryPhase6Db();
    const pw = await hashPassword('Password123!');
    db.users.set('admin-1', {
      id: 'admin-1',
      org_id: 'org-1',
      email: 'admin@org1.test',
      password_hash: pw,
      name: 'Admin',
      role: 'Admin',
      timezone: 'UTC',
      active: 1,
    });
    db.rounds.set('round-1', {
      id: 'round-1',
      org_id: 'org-1',
      name: 'Round 1',
      budget_minor: 5000000,
      currency: 'GBP',
      closing_date: '2099-01-01',
      closing_time: '17:00',
      closing_at_utc: new Date('2099-01-01T17:00:00Z'),
    });
    db.applications.set('app-awarded', {
      id: 'app-awarded',
      org_id: 'org-1',
      round_id: 'round-1',
      state: 'Awarded',
      processing_status: 'done',
      awarded_amount_minor: 50000,
      awarded_currency: 'GBP',
      final_score_hundredths: 850,
      is_late: 0,
      received_at: new Date(),
      updated_at: new Date(),
      version: 1,
    });

    const webhooksEnqueued: string[] = [];
    const enqueuer: JobEnqueuer = {
      async enqueueExtractApplication() {},
      async enqueueEmail() {},
      async enqueueWebhookDelivery(p) {
        webhooksEnqueued.push(p.event);
      },
      async enqueueCsvExport() {},
    };

    const storage: StorageService = {
      async putObjectBuffer() {},
      async uploadObjectStream() {},
      async getObjectBuffer() {
        return Buffer.from('');
      },
      async getPresignedDownloadUrl() {
        return 'http://localhost:9000/mock';
      },
    };

    const app = createApp({
      db,
      storage,
      enqueuer,
      rateLimitStore: createInMemoryRateLimitStore(),
    });

    const login = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@org1.test', password: 'Password123!' },
    });
    const jwt = login.body.token as string;

    // Create read-only key and read-write key
    const roRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/api-keys',
      headers: { Authorization: `Bearer ${jwt}` },
      body: { name: 'Read Key', scope: 'read' },
    });
    expect(roRes.status).toBe(201);
    const readKey = roRes.body.secret_key as string;
    const readKeyId = roRes.body.api_key.id as string;

    const rwRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/api-keys',
      headers: { Authorization: `Bearer ${jwt}` },
      body: { name: 'Write Key', scope: 'write' },
    });
    expect(rwRes.status).toBe(201);
    const writeKey = rwRes.body.secret_key as string;
    const writeKeyId = rwRes.body.api_key.id as string;

    // Read-only key cannot disburse
    const roPay = await invokeApp(app, {
      method: 'POST',
      url: '/api/v1/applications/app-awarded/payment',
      headers: { 'X-API-Key': readKey },
      body: { payment_reference: 'PAY-1' },
    });
    expect(roPay.status).toBe(403);

    // Write key can upload PDF via multipart
    const uploadForm = buildMultipart(
      { round_id: 'round-1', external_reference: 'EXT-42' },
      {
        fieldName: 'file',
        filename: 'ext.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('%PDF-1.4\n%%EOF', 'utf8'),
      }
    );
    const pubUpload = await invokeApp(app, {
      method: 'POST',
      url: '/api/v1/applications',
      headers: {
        Authorization: `Bearer ${writeKey}`,
        'content-type': uploadForm.contentType,
      },
      rawBody: uploadForm.body,
    });
    expect(pubUpload.status).toBe(201);
    expect(pubUpload.body.application.external_reference).toBe('EXT-42');

    // Write key disburses Awarded app & records api_key_id in audit log
    const payRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/v1/applications/app-awarded/payment',
      headers: { 'X-API-Key': writeKey },
      body: { payment_reference: 'BACS-999' },
    });
    expect(payRes.status).toBe(200);
    expect(payRes.body.application.state).toBe('Disbursed');
    expect(webhooksEnqueued).toContain('application.disbursed');
    expect(db.auditLogs.some((l) => l.api_key_id === writeKeyId)).toBe(true);

    // Write key limit is 3 req/min in test env: 3rd request ok, 4th returns 429 with Retry-After!
    const getApp = await invokeApp(app, {
      method: 'GET',
      url: '/api/v1/applications/app-awarded',
      headers: { Authorization: `Bearer ${writeKey}` },
    });
    expect(getApp.status).toBe(200);
    expect(getApp.body.application.final_score).toBe('8.50');

    const rateLimited = await invokeApp(app, {
      method: 'GET',
      url: '/api/v1/applications/app-awarded',
      headers: { Authorization: `Bearer ${writeKey}` },
    });
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Revoke read key -> immediately returns 401
    await invokeApp(app, {
      method: 'POST',
      url: `/api/api-keys/${readKeyId}/revoke`,
      headers: { Authorization: `Bearer ${jwt}` },
    });
    const afterRevoke = await invokeApp(app, {
      method: 'GET',
      url: '/api/v1/applications',
      headers: { 'X-API-Key': readKey },
    });
    expect(afterRevoke.status).toBe(401);

    // OpenAPI YAML endpoint works
    const yamlRes = await invokeApp(app, { method: 'GET', url: '/api/openapi.yaml' });
    expect(yamlRes.status).toBe(200);
    expect(yamlRes.text).toContain('openapi: 3.0.3');
  });

  it('delivers webhooks with valid HMAC-SHA256 signatures and retries idempotently on failures', async () => {
    const db = new InMemoryPhase6Db();
    db.webhooks.set('wh-1', {
      id: 'wh-1',
      org_id: 'org-1',
      url: 'https://receiver.test/hook',
      secret: 'super_secret_webhook_key',
      events_json: JSON.stringify(['application.awarded']),
      enabled: 1,
    });

    const receivedCalls: Array<{ headers: Record<string, string>; body: string }> = [];
    let shouldFail = true;

    const fakeFetch = async (
      _url: string,
      init: { method: string; headers: Record<string, string>; body: string }
    ) => {
      receivedCalls.push({ headers: init.headers, body: init.body });
      if (shouldFail) {
        return { ok: false, status: 502, text: async () => 'Bad Gateway' };
      }
      return { ok: true, status: 200, text: async () => 'OK' };
    };

    const deliveryMap: Record<string, string> = {};

    // First attempt fails -> throws so BullMQ schedules exponential backoff retry
    await expect(
      deliverWebhookEvent({
        db,
        orgId: 'org-1',
        event: 'application.awarded',
        data: { application_id: 'app-1', awarded_amount_minor: 50000 },
        deliveryIdsByWebhook: deliveryMap,
        fetchFn: fakeFetch,
      })
    ).rejects.toThrow(/HTTP 502/);

    const deliveryId = deliveryMap['wh-1']!;
    expect(db.webhookDeliveries.get(deliveryId)?.status).toBe('failed');
    expect(db.webhookDeliveries.get(deliveryId)?.attempts).toBe(1);

    // Retry succeeds -> updates same delivery record & verifies HMAC signature
    shouldFail = false;
    await deliverWebhookEvent({
      db,
      orgId: 'org-1',
      event: 'application.awarded',
      data: { application_id: 'app-1', awarded_amount_minor: 50000 },
      deliveryIdsByWebhook: deliveryMap,
      fetchFn: fakeFetch,
    });

    expect(db.webhookDeliveries.get(deliveryId)?.status).toBe('delivered');
    expect(db.webhookDeliveries.get(deliveryId)?.attempts).toBe(2);

    const lastCall = receivedCalls[1]!;
    const sigHeader = lastCall.headers['X-Heron-Signature']!;
    const match = sigHeader.match(/^t=(\d+),v1=([0-9a-f]+)$/);
    expect(match).not.toBeNull();
    const expectedHmac = crypto
      .createHmac('sha256', 'super_secret_webhook_key')
      .update(`${match![1]}.${lastCall.body}`)
      .digest('hex');
    expect(match![2]).toBe(expectedHmac);
  });
});
