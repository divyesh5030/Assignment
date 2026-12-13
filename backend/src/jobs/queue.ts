import { Queue } from 'bullmq';
import { createRedisConnection } from '../redis.js';
import type { EmailJobPayload, JobEnqueuer } from '../services/notifications.js';

export const QUEUE_NAMES = {
  extractApplication: 'extract-application',
  sendEmail: 'send-email',
  deliverWebhook: 'deliver-webhook',
  exportCsv: 'export-csv',
} as const;

let queues: {
  extractApplication: Queue;
  sendEmail: Queue;
  deliverWebhook: Queue;
  exportCsv: Queue;
} | null = null;

function getQueues() {
  if (!queues) {
    const connection = createRedisConnection(true);
    queues = {
      extractApplication: new Queue(QUEUE_NAMES.extractApplication, { connection }),
      sendEmail: new Queue(QUEUE_NAMES.sendEmail, { connection }),
      deliverWebhook: new Queue(QUEUE_NAMES.deliverWebhook, { connection }),
      exportCsv: new Queue(QUEUE_NAMES.exportCsv, { connection }),
    };
  }
  return queues;
}

export const bullMqEnqueuer: JobEnqueuer = {
  async enqueueExtractApplication(payload) {
    await getQueues().extractApplication.add('extract', payload, {
      attempts: 2,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 500,
      removeOnFail: 500,
    });
  },
  async enqueueEmail(payload: EmailJobPayload) {
    await getQueues().sendEmail.add('email', payload, {
      attempts: 4,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 500,
    });
  },
  async enqueueWebhookDelivery(payload) {
    await getQueues().deliverWebhook.add('webhook', payload, {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 500,
    });
  },
  async enqueueCsvExport(payload) {
    await getQueues().exportCsv.add('csv', payload, {
      attempts: 2,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: 200,
      removeOnFail: 200,
    });
  },
};

export async function closeQueues(): Promise<void> {
  if (!queues) return;
  await Promise.allSettled([
    queues.extractApplication.close(),
    queues.sendEmail.close(),
    queues.deliverWebhook.close(),
    queues.exportCsv.close(),
  ]);
  queues = null;
}
