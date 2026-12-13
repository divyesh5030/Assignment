import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { ForbiddenError } from '../middleware/errors.js';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { RealtimePublisher } from '../services/realtime.js';
import { declareConflictAndVoidReviews } from '../services/reviewAssign.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import type { CreateConflictInput } from '../validators/conflicts.validator.js';

/**
 * Controller for declaring and removing conflicts of interest.
 */
export function createConflictsController(enqueuer: JobEnqueuer, realtime: RealtimePublisher) {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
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
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateConflictInput>(req);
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
    },

    remove: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const conflict = await findTenantRowOrThrow(
          tx,
          'conflicts_of_interest',
          { id },
          'Conflict'
        );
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
    },
  };
}
