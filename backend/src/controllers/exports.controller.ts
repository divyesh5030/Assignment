import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getConfig } from '../config.js';
import { getValidatedBody } from '../middleware/validate.js';
import type { JobEnqueuer } from '../services/notifications.js';
import type { StorageService } from '../storage.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import type { CreateExportInput } from '../validators/exports.validator.js';

/**
 * Controller for asynchronous filtered CSV export jobs and presigned download links.
 */
export function createExportsController(storage: StorageService, enqueuer: JobEnqueuer) {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const exportsList = await req.tenantDb!.findMany<RowDataPacket>('csv_exports', {}, {
        orderBy: 'created_at DESC',
        limit: 50,
      });
      res.status(200).json({ exports: exportsList });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateExportInput>(req);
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
    },

    getById: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const row = await findTenantRowOrThrow(req.tenantDb!, 'csv_exports', { id }, 'Export');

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
    },
  };
}
