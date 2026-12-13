import { z } from 'zod';
import {
  currencySchema,
  dateYmdSchema,
  decimalMoneySchema,
  timeHHMMSchema,
} from './common.js';

export const createRoundSchema = z
  .object({
    name: z.string().min(1).max(255),
    budget_minor: z.number().int().nonnegative().optional(),
    budget: decimalMoneySchema.optional(),
    currency: currencySchema.optional(),
    closing_date: dateYmdSchema,
    closing_time: timeHHMMSchema.optional(),
  })
  .refine((d) => d.budget_minor !== undefined || d.budget !== undefined, {
    message: 'Either budget_minor or budget is required',
  });

export const updateRoundSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  budget_minor: z.number().int().nonnegative().optional(),
  budget: decimalMoneySchema.optional(),
  currency: currencySchema.optional(),
  closing_date: dateYmdSchema.optional(),
  closing_time: timeHHMMSchema.optional(),
});

export type CreateRoundInput = z.infer<typeof createRoundSchema>;
export type UpdateRoundInput = z.infer<typeof updateRoundSchema>;
