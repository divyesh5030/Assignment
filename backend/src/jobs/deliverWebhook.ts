import type { DbExecutor } from '../db.js';
import { deliverWebhookEvent } from '../services/webhookSender.js';

export interface WebhookJobData {
  orgId: string;
  event: string;
  data: Record<string, unknown>;
  deliveryIdsByWebhook?: Record<string, string>;
}

export async function processDeliverWebhookJob(
  db: DbExecutor,
  jobData: WebhookJobData
): Promise<void> {
  if (!jobData.deliveryIdsByWebhook) {
    jobData.deliveryIdsByWebhook = {};
  }
  await deliverWebhookEvent({
    db,
    orgId: jobData.orgId,
    event: jobData.event,
    data: jobData.data,
    deliveryIdsByWebhook: jobData.deliveryIdsByWebhook,
  });
}
