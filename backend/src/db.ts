import mysql, {
  type Pool,
  type PoolConnection,
  type QueryResult,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import { getConfig } from './config.js';

export type DbRow = Record<string, unknown>;

export interface DbExecutor {
  execute<T extends QueryResult = RowDataPacket[]>(
    sql: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    params?: any[]
  ): Promise<[T, unknown]>;
}

export interface DbPool extends DbExecutor {
  getConnection(): Promise<DbConnection>;
  end(): Promise<void>;
}

export interface DbConnection extends DbExecutor {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}

export const TENANT_TABLES = [
  'org_settings',
  'users',
  'applicants',
  'funding_rounds',
  'applications',
  'application_values',
  'review_rules',
  'reviews',
  'conflicts_of_interest',
  'api_keys',
  'webhooks',
  'webhook_deliveries',
  'audit_logs',
  'csv_exports',
] as const;

export type TenantTable = (typeof TENANT_TABLES)[number];

const TENANT_TABLE_SET = new Set<string>(TENANT_TABLES);
const SAFE_IDENT = /^[a-z_][a-z0-9_]*$/i;

function assertTenantTable(table: string): asserts table is TenantTable {
  if (!TENANT_TABLE_SET.has(table)) {
    throw new Error(`Invalid or non-tenant table: ${table}`);
  }
}

function assertSafeIdentifier(ident: string): void {
  if (!SAFE_IDENT.test(ident)) {
    throw new Error(`Unsafe SQL identifier: ${ident}`);
  }
}

function isPool(executor: DbExecutor): executor is DbPool {
  return typeof (executor as DbPool).getConnection === 'function';
}

/**
 * Multi-tenant database wrapper. Every query or mutation executes inside the
 * caller's org_id boundary; raw SQL calls lacking an org_id reference are rejected.
 */
export class TenantDb {
  constructor(
    private readonly executor: DbExecutor,
    public readonly orgId: string
  ) {
    if (!orgId) {
      throw new Error('TenantDb requires a non-empty orgId');
    }
  }

  async query<T extends DbRow[] = RowDataPacket[]>(sql: string, params: unknown[] = []): Promise<T> {
    if (!/\borg_id\b/i.test(sql)) {
      throw new Error(`TenantDb blocked unscoped query (missing org_id): ${sql}`);
    }
    const [rows] = await this.executor.execute<RowDataPacket[]>(sql, params);
    return rows as unknown as T;
  }

  async execute(sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
    if (!/\borg_id\b/i.test(sql)) {
      throw new Error(`TenantDb blocked unscoped mutation (missing org_id): ${sql}`);
    }
    const [header] = await this.executor.execute<ResultSetHeader>(sql, params);
    return header;
  }

  async findOne<T extends DbRow = RowDataPacket>(
    table: TenantTable,
    where: Record<string, unknown>,
    columns: string[] | '*' = '*'
  ): Promise<T | null> {
    const rows = await this.findMany<T>(table, where, { columns, limit: 1 });
    return rows[0] ?? null;
  }

  async findMany<T extends DbRow = RowDataPacket>(
    table: TenantTable,
    where: Record<string, unknown> = {},
    options: { columns?: string[] | '*'; orderBy?: string; limit?: number } = {}
  ): Promise<T[]> {
    assertTenantTable(table);
    const colSql =
      options.columns && options.columns !== '*'
        ? options.columns
            .map((c) => {
              assertSafeIdentifier(c);
              return `\`${c}\``;
            })
            .join(', ')
        : '*';

    const clauses: string[] = ['`org_id` = ?'];
    const params: unknown[] = [this.orgId];

    for (const [key, val] of Object.entries(where)) {
      if (key === 'org_id') continue;
      assertSafeIdentifier(key);
      if (val === null) {
        clauses.push(`\`${key}\` IS NULL`);
      } else {
        clauses.push(`\`${key}\` = ?`);
        params.push(val);
      }
    }

    let sql = `SELECT ${colSql} FROM \`${table}\` WHERE ${clauses.join(' AND ')}`;
    if (options.orderBy) {
      sql += ` ORDER BY ${options.orderBy}`;
    }
    if (typeof options.limit === 'number') {
      sql += ` LIMIT ${Math.max(0, Math.floor(options.limit))}`;
    }

    const [rows] = await this.executor.execute<RowDataPacket[]>(sql, params);
    return rows as unknown as T[];
  }

  async insert(table: TenantTable, data: Record<string, unknown>): Promise<ResultSetHeader> {
    assertTenantTable(table);
    const scopedData: Record<string, unknown> = { ...data, org_id: this.orgId };
    const cols = Object.keys(scopedData);
    for (const c of cols) {
      assertSafeIdentifier(c);
    }
    const colSql = cols.map((c) => `\`${c}\``).join(', ');
    const placeholders = cols.map(() => '?').join(', ');
    const values = cols.map((c) => scopedData[c]);

    const sql = `INSERT INTO \`${table}\` (${colSql}) VALUES (${placeholders})`;
    const [header] = await this.executor.execute<ResultSetHeader>(sql, values);
    return header;
  }

  async updateById(
    table: TenantTable,
    id: string,
    data: Record<string, unknown>,
    idColumn = 'id'
  ): Promise<number> {
    assertTenantTable(table);
    assertSafeIdentifier(idColumn);
    const entries = Object.entries(data).filter(([k]) => k !== 'org_id' && k !== idColumn);
    if (entries.length === 0) return 0;

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, val] of entries) {
      assertSafeIdentifier(key);
      sets.push(`\`${key}\` = ?`);
      params.push(val);
    }
    params.push(id, this.orgId);

    const sql = `UPDATE \`${table}\` SET ${sets.join(', ')} WHERE \`${idColumn}\` = ? AND \`org_id\` = ?`;
    const [header] = await this.executor.execute<ResultSetHeader>(sql, params);
    return header.affectedRows;
  }

  async deleteById(table: TenantTable, id: string, idColumn = 'id'): Promise<number> {
    assertTenantTable(table);
    assertSafeIdentifier(idColumn);
    const sql = `DELETE FROM \`${table}\` WHERE \`${idColumn}\` = ? AND \`org_id\` = ?`;
    const [header] = await this.executor.execute<ResultSetHeader>(sql, [id, this.orgId]);
    return header.affectedRows;
  }

  async transaction<T>(fn: (tx: TenantDb) => Promise<T>): Promise<T> {
    if (!isPool(this.executor)) {
      return fn(this);
    }
    const conn = await this.executor.getConnection();
    await conn.beginTransaction();
    try {
      const txDb = new TenantDb(conn, this.orgId);
      const result = await fn(txDb);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
}

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    const cfg = getConfig();
    pool = mysql.createPool({
      host: cfg.MYSQL_HOST,
      port: cfg.MYSQL_PORT,
      database: cfg.MYSQL_DATABASE,
      user: cfg.MYSQL_USER,
      password: cfg.MYSQL_PASSWORD,
      waitForConnections: true,
      connectionLimit: 20,
      queueLimit: 0,
      timezone: 'Z',
      dateStrings: false,
      multipleStatements: false,
      allowPublicKeyRetrieval: true,
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export async function checkDbHealth(): Promise<boolean> {
  const p = getPool();
  await p.query('SELECT 1');
  return true;
}

export async function withConnection<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await getPool().getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}
