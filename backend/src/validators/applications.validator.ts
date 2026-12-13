import { z } from 'zod';
import { APPLICATION_FIELD_NAMES } from '../jobs/extractApplication.js';
import {
  applicationStateSchema,
  currencySchema,
  dateRangeQueryFields,
  positiveDecimalMoneySchema,
  positiveVersionSchema,
  programmeSchema,
  sortBySchema,
  sortDirSchema,
} from './common.js';

export const uploadApplicationSchema = z.object({
  round_id: z.string().min(1),
  applicant_id: z.string().min(1).optional(),
  external_reference: z.string().max(128).optional(),
});

export const versionOnlySchema = z.object({
  version: positiveVersionSchema,
});

export const assignOfficerSchema = z.object({
  officer_id: z.string().min(1),
  version: positiveVersionSchema,
});

export const linkApplicantSchema = z.object({
  applicant_id: z.string().min(1).nullable(),
  version: positiveVersionSchema,
});

export const reasonSchema = z.object({
  reason: z.string().min(1).max(2000),
  version: positiveVersionSchema,
});

export const awardApplicationSchema = z
  .object({
    amount_minor: z.number().int().positive().optional(),
    amount: positiveDecimalMoneySchema.optional(),
    version: positiveVersionSchema,
  })
  .refine((d) => d.amount_minor !== undefined || d.amount !== undefined, {
    message: 'amount_minor or amount is required',
  });

export const disburseApplicationSchema = z.object({
  payment_reference: z.string().min(1).max(255),
  version: positiveVersionSchema,
});

export const correctValuesSchema = z.object({
  version: positiveVersionSchema,
  values: z
    .array(
      z.object({
        field_name: z.enum(APPLICATION_FIELD_NAMES),
        corrected_value: z.string().max(1000).nullable(),
        corrected_currency: currencySchema.nullable().optional(),
      })
    )
    .min(1),
});

export const listApplicationsQuerySchema = z.object({
  round_id: z.string().min(1).optional(),
  state: applicationStateSchema.optional(),
  programme: programmeSchema.optional(),
  reviewer_id: z.string().min(1).optional(),
  is_late: z.enum(['true', 'false']).optional(),
  ...dateRangeQueryFields,
  search: z.string().max(128).optional(),
  sort_by: sortBySchema.optional(),
  sort_dir: sortDirSchema.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type UploadApplicationInput = z.infer<typeof uploadApplicationSchema>;
export type VersionOnlyInput = z.infer<typeof versionOnlySchema>;
export type AssignOfficerInput = z.infer<typeof assignOfficerSchema>;
export type LinkApplicantInput = z.infer<typeof linkApplicantSchema>;
export type ReasonInput = z.infer<typeof reasonSchema>;
export type AwardApplicationInput = z.infer<typeof awardApplicationSchema>;
export type DisburseApplicationInput = z.infer<typeof disburseApplicationSchema>;
export type CorrectValuesInput = z.infer<typeof correctValuesSchema>;
export type ListApplicationsQuery = z.infer<typeof listApplicationsQuerySchema>;
