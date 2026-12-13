import { z } from 'zod';
import { webhookEventSchema } from './common.js';

export const createWebhookSchema = z.object({
  url: z
    .string()
    .url()
    .refine(
      (u) => u.startsWith('http://') || u.startsWith('https://'),
      'URL must use http or https'
    ),
  secret: z.string().min(16).max(255).optional(),
  events: z.array(webhookEventSchema).min(1),
  enabled: z.boolean().default(true),
});

export const updateWebhookSchema = z.object({
  url: z.string().url().optional(),
  events: z.array(webhookEventSchema).min(1).optional(),
  enabled: z.boolean().optional(),
});

export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;
export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>;
