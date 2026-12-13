import { z } from 'zod';
import { currencySchema, timeHHMMSchema, timezoneSchema } from './common.js';

export const updateSettingsSchema = z
  .object({
    timezone: timezoneSchema.optional(),
    currency: currencySchema.optional(),
    default_closing_time: timeHHMMSchema.optional(),
  })
  .refine(
    (d) => d.timezone !== undefined || d.currency !== undefined || d.default_closing_time !== undefined,
    { message: 'Provide at least one setting field to update' }
  );

export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;
