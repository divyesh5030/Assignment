import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb, TenantTable } from '../db.js';
import { ConflictError, NotFoundError } from '../middleware/errors.js';

/**
 * Safely parses a JSON database column that may already be hydrated as an object/array or raw JSON string.
 */
export function parseJsonColumn<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

/**
 * Fetches a single tenant-scoped record or throws a NotFoundError.
 */
export async function findTenantRowOrThrow(
  db: TenantDb,
  table: TenantTable,
  where: Record<string, unknown>,
  entityLabel: string,
  columns?: string[]
): Promise<RowDataPacket> {
  const row = await db.findOne<RowDataPacket>(table, where, columns);
  if (!row) {
    throw new NotFoundError(`${entityLabel} not found`);
  }
  return row;
}

/**
 * Verifies an in-memory application row matches the caller's optimistic locking version.
 */
export function assertApplicationVersion(appRow: RowDataPacket, expectedVersion: number): void {
  if (Number(appRow.version) !== expectedVersion) {
    throw new ConflictError('Application was updated by someone else', { current: appRow });
  }
}

/**
 * Atomically updates application fields with optimistic locking (version = version + 1) and returns the fresh row.
 */
export async function executeVersionedApplicationUpdate(
  tx: TenantDb,
  id: string,
  expectedVersion: number,
  assignments: Record<string, unknown>
): Promise<RowDataPacket> {
  const setClauses = ['version = version + 1'];
  const params: unknown[] = [];

  for (const [col, value] of Object.entries(assignments)) {
    setClauses.push(`\`${col}\` = ?`);
    params.push(value);
  }
  params.push(id, tx.orgId, expectedVersion);

  const header = await tx.execute(
    `UPDATE applications SET ${setClauses.join(', ')} WHERE id = ? AND org_id = ? AND version = ?`,
    params
  );

  if (header.affectedRows === 0) {
    const fresh = await tx.findOne<RowDataPacket>('applications', { id });
    if (!fresh) {
      throw new NotFoundError('Application not found');
    }
    throw new ConflictError('Application was updated by someone else', { current: fresh });
  }

  return (await tx.findOne<RowDataPacket>('applications', { id }))!;
}
