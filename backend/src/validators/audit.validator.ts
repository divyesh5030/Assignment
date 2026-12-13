import { z } from 'zod';
import { dateRangeQueryFields } from './common.js';

export const auditQuerySchema = z.object({
  entity_type: z.string().max(64).optional(),
  entity_id: z.string().max(64).optional(),
  action: z.string().max(64).optional(),
  actor_user_id: z.string().max(64).optional(),
  api_key_id: z.string().max(64).optional(),
  ...dateRangeQueryFields,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export type AuditQuery = z.infer<typeof auditQuerySchema>;
