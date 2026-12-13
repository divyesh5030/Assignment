import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';

const auditQuerySchema = z.object({
  entity_type: z.string().max(64).optional(),
  entity_id: z.string().max(64).optional(),
  action: z.string().max(64).optional(),
  actor_user_id: z.string().max(64).optional(),
  api_key_id: z.string().max(64).optional(),
  date_from: z.string().optional(),
  date_to: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export function createAuditRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = auditQuerySchema.parse(req.query);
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
      if (parsed.date_from) {
        const d = new Date(parsed.date_from);
        if (Number.isNaN(d.getTime())) throw new ValidationError('Invalid date_from');
        clauses.push('al.created_at >= ?');
        params.push(d);
      }
      if (parsed.date_to) {
        const d = new Date(parsed.date_to);
        if (Number.isNaN(d.getTime())) throw new ValidationError('Invalid date_to');
        clauses.push('al.created_at <= ?');
        params.push(d);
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
    })
  );

  return router;
}
