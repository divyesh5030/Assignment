import { z } from 'zod';
import { applicantTypeSchema, ibanInputSchema } from './common.js';

export const createApplicantSchema = z.object({
  name: z.string().min(1).max(255),
  type: applicantTypeSchema,
  charity_number: z.string().max(64).nullable().optional(),
  iban: ibanInputSchema.nullable().optional(),
});

export const updateApplicantSchema = z
  .object({
    name: z.string().min(1).max(255).optional(),
    type: applicantTypeSchema.optional(),
    charity_number: z.string().max(64).nullable().optional(),
    iban: ibanInputSchema.nullable().optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.type !== undefined ||
      d.charity_number !== undefined ||
      d.iban !== undefined,
    { message: 'Provide at least one field to update' }
  );

export type CreateApplicantInput = z.infer<typeof createApplicantSchema>;
export type UpdateApplicantInput = z.infer<typeof updateApplicantSchema>;
