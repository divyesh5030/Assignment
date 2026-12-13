import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import {
  reassignPendingReview,
  submitReview,
} from '../services/reviewAssign.js';

const submitReviewSchema = z.object({
  impact: z.number().int().min(0).max(10),
  feasibility: z.number().int().min(0).max(10),
  value_for_money: z.number().int().min(0).max(10),
  comments: z.string().max(4000).nullable().optional(),
});

const reassignSchema = z.object({
  reviewer_id: z.string().min(1),
});

export function createReviewsRouter(
  dbExecutor: DbExecutor,
  enqueuer: JobEnqueuer,
  realtime: RealtimePublisher
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  // My reviews queue (claimed/submitted by caller + claimable open places in org excluding conflicts/own sent apps)
  router.get(
    '/mine',
    asyncHandler(async (req, res) => {
      const tenantDb = req.tenantDb!;
      const user = req.authUser!;

      const myAssigned = await tenantDb.query<RowDataPacket[]>(
        `SELECT r.*, a.state AS application_state, a.round_id, a.programme, a.amount_requested_minor,
                a.amount_currency, a.is_late, a.received_at, a.applicant_id
         FROM reviews r
         JOIN applications a ON a.id = r.application_id AND a.org_id = r.org_id
         WHERE r.org_id = ? AND r.reviewer_id = ? AND r.status IN ('claimed', 'submitted')
         ORDER BY r.claimed_at DESC`,
        [tenantDb.orgId, user.id]
      );

      const openCandidates = await tenantDb.query<RowDataPacket[]>(
        `SELECT r.*, a.state AS application_state, a.round_id, a.programme, a.amount_requested_minor,
                a.amount_currency, a.is_late, a.received_at, a.applicant_id, a.sent_to_review_by
         FROM reviews r
         JOIN applications a ON a.id = r.application_id AND a.org_id = r.org_id
         WHERE r.org_id = ?
           AND r.status = 'open'
           AND a.state = 'In review'
           AND (a.sent_to_review_by IS NULL OR a.sent_to_review_by != ?)
           AND NOT EXISTS (
             SELECT 1 FROM conflicts_of_interest c
             WHERE c.org_id = r.org_id AND c.user_id = ? AND c.applicant_id = a.applicant_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM reviews r2
             WHERE r2.org_id = r.org_id AND r2.application_id = r.application_id
               AND r2.reviewer_id = ? AND r2.status IN ('claimed', 'submitted')
           )
         ORDER BY FIELD(r.priority, 'Urgent', 'High', 'Normal', 'Low'), a.received_at ASC
         LIMIT 100`,
        [tenantDb.orgId, user.id, user.id, user.id]
      );

      const claimable = openCandidates.filter((row) => {
        const g = row.eligible_group_type;
        if (g === 'all_reviewers') return user.role === 'Reviewer';
        if (g === 'all_admins') return user.role === 'Admin';
        if (g === 'named_users') {
          const ids = Array.isArray(row.eligible_user_ids_json)
            ? row.eligible_user_ids_json
            : typeof row.eligible_user_ids_json === 'string'
            ? JSON.parse(row.eligible_user_ids_json)
            : [];
          return ids.includes(user.id);
        }
        return false;
      });

      res.status(200).json({ assigned: myAssigned, claimable });
    })
  );

  router.post(
    '/:reviewId/submit',
    asyncHandler(async (req, res) => {
      const reviewId = String(req.params.reviewId);
      const parsed = submitReviewSchema.parse(req.body);

      const result = await req.tenantDb!.transaction((tx) =>
        submitReview({
          tx,
          enqueuer,
          realtime,
          reviewId,
          user: req.authUser!,
          impact: parsed.impact,
          feasibility: parsed.feasibility,
          valueForMoney: parsed.value_for_money,
          comments: parsed.comments,
        })
      );

      res.status(200).json(result);
    })
  );

  router.post(
    '/:reviewId/reassign',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const reviewId = String(req.params.reviewId);
      const parsed = reassignSchema.parse(req.body);

      const review = await req.tenantDb!.transaction((tx) =>
        reassignPendingReview({
          tx,
          enqueuer,
          realtime,
          reviewId,
          targetUserId: parsed.reviewer_id,
          actorUserId: req.authUser!.id,
        })
      );

      res.status(200).json({ review });
    })
  );

  return router;
}
