import { z } from 'zod';

export const createApiKeySchema = z.object({
  name: z.string().min(1).max(255),
  scope: z.enum(['read', 'write']).default('read'),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;
