import type { Request, Response } from 'express';
import { getConfig } from '../config.js';
import type { HealthChecks } from '../routes/health.js';

async function runCheck(
  name: string,
  fn: () => Promise<boolean>,
  timeoutMs = 2500
): Promise<'ok' | string> {
  try {
    const ok = await Promise.race([
      fn(),
      new Promise<boolean>((_resolve, reject) =>
        setTimeout(() => reject(new Error(`${name} check timed out`)), timeoutMs)
      ),
    ]);
    return ok ? 'ok' : `${name} returned false`;
  } catch (err) {
    return err instanceof Error ? err.message : `${name} failed`;
  }
}

/**
 * Controller for liveness (/healthz) and dependency readiness (/readyz) checks.
 */
export function createHealthController(checks: HealthChecks) {
  return {
    healthz: (_req: Request, res: Response): void => {
      const cfg = getConfig();
      res.status(200).json({
        status: 'ok',
        instance: cfg.INSTANCE_ID,
        timestamp: new Date().toISOString(),
      });
    },

    readyz: async (_req: Request, res: Response): Promise<void> => {
      const cfg = getConfig();
      const [mysql, redis, storage] = await Promise.all([
        runCheck('mysql', checks.checkDb),
        runCheck('redis', checks.checkRedis),
        runCheck('storage', checks.checkStorage),
      ]);

      const allOk = mysql === 'ok' && redis === 'ok' && storage === 'ok';
      res.status(allOk ? 200 : 503).json({
        status: allOk ? 'ready' : 'not_ready',
        instance: cfg.INSTANCE_ID,
        checks: { mysql, redis, storage },
      });
    },
  };
}
