import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { getConfig } from './config.js';
import { checkDbHealth, getPool, type DbExecutor } from './db.js';
import { errorHandler, NotFoundError } from './middleware/errors.js';
import { createRedisRateLimitStore, type RateLimitStore } from './middleware/rateLimit.js';
import { checkRedisHealth } from './redis.js';
import { createApiKeysRouter } from './routes/apiKeys.js';
import { createApplicantsRouter } from './routes/applicants.js';
import { createApplicationsRouter } from './routes/applications.js';
import { createAuditRouter } from './routes/audit.js';
import { createAuthRouter } from './routes/auth.js';
import { createConflictsRouter } from './routes/conflicts.js';
import { createEventsRouter, type EventSubscriber } from './routes/events.js';
import { createExportsRouter } from './routes/exports.js';
import { createHealthRouter, type HealthChecks } from './routes/health.js';
import { createPublicApiRouter } from './routes/publicApi.js';
import { createReportsRouter } from './routes/reports.js';
import { createReviewsRouter } from './routes/reviews.js';
import { createRoundsRouter } from './routes/rounds.js';
import { createRulesRouter } from './routes/rules.js';
import { createSettingsRouter } from './routes/settings.js';
import { createUsersRouter } from './routes/users.js';
import { createWebhooksRouter } from './routes/webhooks.js';
import { noopJobEnqueuer, type JobEnqueuer } from './services/notifications.js';
import { createRedisPresenceStore, type PresenceStore } from './services/presence.js';
import {
  noopRealtimePublisher,
  subscribeOrgEvents,
  type RealtimePublisher,
} from './services/realtime.js';
import { checkStorageHealth, defaultStorageService, type StorageService } from './storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppDependencies {
  db?: DbExecutor;
  storage?: StorageService;
  enqueuer?: JobEnqueuer;
  realtime?: RealtimePublisher;
  presence?: PresenceStore;
  eventSubscriber?: EventSubscriber;
  rateLimitStore?: RateLimitStore;
  healthChecks?: Partial<HealthChecks>;
}

export function createApp(deps: AppDependencies = {}): Express {
  const cfg = getConfig();
  const db = deps.db ?? getPool();
  const storage = deps.storage ?? defaultStorageService;
  const enqueuer = deps.enqueuer ?? noopJobEnqueuer;
  const realtime = deps.realtime ?? noopRealtimePublisher;
  const presence = deps.presence ?? createRedisPresenceStore();
  const eventSubscriber = deps.eventSubscriber ?? subscribeOrgEvents;
  const rateLimitStore = deps.rateLimitStore ?? createRedisRateLimitStore();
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

  const openapiPath = path.resolve(__dirname, '../openapi.yaml');
  const rawOpenapiYaml = fs.readFileSync(openapiPath, 'utf8');
  const openapiDoc = YAML.parse(rawOpenapiYaml) as Record<string, unknown>;

  app.get('/api/openapi.yaml', (_req, res) => {
    res.type('text/yaml').send(rawOpenapiYaml);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapiDoc));

  app.use('/', createHealthRouter(healthChecks));
  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/users', createUsersRouter(db));
  app.use('/api/settings', createSettingsRouter(db));
  app.use('/api/applicants', createApplicantsRouter(db, enqueuer));
  app.use('/api/rounds', createRoundsRouter(db));
  app.use('/api/applications', createApplicationsRouter(db, storage, enqueuer, realtime, presence));
  app.use('/api/reviews', createReviewsRouter(db, enqueuer, realtime));
  app.use('/api/conflicts', createConflictsRouter(db, enqueuer, realtime));
  app.use('/api/rules', createRulesRouter(db));
  app.use('/api/reports', createReportsRouter(db));
  app.use('/api/exports', createExportsRouter(db, storage, enqueuer));
  app.use('/api/audit', createAuditRouter(db));
  app.use('/api/api-keys', createApiKeysRouter(db));
  app.use('/api/webhooks', createWebhooksRouter(db));
  app.use('/api/events', createEventsRouter(db, eventSubscriber));
  app.use(
    '/api/v1',
    createPublicApiRouter(db, storage, enqueuer, realtime, rateLimitStore)
  );

  app.use('/api/*', (_req, _res, next) => {
    next(new NotFoundError('API endpoint not found'));
  });

  app.use(errorHandler);
  return app;
}
