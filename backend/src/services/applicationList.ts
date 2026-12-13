import { ValidationError } from '../middleware/errors.js';

export type ApplicationSortBy = 'received_at' | 'final_score' | 'amount_requested' | 'updated_at';
export type SortDirection = 'asc' | 'desc';

export interface ApplicationListFilters {
  orgId: string;
  roundId?: string;
  state?: string;
  programme?: string;
  reviewerId?: string;
  isLate?: boolean;
  dateFrom?: Date;
  dateTo?: Date;
  changedSince?: Date;
  search?: string;
  excludeConflictedForUserId?: string;
  sortBy?: ApplicationSortBy;
  sortDir?: SortDirection;
  cursor?: string;
  limit?: number;
}

export interface KeysetCursor {
  sortBy: ApplicationSortBy;
  sortDir: SortDirection;
  v: string | number | null;
  id: string;
}

const SORT_COLUMN_MAP: Record<ApplicationSortBy, { col: string; nullable: boolean; isDate: boolean }> = {
  received_at: { col: 'a.received_at', nullable: false, isDate: true },
  final_score: { col: 'a.final_score_hundredths', nullable: true, isDate: false },
  amount_requested: { col: 'a.amount_requested_minor', nullable: true, isDate: false },
  updated_at: { col: 'a.updated_at', nullable: false, isDate: true },
};

export function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): KeysetCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as KeysetCursor;
    if (!parsed || typeof parsed.id !== 'string' || !SORT_COLUMN_MAP[parsed.sortBy]) {
      throw new Error('bad cursor');
    }
    if (parsed.sortDir !== 'asc' && parsed.sortDir !== 'desc') {
      throw new Error('bad sortDir');
    }
    return parsed;
  } catch {
    throw new ValidationError('Invalid pagination cursor');
  }
}

export function buildApplicationListQuery(
  filters: ApplicationListFilters,
  options: { unlimited?: boolean } = {}
): {
  sql: string;
  params: unknown[];
  sortBy: ApplicationSortBy;
  sortDir: SortDirection;
  limit: number;
} {
  const sortBy: ApplicationSortBy = filters.sortBy ?? 'received_at';
  const sortDir: SortDirection = filters.sortDir ?? 'desc';
  const limit = Math.min(100, Math.max(1, filters.limit ?? 25));

  const clauses: string[] = ['a.org_id = ?'];
  const params: unknown[] = [filters.orgId];

  if (filters.roundId) {
    clauses.push('a.round_id = ?');
    params.push(filters.roundId);
  }
  if (filters.state) {
    clauses.push('a.state = ?');
    params.push(filters.state);
  }
  if (filters.programme) {
    clauses.push('a.programme = ?');
    params.push(filters.programme);
  }
  if (filters.isLate !== undefined) {
    clauses.push('a.is_late = ?');
    params.push(filters.isLate ? 1 : 0);
  }
  if (filters.dateFrom) {
    clauses.push('a.received_at >= ?');
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    clauses.push('a.received_at <= ?');
    params.push(filters.dateTo);
  }
  if (filters.changedSince) {
    clauses.push('a.updated_at >= ?');
    params.push(filters.changedSince);
  }
  if (filters.reviewerId) {
    clauses.push(
      `EXISTS (SELECT 1 FROM reviews r WHERE r.org_id = a.org_id AND r.application_id = a.id AND r.reviewer_id = ? AND r.status IN ('claimed', 'submitted'))`
    );
    params.push(filters.reviewerId);
  }
  if (filters.excludeConflictedForUserId) {
    clauses.push(
      `AND (a.applicant_id IS NULL OR NOT EXISTS (SELECT 1 FROM conflicts_of_interest c WHERE c.org_id = a.org_id AND c.user_id = ? AND c.applicant_id = a.applicant_id))`.replace(
        /^AND /,
        ''
      )
    );
    params.push(filters.excludeConflictedForUserId);
  }
  if (filters.search) {
    const term = `%${filters.search.trim()}%`;
    clauses.push(
      '(a.id LIKE ? OR a.external_reference LIKE ? OR ap.name LIKE ? OR a.pdf_filename LIKE ?)'
    );
    params.push(term, term, term, term);
  }

  const sortMeta = SORT_COLUMN_MAP[sortBy];

  if (filters.cursor) {
    const cursor = decodeCursor(filters.cursor);
    if (cursor.sortBy !== sortBy || cursor.sortDir !== sortDir) {
      throw new ValidationError('Cursor does not match requested sort order');
    }

    const cursorVal =
      sortMeta.isDate && cursor.v !== null ? new Date(String(cursor.v)) : cursor.v;

    if (!sortMeta.nullable || cursorVal !== null) {
      if (sortDir === 'desc') {
        if (sortMeta.nullable) {
          clauses.push(
            `(${sortMeta.col} < ? OR (${sortMeta.col} = ? AND a.id < ?) OR ${sortMeta.col} IS NULL)`
          );
          params.push(cursorVal, cursorVal, cursor.id);
        } else {
          clauses.push(`(${sortMeta.col}, a.id) < (?, ?)`);
          params.push(cursorVal, cursor.id);
        }
      } else {
        if (sortMeta.nullable) {
          clauses.push(`(${sortMeta.col} > ? OR (${sortMeta.col} = ? AND a.id > ?))`);
          params.push(cursorVal, cursorVal, cursor.id);
        } else {
          clauses.push(`(${sortMeta.col}, a.id) > (?, ?)`);
          params.push(cursorVal, cursor.id);
        }
      }
    } else {
      // cursorVal === null on nullable column
      if (sortDir === 'desc') {
        clauses.push(`(${sortMeta.col} IS NULL AND a.id < ?)`);
        params.push(cursor.id);
      } else {
        clauses.push(`((${sortMeta.col} IS NULL AND a.id > ?) OR ${sortMeta.col} IS NOT NULL)`);
        params.push(cursor.id);
      }
    }
  }

  const dirSql = sortDir.toUpperCase();
  const limitSql = options.unlimited ? '' : `LIMIT ${limit + 1}`;

  const sql = `
    SELECT
      a.id,
      a.org_id,
      a.round_id,
      a.applicant_id,
      a.assigned_officer_id,
      a.state,
      a.processing_status,
      a.pdf_filename,
      a.external_reference,
      a.received_at,
      a.is_late,
      a.late_accepted_at,
      a.required_reviews,
      a.review_priority,
      a.final_score_hundredths,
      a.awarded_amount_minor,
      a.awarded_currency,
      a.payment_reference,
      a.programme,
      a.amount_requested_minor,
      a.amount_currency,
      a.version,
      a.created_at,
      a.updated_at,
      fr.name AS round_name,
      ap.name AS applicant_name,
      ap.type AS applicant_type
    FROM applications a
    LEFT JOIN funding_rounds fr ON fr.id = a.round_id AND fr.org_id = a.org_id
    LEFT JOIN applicants ap ON ap.id = a.applicant_id AND ap.org_id = a.org_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY ${sortMeta.col} ${dirSql}, a.id ${dirSql}
    ${limitSql}
  `.trim();

  return { sql, params, sortBy, sortDir, limit };
}

export function extractCursorValueFromRow(
  row: Record<string, unknown>,
  sortBy: ApplicationSortBy
): string | number | null {
  switch (sortBy) {
    case 'received_at': {
      const val = row.received_at;
      return val instanceof Date ? val.toISOString() : val ? String(val) : null;
    }
    case 'updated_at': {
      const val = row.updated_at;
      return val instanceof Date ? val.toISOString() : val ? String(val) : null;
    }
    case 'final_score':
      return row.final_score_hundredths !== null && row.final_score_hundredths !== undefined
        ? Number(row.final_score_hundredths)
        : null;
    case 'amount_requested':
      return row.amount_requested_minor !== null && row.amount_requested_minor !== undefined
        ? Number(row.amount_requested_minor)
        : null;
  }
}

/**
 * Slices an N+1 keyset query result and encodes next_cursor when another page exists.
 */
export function buildApplicationCursorPage<T extends Record<string, unknown>>(
  rows: T[],
  built: { sortBy: ApplicationSortBy; sortDir: SortDirection; limit: number }
): { items: T[]; nextCursor: string | null; hasMore: boolean } {
  const hasMore = rows.length > built.limit;
  const items = hasMore ? rows.slice(0, built.limit) : rows;
  const lastItem = items[items.length - 1];
  const nextCursor =
    hasMore && lastItem
      ? encodeCursor({
          sortBy: built.sortBy,
          sortDir: built.sortDir,
          v: extractCursorValueFromRow(lastItem, built.sortBy),
          id: String(lastItem.id),
        })
      : null;

  return { items, nextCursor, hasMore };
}
