import { getConfig } from './config.js';
import { closePool } from './db.js';
import { closeRedis, getRedis } from './redis.js';

async function main(): Promise<void> {
  const cfg = getConfig();
  const redis = getRedis();
  await redis.ping();
  console.log(`[${cfg.INSTANCE_ID}] Worker started and connected to Redis & MySQL`);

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
    await Promise.allSettled([closePool(), closeRedis()]);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal worker startup error:', err);
  process.exit(1);
});
