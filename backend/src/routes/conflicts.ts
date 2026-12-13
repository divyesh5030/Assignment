import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { asyncHandler, ForbiddenError, NotFoundError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { declareConflictAndVoidReviews } from '../services/reviewAssign.js';

const createConflictSchema = z.object({
  applicant_id: z.string().min(1),
  reason: z.string().max(1000).nullable().optional(),
  user_id: z.string().min(1).optional(),
});

export function createConflictsRouter(
  dbExecutor: DbExecutor,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const tenantDb = req.tenantDb!;
      const targetUserId =
        req.authUser!.role === 'Admin' && typeof req.query.user_id === 'string'
          ? req.query.user_id
          : req.authUser!.id;

      const rows = await tenantDb.query<RowDataPacket[]>(
        `SELECT c.*, ap.name AS applicant_name, ap.type AS applicant_type
         FROM conflicts_of_interest c
         JOIN applicants ap ON ap.id = c.applicant_id AND ap.org_id = c.org_id
         WHERE c.org_id = ? AND c.user_id = ?
         ORDER BY c.created_at DESC`,
        [tenantDb.orgId, targetUserId]
      );
      res.status(200).json({ conflicts: rows });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = createConflictSchema.parse(req.body);
      const targetUserId = parsed.user_id ?? req.authUser!.id;
      if (targetUserId !== req.authUser!.id && req.authUser!.role !== 'Admin') {
        throw new ForbiddenError('Only Admins can declare conflicts on behalf of another user');
      }

      const result = await req.tenantDb!.transaction((tx) =>
        declareConflictAndVoidReviews({
          tx,
          enqueuer,
          realtime,
          userId: targetUserId,
          applicantId: parsed.applicant_id,
          reason: parsed.reason,
          actorUserId: req.authUser!.id,
        })
      );

      res.status(201).json(result);
    })
  );

  router.delete(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const conflict = await tx.findOne<RowDataPacket>('conflicts_of_interest', { id });
        if (!conflict) {
          throw new NotFoundError('Conflict not found');
        }
        if (conflict.user_id !== req.authUser!.id && req.authUser!.role !== 'Admin') {
          throw new ForbiddenError('Cannot remove another user’s conflict declaration');
        }
        await tx.deleteById('conflicts_of_interest', id);
        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'conflict_of_interest',
          entityId: id,
          action: 'conflict.removed',
          before: { user_id: conflict.user_id, applicant_id: conflict.applicant_id },
          after: null,
        });
      });

      res.status(200).json({ ok: true });
    })
  );

  return router;
}
