import { z } from 'zod';
import { dateRangeQueryFields } from './common.js';

export const reportFilterSchema = z.object({
  round_id: z.string().min(1).optional(),
  ...dateRangeQueryFields,
});

export type ReportFilterQuery = z.infer<typeof reportFilterSchema>;
