import { z } from 'zod';
import {
  applicationStateSchema,
  dateRangeQueryFields,
  programmeSchema,
  sortBySchema,
  sortDirSchema,
} from './common.js';

export const createExportSchema = z.object({
  round_id: z.string().min(1).optional(),
  state: applicationStateSchema.optional(),
  programme: programmeSchema.optional(),
  reviewer_id: z.string().min(1).optional(),
  is_late: z.boolean().optional(),
  ...dateRangeQueryFields,
  search: z.string().max(128).optional(),
  sort_by: sortBySchema.optional(),
  sort_dir: sortDirSchema.optional(),
});

export type CreateExportInput = z.infer<typeof createExportSchema>;
