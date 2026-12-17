import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createRoutes, type RoutesDeps } from './routes/index.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { env } from './config/env.js';
import { createCorsOptionsDelegate } from './config/cors.js';
import { omitVersionKey } from './http/json-replacer.js';
import { createObservability, metricsHandler } from './middlewares/observability.js';

export const createApp = (deps: RoutesDeps = {}): Express => {
  const app = express();
  // REV-254: behind nginx every caller shares one socket IP; the public check's per-IP limit needs the client's (X-Forwarded-For)
  if (env.TRUST_PROXY_HOPS > 0) app.set('trust proxy', env.TRUST_PROXY_HOPS);
  // REV-287: every res.json drops Mongoose's `__v` (lean reads included)
  app.set('json replacer', omitVersionKey);
  const { registry, requestLogger } = createObservability();
  // index.ts adds the queue gauges to this registry (they need the real queues, which route tests mock)
  app.locals.metricsRegistry = registry;

  // REV-220: request id, one log line per request, Prometheus counters
  app.use(requestLogger);

  // Global Security & Utility Middlewares
  app.use(helmet());
  app.use(cors(createCorsOptionsDelegate(env)));
  // REV-234: Stripe signs the exact bytes of its webhook body, so that one path is read raw by its own route
  const json = express.json({ limit: '10mb' });
  app.use((req, res, next) =>
    req.path === `${env.API_PREFIX}/payments/webhook` ? next() : json(req, res, next),
  );
  app.use(express.urlencoded({ extended: true }));

  // REV-220: Prometheus scrape endpoint, outside the API prefix
  app.get('/metrics', metricsHandler(registry));

  // API Routes
  app.use(env.API_PREFIX, createRoutes(deps));

  // 404 Not Found Handler
  app.use(notFoundHandler);

  // Global Error Handler
  app.use(errorHandler);

  return app;
};
