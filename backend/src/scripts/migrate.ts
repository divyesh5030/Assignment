import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import type { DbConnection } from '../db.js';
import { closePool, getPool } from '../db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const MIGRATIONS_LOCK_NAME = 'heron_grants_migrations';

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      current += ch;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        current += '*/';
        i++;
      } else {
        current += ch;
      }
      continue;
    }

    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        inLineComment = true;
        current += ch;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        current += '/*';
        i++;
        continue;
      }
    }

    if (ch === "'" && !inDouble && sql[i - 1] !== '\\') {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && sql[i - 1] !== '\\') {
      inDouble = !inDouble;
    }

    if (ch === ';' && !inSingle && !inDouble) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
    } else {
      current += ch;
    }
  }

  const trailing = current.trim();
  if (trailing.length > 0) {
    statements.push(trailing);
  }
  return statements;
}

export async function runMigrationsWithConnection(
  conn: DbConnection,
  migrationsDir: string = path.resolve(__dirname, '../../migrations')
): Promise<string[]> {
  const [lockRows] = await conn.execute<RowDataPacket[]>(
    'SELECT GET_LOCK(?, 60) AS acquired',
    [MIGRATIONS_LOCK_NAME]
  );
  const acquired = Number(lockRows[0]?.acquired ?? 0);
  if (acquired !== 1) {
    throw new Error(`Failed to acquire MySQL advisory lock "${MIGRATIONS_LOCK_NAME}"`);
  }

  const appliedNow: string[] = [];
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) NOT NULL PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [existingRows] = await conn.execute<RowDataPacket[]>(
      'SELECT filename, checksum FROM schema_migrations ORDER BY filename ASC'
    );
    const existingMap = new Map<string, string>(
      existingRows.map((r) => [String(r.filename), String(r.checksum)])
    );

    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    for (const file of files) {
      const fullPath = path.join(migrationsDir, file);
      const rawSql = await fs.readFile(fullPath, 'utf8');
      const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');

      const recordedChecksum = existingMap.get(file);
      if (recordedChecksum) {
        if (recordedChecksum !== checksum) {
          throw new Error(`Migration checksum mismatch for already applied file ${file}`);
        }
        continue;
      }

      const statements = splitSqlStatements(rawSql);
      for (const stmt of statements) {
        if (typeof (conn as unknown as { query?: (s: string) => Promise<unknown> }).query === 'function') {
          await (conn as unknown as { query: (s: string) => Promise<unknown> }).query(stmt);
        } else {
          await conn.execute(stmt);
        }
      }
      await conn.execute(
        'INSERT INTO schema_migrations (filename, checksum) VALUES (?, ?)',
        [file, checksum]
      );
      appliedNow.push(file);
    }
  } finally {
    await conn.execute('SELECT RELEASE_LOCK(?)', [MIGRATIONS_LOCK_NAME]);
  }

  return appliedNow;
}

export async function runMigrations(): Promise<string[]> {
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    return await runMigrationsWithConnection(conn);
  } finally {
    conn.release();
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntrypoint) {
  runMigrations()
    .then(async (applied) => {
      console.log(
        applied.length > 0
          ? `Applied migrations: ${applied.join(', ')}`
          : 'Database schema is up to date.'
      );
      await closePool();
    })
    .catch(async (err) => {
      console.error('Migration failed:', err);
      await closePool();
      process.exit(1);
    });
}
