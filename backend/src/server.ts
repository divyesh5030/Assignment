import { createApp } from './app.js';
import { getConfig } from './config.js';
import { closePool } from './db.js';
import { bullMqEnqueuer, closeQueues } from './jobs/queue.js';
import { closeRedis } from './redis.js';
import { runMigrations } from './scripts/migrate.js';
import { createRedisRealtimePublisher } from './services/realtime.js';

async function main(): Promise<void> {
  const cfg = getConfig();
  console.log(`[${cfg.INSTANCE_ID}] Running database migrations...`);
  const applied = await runMigrations();
  console.log(
    `[${cfg.INSTANCE_ID}] Migrations ready (${applied.length > 0 ? `applied: ${applied.join(', ')}` : 'no pending migrations'})`
  );

  const app = createApp({
    enqueuer: bullMqEnqueuer,
    realtime: createRedisRealtimePublisher(),
  });
  const server = app.listen(cfg.PORT, () => {
    console.log(`[${cfg.INSTANCE_ID}] API server listening on port ${cfg.PORT}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[${cfg.INSTANCE_ID}] Received ${signal}, shutting down...`);
    server.close(async () => {
      await Promise.allSettled([closeQueues(), closePool(), closeRedis()]);
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
