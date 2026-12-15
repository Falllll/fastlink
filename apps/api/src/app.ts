import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { NoopLinkCache, type LinkCache } from './cache/link-cache.js';
import { MemoryLinkCache } from './cache/memory-link-cache.js';
import { ClickBatcher } from './clicks/click-batcher.js';
import type { ClickSink } from './clicks/click-sink.js';
import { writeClickBatch } from './clicks/click-writer.js';
import { DailyIpHasher } from './clicks/ip-hash.js';
import { SyncClickWriter } from './clicks/sync-click-writer.js';
import type { Config } from './config.js';
import type { Database } from './db/client.js';
import { runClickRetention, runSessionCleanup } from './jobs/cleanup.js';
import type { JobContext } from './jobs/context.js';
import { JobRunner } from './jobs/job-runner.js';
import { runStatsRollup } from './jobs/stats-rollup.js';
import { AppError, registerErrorHandlers } from './lib/errors.js';
import { RATE_LIMIT_STORE_ENTRIES } from './lib/rate-limits.js';
import { authPlugin } from './plugins/auth.js';
import { authRoutes } from './routes/auth.js';
import { healthRoutes } from './routes/health.js';
import { keyRoutes } from './routes/keys.js';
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
    /** Set only when CLICK_SINK=sync (benchmark mode): the redirect awaits a write per click. */
    syncClickWriter: SyncClickWriter | null;
    ipHasher: DailyIpHasher;
    /** The app's clock (injectable in tests); used for "today" in stats. */
    now: () => Date;
  }
}

export interface BuildAppOptions {
  config: Config;
  database: Database;
  /** Pino logger options, or false to disable logging (tests). */
  logger?: FastifyServerOptions['logger'];
  /** Override the link cache (tests); defaults to the in-memory LRU, or none when disabled. */
  linkCache?: LinkCache;
  /** Override the click sink (tests); defaults to the in-process batcher. */
  clickSink?: ClickSink;
  /** Clock override (tests). */
  now?: () => Date;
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
  const linkResolver = new LinkResolver(linkCache, (code) => findRedirectTarget(opts.database.db, code));
  app.decorate('linkResolver', linkResolver);
  const clickSink =
    opts.clickSink ??
    new ClickBatcher({
      ...opts.config.clicks,
      write: (batch) => writeClickBatch(opts.database.db, batch),
      logger: app.log,
    });
  app.decorate('clickSink', clickSink);
  const syncClickWriter = opts.config.clicks.sink === 'sync' ? new SyncClickWriter(opts.database.db) : null;
  app.decorate('syncClickWriter', syncClickWriter);
  if (syncClickWriter) {
    app.log.warn(
      'CLICK_SINK=sync: every redirect writes its click to the database inside the request. Benchmark only; use the default (batched) otherwise.',
    );
  }
  const now = opts.now ?? (() => new Date());
  app.decorate('now', now);
  app.decorate('ipHasher', new DailyIpHasher(now));
  // Flush buffered clicks on graceful shutdown; runs before the caller closes the database.
  app.addHook('onClose', async () => {
    await clickSink.close();
    // Lifetime counters, e.g. to check after a load test that the negative cache kept unknown
    // codes away from the database (`loads` = redirect lookups that reached the database).
    app.log.info(
      {
        linkResolver: { ...linkResolver.stats },
        ...(clickSink instanceof ClickBatcher ? { clicks: { ...clickSink.stats } } : {}),
      },
      'shutdown stats',
    );
  });
  if (opts.config.stats.jobsEnabled) registerJobs(app, opts.config, opts.database, now);
  registerErrorHandlers(app);

  await app.register(cookie);
  // Opt-in per route via `config.rateLimit` (see lib/rate-limits.ts); in-memory store, one process.
  await app.register(rateLimit, {
    global: false,
    cache: RATE_LIMIT_STORE_ENTRIES,
    errorResponseBuilder: (_request, context) =>
      new AppError(context.statusCode, 'RATE_LIMITED', `Too many requests, retry in ${context.after}`),
  });
  await app.register(authPlugin);

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(linkRoutes);
  await app.register(keyRoutes);
  await app.register(redirectRoutes);

  return app;
}

/** Background jobs: start once the app is ready, stop (and wait) before the database closes. */
function registerJobs(app: FastifyInstance, config: Config, database: Database, now: () => Date): void {
  const ctx = (signal: AbortSignal): JobContext => ({ db: database.db, now, logger: app.log, signal });
  const runner = new JobRunner(
    [
      { name: 'stats.rollup', run: (signal) => runStatsRollup(ctx(signal), { linkChunk: config.stats.rollupLinkChunk }) },
      {
        name: 'clicks.retention',
        run: (signal) => runClickRetention(ctx(signal), { retentionDays: config.stats.rawRetentionDays }),
      },
      { name: 'sessions.cleanup', run: (signal) => runSessionCleanup(ctx(signal)) },
    ],
    config.stats.jobIntervalMs,
    app.log,
  );
  app.addHook('onReady', async () => {
    runner.start();
  });
  app.addHook('onClose', async () => {
    await runner.stop();
  });
}
