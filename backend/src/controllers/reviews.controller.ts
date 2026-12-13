import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getValidatedBody } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { reassignPendingReview, submitReview } from '../services/reviewAssign.js';
import { parseJsonColumn } from '../utils/dbHelpers.js';
import type { ReassignReviewInput, SubmitReviewInput } from '../validators/reviews.validator.js';

/**
 * Controller for reviewer queues, score submission, and admin review reassignment.
 */
export function createReviewsController(enqueuer: JobEnqueuer, realtime: RealtimePublisher) {
  return {
    listMine: async (req: Request, res: Response): Promise<void> => {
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
          const ids = parseJsonColumn<string[]>(row.eligible_user_ids_json, []);
          return ids.includes(user.id);
        }
        return false;
      });

      res.status(200).json({ assigned: myAssigned, claimable });
    },

    submit: async (req: Request, res: Response): Promise<void> => {
      const reviewId = String(req.params.reviewId);
      const parsed = getValidatedBody<SubmitReviewInput>(req);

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
    },

    reassign: async (req: Request, res: Response): Promise<void> => {
      const reviewId = String(req.params.reviewId);
      const parsed = getValidatedBody<ReassignReviewInput>(req);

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
    },
  };
}
