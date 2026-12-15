import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

/** Repository root: src/ and dist/ are both two levels below it (apps/api/<dir>). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const booleanStringDefaultTrue = z
  .enum(['true', 'false', '1', '0'])
  .default('true')
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  PUBLIC_BASE_URL: z.url().default('http://localhost:4000'),
  DATABASE_URL: z.string().min(1).optional(),
  PGLITE_DIR: z.string().default('.data/pglite'),
  // worker (default): PGlite runs in a worker thread behind pglite-socket, off the api's event
  // loop (measured: much lower tail latency under load). inline: on the api's event loop.
  PGLITE_MODE: z.enum(['inline', 'worker']).default('worker'),
  COOKIE_SECURE: booleanString,
  // Proxies whose X-Forwarded-For is trusted (the Next.js dashboard proxies /api from localhost).
  TRUST_PROXY: z.string().default('loopback'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Redirect cache. CACHE_ENABLED=false gives the "no cache" baseline for load tests.
  CACHE_ENABLED: booleanStringDefaultTrue,
  CACHE_MAX_ENTRIES: z.coerce.number().int().min(1).default(100_000),
  CACHE_TTL_SECONDS: z.coerce.number().int().min(1).default(86_400),
  CACHE_NEGATIVE_TTL_SECONDS: z.coerce.number().int().min(1).default(60),
  // Click batcher: flush at CLICK_BATCH_SIZE clicks or every CLICK_FLUSH_INTERVAL_MS, whichever first.
  CLICK_BATCH_SIZE: z.coerce.number().int().min(1).max(5_000).default(500),
  CLICK_FLUSH_INTERVAL_MS: z.coerce.number().int().min(10).default(1_000),
  CLICK_BUFFER_MAX: z.coerce.number().int().min(1).default(50_000),
  // Benchmark only: `sync` writes every click inside the redirect request (breaks the hot-path rule).
  CLICK_SINK: z.enum(['batched', 'sync']).default('batched'),
  // In-process background jobs (stats rollup, raw-click retention, session cleanup).
  STATS_JOBS_ENABLED: booleanStringDefaultTrue,
  STATS_JOB_INTERVAL_MS: z.coerce.number().int().min(1_000).default(600_000),
  STATS_ROLLUP_LINK_CHUNK: z.coerce.number().int().min(1).max(5_000).default(25),
  STATS_RAW_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  // Rate limits per minute; 0 disables the limit (load tests).
  REDIRECT_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(0).default(300),
  LINK_CREATE_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(0).default(30),
});

export interface Config {
  nodeEnv: 'development' | 'production' | 'test';
  host: string;
  port: number;
  publicBaseUrl: URL;
  /** Real PostgreSQL connection string; when unset the embedded PGlite is used. */
  databaseUrl?: string;
  /** PGlite data directory (absolute), or `memory://` for an in-memory database. */
  pgliteDir: string;
  /** Where the embedded PGlite runs (ignored when databaseUrl is set). */
  pgliteMode: 'inline' | 'worker';
  cookieSecure: boolean;
  /** proxy-addr trust list, e.g. `loopback` or `10.0.0.0/8`; `false` disables. */
  trustProxy: string | false;
  logLevel: string;
  cache: {
    enabled: boolean;
    maxEntries: number;
    ttlMs: number;
    negativeTtlMs: number;
  };
  clicks: {
    /** `batched` (default): in-process batcher. `sync`: one write per redirect, benchmark only. */
    sink: 'batched' | 'sync';
    maxBatch: number;
    flushIntervalMs: number;
    maxBuffer: number;
  };
  stats: {
    jobsEnabled: boolean;
    jobIntervalMs: number;
    /** Links per rollup transaction. */
    rollupLinkChunk: number;
    /** Raw clicks older than this (and already rolled up) are deleted. */
    rawRetentionDays: number;
  };
  rateLimits: {
    /** Redirects per minute per client IP; 0 = no limit. */
    redirectPerMin: number;
    /** Link creations per minute per user (cookie or API key); 0 = no limit. */
    linkCreatePerMin: number;
  };
}

/** Load `.env` from the repo root if present (real env vars win). */
export function loadDotEnv(): void {
  const file = resolve(REPO_ROOT, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const pgliteDir =
    e.PGLITE_DIR.startsWith('memory://') || isAbsolute(e.PGLITE_DIR)
      ? e.PGLITE_DIR
      : resolve(REPO_ROOT, e.PGLITE_DIR);
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    publicBaseUrl: new URL(e.PUBLIC_BASE_URL),
    ...(e.DATABASE_URL ? { databaseUrl: e.DATABASE_URL } : {}),
    pgliteDir,
    pgliteMode: e.PGLITE_MODE,
    cookieSecure: e.COOKIE_SECURE,
    trustProxy: e.TRUST_PROXY === 'false' ? false : e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
    cache: {
      enabled: e.CACHE_ENABLED,
      maxEntries: e.CACHE_MAX_ENTRIES,
      ttlMs: e.CACHE_TTL_SECONDS * 1000,
      negativeTtlMs: e.CACHE_NEGATIVE_TTL_SECONDS * 1000,
    },
    clicks: {
      sink: e.CLICK_SINK,
      maxBatch: e.CLICK_BATCH_SIZE,
      flushIntervalMs: e.CLICK_FLUSH_INTERVAL_MS,
      maxBuffer: e.CLICK_BUFFER_MAX,
    },
    stats: {
      jobsEnabled: e.STATS_JOBS_ENABLED,
      jobIntervalMs: e.STATS_JOB_INTERVAL_MS,
      rollupLinkChunk: e.STATS_ROLLUP_LINK_CHUNK,
      rawRetentionDays: e.STATS_RAW_RETENTION_DAYS,
    },
    rateLimits: {
      redirectPerMin: e.REDIRECT_RATE_LIMIT_PER_MIN,
      linkCreatePerMin: e.LINK_CREATE_RATE_LIMIT_PER_MIN,
    },
  };
}
