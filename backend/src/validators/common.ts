import { z } from 'zod';
import { isValidIbanFormat, normalizeIban } from '../services/crypto.js';
import { isValidTimezone } from '../utils/dates.js';

export const USER_ROLES = ['Officer', 'Reviewer', 'Admin'] as const;

export const APPLICANT_TYPES = [
  'Charity',
  'Social enterprise',
  'Community group',
  'School',
] as const;

export const APPLICATION_STATES = [
  'Submitted',
  'Eligibility',
  'In review',
  'Scored',
  'Awarded',
  'Declined',
  'Disbursed',
] as const;

export const PROGRAMMES = [
  'Education',
  'Health',
  'Environment',
  'Arts and culture',
  'Community',
  'Other',
] as const;

export const REVIEW_PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'] as const;

export const REVIEWER_GROUP_TYPES = ['all_reviewers', 'all_admins', 'named_users'] as const;

export const WEBHOOK_EVENTS = [
  'application.status_changed',
  'application.awarded',
  'application.disbursed',
] as const;

export const SORT_BY_FIELDS = ['received_at', 'final_score', 'amount_requested', 'updated_at'] as const;
export const SORT_DIRECTIONS = ['asc', 'desc'] as const;

export const userRoleSchema = z.enum(USER_ROLES);
export const applicantTypeSchema = z.enum(APPLICANT_TYPES);
export const applicationStateSchema = z.enum(APPLICATION_STATES);
export const programmeSchema = z.enum(PROGRAMMES);
export const prioritySchema = z.enum(REVIEW_PRIORITIES);
export const reviewerGroupTypeSchema = z.enum(REVIEWER_GROUP_TYPES);
export const webhookEventSchema = z.enum(WEBHOOK_EVENTS);
export const sortBySchema = z.enum(SORT_BY_FIELDS);
export const sortDirSchema = z.enum(SORT_DIRECTIONS);

export const timezoneSchema = z.string().refine(isValidTimezone, 'Invalid IANA timezone');

export const currencySchema = z
  .string()
  .regex(/^[A-Za-z]{3}$/, 'Currency must be a 3-letter ISO code')
  .transform((s) => s.toUpperCase());

export const dateYmdSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

export const timeHHMMSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be HH:MM (24h)');

export const decimalMoneySchema = z.union([
  z.number().nonnegative(),
  z.string().regex(/^\d+(\.\d{1,2})?$/),
]);

export const positiveDecimalMoneySchema = z.union([
  z.number().positive(),
  z.string().regex(/^\d+(\.\d{1,2})?$/),
]);

export const ibanInputSchema = z
  .string()
  .min(1)
  .transform((val) => normalizeIban(val))
  .refine(isValidIbanFormat, 'Invalid IBAN format');

export const positiveVersionSchema = z.number().int().positive();

export const dateRangeQueryFields = {
  date_from: z.string().optional(),
  date_to: z.string().optional(),
};
