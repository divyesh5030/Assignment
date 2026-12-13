import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { ValidationError } from '../middleware/errors.js';
import { getValidatedQuery } from '../middleware/validate.js';
import { parseOptionalTimestamp } from '../utils/dates.js';
import type { AuditQuery } from '../validators/audit.validator.js';

/**
 * Controller for Admin keyset-paginated audit log inspection.
 */
export function createAuditController() {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedQuery<AuditQuery>(req);
      const limit = parsed.limit ?? 50;
      const tenantDb = req.tenantDb!;

      const clauses: string[] = ['al.org_id = ?'];
      const params: unknown[] = [tenantDb.orgId];

      if (parsed.entity_type) {
        clauses.push('al.entity_type = ?');
        params.push(parsed.entity_type);
      }
      if (parsed.entity_id) {
        clauses.push('al.entity_id = ?');
        params.push(parsed.entity_id);
      }
      if (parsed.action) {
        clauses.push('al.action = ?');
        params.push(parsed.action);
      }
      if (parsed.actor_user_id) {
        clauses.push('al.actor_user_id = ?');
        params.push(parsed.actor_user_id);
      }
      if (parsed.api_key_id) {
        clauses.push('al.api_key_id = ?');
        params.push(parsed.api_key_id);
      }
      const dateFrom = parseOptionalTimestamp(parsed.date_from, 'date_from');
      if (dateFrom) {
        clauses.push('al.created_at >= ?');
        params.push(dateFrom);
      }
      const dateTo = parseOptionalTimestamp(parsed.date_to, 'date_to');
      if (dateTo) {
        clauses.push('al.created_at <= ?');
        params.push(dateTo);
      }
      if (parsed.cursor) {
        try {
          const decoded = JSON.parse(
            Buffer.from(parsed.cursor, 'base64url').toString('utf8')
          ) as { created_at: string; id: string };
          clauses.push('(al.created_at, al.id) < (?, ?)');
          params.push(new Date(decoded.created_at), decoded.id);
        } catch {
          throw new ValidationError('Invalid audit cursor');
        }
      }

      const rows = await tenantDb.query<RowDataPacket[]>(
        `SELECT
           al.*,
           u.name AS actor_name,
           u.email AS actor_email,
           ak.name AS api_key_name,
           ak.key_prefix AS api_key_prefix
         FROM audit_logs al
         LEFT JOIN users u ON u.id = al.actor_user_id AND u.org_id = al.org_id
         LEFT JOIN api_keys ak ON ak.id = al.api_key_id AND ak.org_id = al.org_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY al.created_at DESC, al.id DESC
         LIMIT ${limit + 1}`,
        params
      );

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const last = items[items.length - 1];
      const nextCursor =
        hasMore && last
          ? Buffer.from(
              JSON.stringify({
                created_at:
                  last.created_at instanceof Date
                    ? last.created_at.toISOString()
                    : String(last.created_at),
                id: String(last.id),
              }),
              'utf8'
            ).toString('base64url')
          : null;

      res.status(200).json({
        audit_logs: items,
        next_cursor: nextCursor,
        has_more: hasMore,
      });
    },
  };
}
