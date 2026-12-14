import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { AppError, registerErrorHandlers } from './lib/errors.js';
import { authPlugin } from './plugins/auth.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { linkRoutes } from './routes/links.js';
import { redirectRoutes } from './routes/redirect.js';

declare module 'fastify' {
  interface FastifyInstance {
    config: Config;
    database: Database;
  }
}

export interface BuildAppOptions {
  config: Config;
  database: Database;
  /** Pino logger options, or false to disable logging (tests). */
  logger?: boolean | { level: string; transport?: { target: string } };
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: opts.config.trustProxy,
    bodyLimit: 16 * 1024,
  });

  app.decorate('config', opts.config);
  app.decorate('database', opts.database);
  registerErrorHandlers(app);

  await app.register(cookie);
  // Opt-in per route via `config.rateLimit`; in-memory store (single process).
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError(context.statusCode, 'RATE_LIMITED', `Too many requests, retry in ${context.after}`),
  });
  await app.register(authPlugin);

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(linkRoutes);
  await app.register(redirectRoutes);

  return app;
}
