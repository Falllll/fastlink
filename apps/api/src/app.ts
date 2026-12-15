import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { NoopLinkCache, type LinkCache } from './cache/link-cache.js';
import { MemoryLinkCache } from './cache/memory-link-cache.js';
import { ClickBatcher } from './clicks/click-batcher.js';
import type { ClickSink } from './clicks/click-sink.js';
import { writeClickBatch } from './clicks/click-writer.js';
import { DailyIpHasher } from './clicks/ip-hash.js';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { AppError, registerErrorHandlers } from './lib/errors.js';
import { authPlugin } from './plugins/auth.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { linkRoutes } from './routes/links.js';
import { redirectRoutes } from './routes/redirect.js';
import { LinkResolver } from './services/link-resolver.js';
import { findRedirectTarget } from './services/links.js';

declare module 'fastify' {
  interface FastifyInstance {
    config: Config;
    database: Database;
    linkResolver: LinkResolver;
    clickSink: ClickSink;
    ipHasher: DailyIpHasher;
  }
}

export interface BuildAppOptions {
  config: Config;
  database: Database;
  /** Pino logger options, or false to disable logging (tests). */
  logger?: boolean | { level: string; transport?: { target: string } };
  /** Override the link cache (tests); defaults to the in-memory LRU, or none when disabled. */
  linkCache?: LinkCache;
  /** Override the click sink (tests); defaults to the in-process batcher. */
  clickSink?: ClickSink;
}

export function createLinkCache(config: Config): LinkCache {
  return config.cache.enabled ? new MemoryLinkCache(config.cache) : new NoopLinkCache();
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: opts.config.trustProxy,
    bodyLimit: 16 * 1024,
  });

  app.decorate('config', opts.config);
  app.decorate('database', opts.database);
  const linkCache = opts.linkCache ?? createLinkCache(opts.config);
  app.decorate(
    'linkResolver',
    new LinkResolver(linkCache, (code) => findRedirectTarget(opts.database.db, code)),
  );
  const clickSink =
    opts.clickSink ??
    new ClickBatcher({
      ...opts.config.clicks,
      write: (batch) => writeClickBatch(opts.database.db, batch),
      logger: app.log,
    });
  app.decorate('clickSink', clickSink);
  app.decorate('ipHasher', new DailyIpHasher());
  // Flush buffered clicks on graceful shutdown; runs before the caller closes the database.
  app.addHook('onClose', async () => {
    await clickSink.close();
  });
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
