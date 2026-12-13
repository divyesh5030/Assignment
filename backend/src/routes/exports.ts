import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { getConfig } from '../config.js';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware } from '../middleware/auth.js';
import { asyncHandler, NotFoundError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { StorageService } from '../storage.js';
import { newId } from '../utils/id.js';

const createExportSchema = z.object({
  round_id: z.string().min(1).optional(),
  state: z
    .enum(['Submitted', 'Eligibility', 'In review', 'Scored', 'Awarded', 'Declined', 'Disbursed'])
    .optional(),
  programme: z
    .enum(['Education', 'Health', 'Environment', 'Arts and culture', 'Community', 'Other'])
    .optional(),
  reviewer_id: z.string().min(1).optional(),
  is_late: z.boolean().optional(),
  date_from: z.string().optional(),
  date_to: z.string().optional(),
  search: z.string().max(128).optional(),
  sort_by: z.enum(['received_at', 'final_score', 'amount_requested', 'updated_at']).optional(),
  sort_dir: z.enum(['asc', 'desc']).optional(),
});

export function createExportsRouter(
  dbExecutor: DbExecutor,
  storage: StorageService,
  enqueuer: JobEnqueuer
): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const exportsList = await req.tenantDb!.findMany<RowDataPacket>('csv_exports', {}, {
        orderBy: 'created_at DESC',
        limit: 50,
      });
      res.status(200).json({ exports: exportsList });
    })
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const parsed = createExportSchema.parse(req.body ?? {});
      const tenantDb = req.tenantDb!;
      const id = newId();

      const filters: Record<string, unknown> = { ...parsed };
      if (req.authUser!.role === 'Reviewer') {
        filters.exclude_conflicted_user_id = req.authUser!.id;
      }

      await tenantDb.insert('csv_exports', {
        id,
        requested_by: req.authUser!.id,
        filters_json: JSON.stringify(filters),
        status: 'queued',
        row_count: 0,
        s3_key: null,
        error_message: null,
        completed_at: null,
      });

      await enqueuer.enqueueCsvExport({
        orgId: tenantDb.orgId,
        exportId: id,
        filters,
      });

      const created = await tenantDb.findOne<RowDataPacket>('csv_exports', { id });
      res.status(202).json({ export: created });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const row = await req.tenantDb!.findOne<RowDataPacket>('csv_exports', { id });
      if (!row) {
        throw new NotFoundError('Export not found');
      }

      let downloadUrl: string | null = null;
      if (row.status === 'done' && row.s3_key) {
        const cfg = getConfig();
        downloadUrl = await storage.getPresignedDownloadUrl(
          String(row.s3_key),
          cfg.CSV_EXPORT_EXPIRES_SECONDS,
          `applications-export-${id}.csv`
        );
      }

      res.status(200).json({
        export: row,
        download_url: downloadUrl,
      });
    })
  );

  return router;
}
