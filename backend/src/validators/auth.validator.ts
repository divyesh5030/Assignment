import { z } from 'zod';
import { timezoneSchema } from './common.js';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const updateMeSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    timezone: timezoneSchema.optional(),
  })
  .refine((d) => d.name !== undefined || d.timezone !== undefined, {
    message: 'Provide at least one field to update',
  });

export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateMeInput = z.infer<typeof updateMeSchema>;
