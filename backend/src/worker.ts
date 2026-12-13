import { Worker } from 'bullmq';
import { getConfig } from './config.js';
import { closePool, getPool } from './db.js';
import { processDeliverWebhookJob, type WebhookJobData } from './jobs/deliverWebhook.js';
import { processExportCsvJob } from './jobs/exportCsv.js';
import { processExtractApplicationJob } from './jobs/extractApplication.js';
import { QUEUE_NAMES } from './jobs/queue.js';
import { processSendEmailJob } from './jobs/sendEmail.js';
import { closeRedis, createRedisConnection, getRedis } from './redis.js';
import type { EmailJobPayload } from './services/notifications.js';
import { createRedisRealtimePublisher } from './services/realtime.js';
import { defaultStorageService } from './storage.js';

async function main(): Promise<void> {
  const cfg = getConfig();
  const redis = getRedis();
  await redis.ping();

  const db = getPool();
  const realtime = createRedisRealtimePublisher(redis);

  const extractWorker = new Worker<{ orgId: string; applicationId: string }>(
    QUEUE_NAMES.extractApplication,
    async (job) => {
      await processExtractApplicationJob({
        db,
        storage: defaultStorageService,
        realtime,
        orgId: job.data.orgId,
        applicationId: job.data.applicationId,
      });
    },
    { connection: createRedisConnection(true), concurrency: 4 }
  );

  const emailWorker = new Worker<EmailJobPayload>(
    QUEUE_NAMES.sendEmail,
    async (job) => {
      await processSendEmailJob(job.data);
    },
    { connection: createRedisConnection(true), concurrency: 4 }
  );

  const webhookWorker = new Worker<WebhookJobData>(
    QUEUE_NAMES.deliverWebhook,
    async (job) => {
      await processDeliverWebhookJob(db, job.data);
    },
    { connection: createRedisConnection(true), concurrency: 4 }
  );

  const exportWorker = new Worker<{
    orgId: string;
    exportId: string;
    filters: Record<string, unknown>;
  }>(
    QUEUE_NAMES.exportCsv,
    async (job) => {
      await processExportCsvJob({
        db,
        storage: defaultStorageService,
        realtime,
        orgId: job.data.orgId,
        exportId: job.data.exportId,
        filters: job.data.filters,
      });
    },
    { connection: createRedisConnection(true), concurrency: 2 }
  );

  for (const [name, w] of [
    ['extract', extractWorker],
    ['email', emailWorker],
    ['webhook', webhookWorker],
    ['export', exportWorker],
  ] as const) {
    w.on('failed', (job, err) => {
      console.error(`[worker:${name}] Job ${job?.id} failed:`, err);
    });
  }

  console.log(`[${cfg.INSTANCE_ID}] Worker started (extract + email + webhook + export queues active)`);

  const heartbeat = setInterval(async () => {
    try {
      await redis.set('heron:worker:heartbeat', new Date().toISOString(), 'EX', 30);
    } catch (err) {
      console.error('[worker] heartbeat failed:', err);
    }
  }, 10_000);

  const shutdown = async (signal: string) => {
    console.log(`[worker] Received ${signal}, shutting down...`);
    clearInterval(heartbeat);
    await Promise.allSettled([
      extractWorker.close(),
      emailWorker.close(),
      webhookWorker.close(),
      exportWorker.close(),
      closePool(),
      closeRedis(),
    ]);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal worker startup error:', err);
  process.exit(1);
});
