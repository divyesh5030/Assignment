import { beforeEach, describe, expect, it } from 'vitest';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { parseConfig, resetConfigCache } from '../src/config.js';
import { TenantDb, type DbConnection, type DbExecutor } from '../src/db.js';
import { hashPassword } from '../src/middleware/auth.js';
import { runMigrationsWithConnection, splitSqlStatements } from '../src/scripts/migrate.js';
import { invokeApp } from './helpers/httpInvoke.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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

interface FakeUser {
  id: string;
  org_id: string;
  email: string;
  password_hash: string;
  name: string;
  role: 'Officer' | 'Reviewer' | 'Admin';
  timezone: string;
  active: number;
  created_at: Date;
}

class InMemoryPhase1Db implements DbExecutor {
  organisations = new Map<string, { id: string; name: string }>();
  orgSettings = new Map<string, { org_id: string; timezone: string; currency: string; default_closing_time: string }>();
  users = new Map<string, FakeUser>();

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

    if (norm.startsWith('SELECT id, org_id, email, name, role, timezone, active FROM users WHERE org_id = ? AND id = ?')) {
      const [orgId, id] = params.map(String);
      const user = this.users.get(id);
      const rows = user && user.org_id === orgId ? [user] : [];
      return [rows as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT ') && norm.includes(' FROM users WHERE org_id = ?')) {
      const orgId = String(params[0]);
      let rows = [...this.users.values()].filter((u) => u.org_id === orgId);
      if (norm.includes('AND id = ?')) {
        const id = String(params[1]);
        rows = rows.filter((u) => u.id === id);
      } else if (norm.includes('AND role = ?')) {
        const role = String(params[1]);
        rows = rows.filter((u) => u.role === role);
      }
      return [rows as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT id FROM users WHERE email = ?')) {
      const email = String(params[0]);
      const match = [...this.users.values()].filter((u) => u.email === email).map((u) => ({ id: u.id }));
      return [match as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT id, name FROM organisations WHERE id = ?')) {
      const org = this.organisations.get(String(params[0]));
      return [(org ? [org] : []) as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT * FROM org_settings WHERE org_id = ?')) {
      const s = this.orgSettings.get(String(params[0]));
      return [(s ? [s] : []) as unknown as T, undefined];
    }

    if (norm.startsWith('INSERT INTO users')) {
      const id = String(params[0]);
      const user: FakeUser = {
        id,
        email: String(params[1]),
        password_hash: String(params[2]),
        name: String(params[3]),
        role: params[4] as FakeUser['role'],
        timezone: String(params[5]),
        active: Number(params[6]),
        org_id: String(params[7]),
        created_at: new Date(),
      };
      this.users.set(id, user);
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    if (norm.startsWith('UPDATE users SET') && norm.includes('WHERE id = ? AND org_id = ?')) {
      const orgId = String(params[params.length - 1]);
      const id = String(params[params.length - 2]);
      const user = this.users.get(id);
      if (!user || user.org_id !== orgId) {
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      }
      const setMatch = norm.match(/^UPDATE users SET (.+) WHERE/);
      const setCols = (setMatch?.[1] ?? '').split(',').map((s) => s.trim().split(' = ')[0]!);
      setCols.forEach((col, idx) => {
        (user as unknown as Record<string, unknown>)[col] = params[idx];
      });
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    throw new Error(`Unhandled SQL in InMemoryPhase1Db: ${norm}`);
  }
}

describe('Phase 1: Config, Health, Auth, Migrations & Multi-Tenant Isolation', () => {
  beforeEach(() => {
    setTestEnv();
  });

  it('validates config via zod and rejects missing or short secrets', () => {
    expect(() =>
      parseConfig({
        ...process.env,
        JWT_SECRET: 'too-short',
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      parseConfig({
        ...process.env,
        IBAN_ENCRYPTION_KEY: 'not-hex',
      })
    ).toThrow(/IBAN_ENCRYPTION_KEY/);

    const valid = parseConfig(process.env);
    expect(valid.INSTANCE_ID).toBe('api-test');
  });

  it('blocks unscoped SQL queries in TenantDb and enforces org_id boundary', async () => {
    const db = new InMemoryPhase1Db();
    db.organisations.set('org-a', { id: 'org-a', name: 'Org A' });
    db.organisations.set('org-b', { id: 'org-b', name: 'Org B' });
    db.users.set('user-b', {
      id: 'user-b',
      org_id: 'org-b',
      email: 'b@orgb.test',
      password_hash: 'hash',
      name: 'User B',
      role: 'Officer',
      timezone: 'UTC',
      active: 1,
      created_at: new Date(),
    });

    const tenantA = new TenantDb(db, 'org-a');
    await expect(tenantA.query('SELECT * FROM users')).rejects.toThrow(/blocked unscoped query/);
    await expect(tenantA.execute('DELETE FROM users WHERE id = ?', ['user-b'])).rejects.toThrow(
      /blocked unscoped mutation/
    );

    const crossRead = await tenantA.findOne('users', { id: 'user-b' });
    expect(crossRead).toBeNull();

    const crossUpdate = await tenantA.updateById('users', 'user-b', { name: 'Hacked' });
    expect(crossUpdate).toBe(0);
    expect(db.users.get('user-b')?.name).toBe('User B');
  });

  it('prevents User A from reading or modifying Org B users over HTTP', async () => {
    const db = new InMemoryPhase1Db();
    db.organisations.set('org-a', { id: 'org-a', name: 'Org Alpha' });
    db.organisations.set('org-b', { id: 'org-b', name: 'Org Beta' });
    db.orgSettings.set('org-a', {
      org_id: 'org-a',
      timezone: 'Europe/London',
      currency: 'GBP',
      default_closing_time: '17:00',
    });

    const pwHash = await hashPassword('Password123!');
    db.users.set('user-a-admin', {
      id: 'user-a-admin',
      org_id: 'org-a',
      email: 'admin@orga.test',
      password_hash: pwHash,
      name: 'Alice Admin',
      role: 'Admin',
      timezone: 'Europe/London',
      active: 1,
      created_at: new Date(),
    });
    db.users.set('user-b-officer', {
      id: 'user-b-officer',
      org_id: 'org-b',
      email: 'officer@orgb.test',
      password_hash: pwHash,
      name: 'Bob Officer',
      role: 'Officer',
      timezone: 'America/New_York',
      active: 1,
      created_at: new Date(),
    });

    const app = createApp({
      db,
      healthChecks: {
        checkDb: async () => true,
        checkRedis: async () => true,
        checkStorage: async () => true,
      },
    });

    const loginRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/auth/login',
      body: { email: 'admin@orga.test', password: 'Password123!' },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers['x-served-by']).toBe('api-test');
    const token = loginRes.body.token as string;

    // Org A admin lists users -> only sees Org A users
    const listRes = await invokeApp(app, {
      method: 'GET',
      url: '/api/users',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    expect(listRes.body.users).toHaveLength(1);
    expect(listRes.body.users[0].id).toBe('user-a-admin');

    // Org A admin tries to fetch Org B's user by ID -> 404 Not Found
    const getB = await invokeApp(app, {
      method: 'GET',
      url: '/api/users/user-b-officer',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(getB.status).toBe(404);

    // Org A admin tries to patch Org B's user -> 404 Not Found
    const patchB = await invokeApp(app, {
      method: 'PATCH',
      url: '/api/users/user-b-officer',
      headers: { Authorization: `Bearer ${token}` },
      body: { name: 'Tampered' },
    });
    expect(patchB.status).toBe(404);
    expect(db.users.get('user-b-officer')?.name).toBe('Bob Officer');
  });

  it('serves /healthz and /readyz with dependency status', async () => {
    const healthyApp = createApp({
      db: new InMemoryPhase1Db(),
      healthChecks: {
        checkDb: async () => true,
        checkRedis: async () => true,
        checkStorage: async () => true,
      },
    });

    const h = await invokeApp(healthyApp, { method: 'GET', url: '/healthz' });
    expect(h.status).toBe(200);
    expect(h.body.status).toBe('ok');
    expect(h.headers['x-served-by']).toBe('api-test');

    const r = await invokeApp(healthyApp, { method: 'GET', url: '/readyz' });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ready');

    const unhealthyApp = createApp({
      db: new InMemoryPhase1Db(),
      healthChecks: {
        checkDb: async () => true,
        checkRedis: async () => false,
        checkStorage: async () => true,
      },
    });
    const rFail = await invokeApp(unhealthyApp, { method: 'GET', url: '/readyz' });
    expect(rFail.status).toBe(503);
    expect(rFail.body.checks.redis).toBe('redis returned false');
  });

  it('runs migrations idempotently under a MySQL advisory lock', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'heron-mig-'));
    await fs.writeFile(
      path.join(tmpDir, '001_init.sql'),
      'CREATE TABLE t1 (id INT PRIMARY KEY);\nCREATE TABLE t2 (id INT PRIMARY KEY);'
    );

    const applied = new Map<string, string>();
    const executedStatements: string[] = [];
    let lockHeld = false;

    const fakeConn: DbConnection = {
      async execute<T extends QueryResult = RowDataPacket[]>(
        sql: string,
        params: unknown[] = []
      ): Promise<[T, unknown]> {
        if (sql.includes('GET_LOCK')) {
          expect(lockHeld).toBe(false);
          lockHeld = true;
          return [[{ acquired: 1 }] as unknown as T, undefined];
        }
        if (sql.includes('RELEASE_LOCK')) {
          lockHeld = false;
          return [[{ released: 1 }] as unknown as T, undefined];
        }
        if (sql.includes('SELECT filename, checksum FROM schema_migrations')) {
          const rows = [...applied.entries()].map(([filename, checksum]) => ({
            filename,
            checksum,
          }));
          return [rows as unknown as T, undefined];
        }
        if (sql.includes('INSERT INTO schema_migrations')) {
          applied.set(String(params[0]), String(params[1]));
          return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
        }
        executedStatements.push(sql);
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      },
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      release() {},
    };

    const first = await runMigrationsWithConnection(fakeConn, tmpDir);
    expect(first).toEqual(['001_init.sql']);
    expect(lockHeld).toBe(false);
    expect(executedStatements.some((s) => s.includes('CREATE TABLE t1'))).toBe(true);

    const second = await runMigrationsWithConnection(fakeConn, tmpDir);
    expect(second).toEqual([]);
    expect(lockHeld).toBe(false);
    expect(splitSqlStatements("INSERT INTO a VALUES ('x;y'); SELECT 1;")).toHaveLength(2);

    await fs.rm(tmpDir, { recursive: true, force: true });
  });
});
