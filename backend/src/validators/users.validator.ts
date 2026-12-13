import { z } from 'zod';
import { timezoneSchema, userRoleSchema } from './common.js';

export const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(255),
  role: userRoleSchema,
  timezone: timezoneSchema.default('Europe/London'),
});

export const updateUserSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  role: userRoleSchema.optional(),
  timezone: timezoneSchema.optional(),
  active: z.boolean().optional(),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
