import { z } from 'zod';
import { applicationStateSchema } from './common.js';
export {
  uploadApplicationSchema as publicUploadSchema,
  type UploadApplicationInput as PublicUploadInput,
} from './applications.validator.js';

export const publicListQuerySchema = z.object({
  round_id: z.string().min(1).optional(),
  state: applicationStateSchema.optional(),
  changed_since: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const publicPaymentSchema = z.object({
  payment_reference: z.string().min(1).max(255),
});

export type PublicListQuery = z.infer<typeof publicListQuerySchema>;
export type PublicPaymentInput = z.infer<typeof publicPaymentSchema>;
