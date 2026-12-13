import { z } from 'zod';

export const createConflictSchema = z.object({
  applicant_id: z.string().min(1),
  reason: z.string().max(1000).nullable().optional(),
  user_id: z.string().min(1).optional(),
});

export type CreateConflictInput = z.infer<typeof createConflictSchema>;
