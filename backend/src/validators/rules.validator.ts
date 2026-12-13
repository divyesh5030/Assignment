import { z } from 'zod';
import { prioritySchema, reviewerGroupTypeSchema } from './common.js';

export const conditionSchema = z.object({
  field: z.enum(['amount', 'programme', 'applicant_type', 'applicant']),
  operator: z.enum(['equals', 'not_equals', 'greater_than', 'less_than', 'is_one_of']),
  value: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]),
});

export const createRuleSchema = z
  .object({
    name: z.string().min(1).max(255),
    enabled: z.boolean().default(true),
    combine_operator: z.enum(['AND', 'OR']).default('AND'),
    conditions: z.array(conditionSchema),
    outcome_type: z.enum(['review', 'decline']),
    review_count: z.number().int().min(1).max(4).nullable().optional(),
    reviewer_group_type: reviewerGroupTypeSchema.nullable().optional(),
    named_user_ids: z.array(z.string().min(1)).nullable().optional(),
    priority: prioritySchema.nullable().optional(),
    decline_reason: z.string().min(1).max(1000).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.outcome_type === 'review') {
      if (!val.review_count) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'review_count (1-4) is required when outcome_type is review',
        });
      }
      if (!val.reviewer_group_type) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'reviewer_group_type is required when outcome_type is review',
        });
      }
      if (
        val.reviewer_group_type === 'named_users' &&
        (!val.named_user_ids || val.named_user_ids.length === 0)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'named_user_ids must be non-empty when reviewer_group_type is named_users',
        });
      }
    } else if (!val.decline_reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'decline_reason is required when outcome_type is decline',
      });
    }
  });

export const updateRuleSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  enabled: z.boolean().optional(),
  combine_operator: z.enum(['AND', 'OR']).optional(),
  conditions: z.array(conditionSchema).optional(),
  outcome_type: z.enum(['review', 'decline']).optional(),
  review_count: z.number().int().min(1).max(4).nullable().optional(),
  reviewer_group_type: reviewerGroupTypeSchema.nullable().optional(),
  named_user_ids: z.array(z.string().min(1)).nullable().optional(),
  priority: prioritySchema.nullable().optional(),
  decline_reason: z.string().max(1000).nullable().optional(),
});

export const reorderRulesSchema = z.object({
  rule_ids: z.array(z.string().min(1)).min(1),
});

export type CreateRuleInput = z.infer<typeof createRuleSchema>;
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>;
export type ReorderRulesInput = z.infer<typeof reorderRulesSchema>;
