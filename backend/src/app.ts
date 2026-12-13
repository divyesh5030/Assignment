import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import { getConfig } from './config.js';
import { checkDbHealth, getPool, type DbExecutor } from './db.js';
import { errorHandler, NotFoundError } from './middleware/errors.js';
import { checkRedisHealth } from './redis.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter, type HealthChecks } from './routes/health.js';
import { createUsersRouter } from './routes/users.js';
import { checkStorageHealth } from './storage.js';

export interface AppDependencies {
  db?: DbExecutor;
  healthChecks?: Partial<HealthChecks>;
}

export function createApp(deps: AppDependencies = {}): Express {
  const cfg = getConfig();
  const db = deps.db ?? getPool();
  const healthChecks: HealthChecks = {
    checkDb: deps.healthChecks?.checkDb ?? checkDbHealth,
    checkRedis: deps.healthChecks?.checkRedis ?? checkRedisHealth,
    checkStorage: deps.healthChecks?.checkStorage ?? checkStorageHealth,
  };

  const app = express();
  app.set('trust proxy', true);

  app.use((_req, res, next) => {
    res.setHeader('X-Served-By', cfg.INSTANCE_ID);
    next();
  });

  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  app.use('/', createHealthRouter(healthChecks));
  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/users', createUsersRouter(db));

  app.use('/api/*', (_req, _res, next) => {
    next(new NotFoundError('API endpoint not found'));
  });

  app.use(errorHandler);
  return app;
}
