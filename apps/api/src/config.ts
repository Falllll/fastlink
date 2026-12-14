import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

/** Repository root: src/ and dist/ are both two levels below it (apps/api/<dir>). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  PUBLIC_BASE_URL: z.url().default('http://localhost:4000'),
  DATABASE_URL: z.string().min(1).optional(),
  PGLITE_DIR: z.string().default('.data/pglite'),
  COOKIE_SECURE: booleanString,
  // Proxies whose X-Forwarded-For is trusted (the Next.js dashboard proxies /api from localhost).
  TRUST_PROXY: z.string().default('loopback'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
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
  cookieSecure: boolean;
  /** proxy-addr trust list, e.g. `loopback` or `10.0.0.0/8`; `false` disables. */
  trustProxy: string | false;
  logLevel: string;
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
    cookieSecure: e.COOKIE_SECURE,
    trustProxy: e.TRUST_PROXY === 'false' ? false : e.TRUST_PROXY,
    logLevel: e.LOG_LEVEL,
  };
}
