import { z } from 'zod';

export const submitReviewSchema = z.object({
  impact: z.number().int().min(0).max(10),
  feasibility: z.number().int().min(0).max(10),
  value_for_money: z.number().int().min(0).max(10),
  comments: z.string().max(4000).nullable().optional(),
});

export const reassignReviewSchema = z.object({
  reviewer_id: z.string().min(1),
});

export type SubmitReviewInput = z.infer<typeof submitReviewSchema>;
export type ReassignReviewInput = z.infer<typeof reassignReviewSchema>;
