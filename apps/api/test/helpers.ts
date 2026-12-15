import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase, type Database } from '../src/db/client.js';

export interface TestContext {
  app: FastifyInstance;
  database: Database;
  close(): Promise<void>;
}

/** Build the app on a fresh in-memory PGlite database with all migrations applied. */
export async function createTestApp(
  env: Record<string, string> = {},
  overrides: Pick<BuildAppOptions, 'linkCache' | 'clickSink' | 'now' | 'logger'> = {},
): Promise<TestContext> {
  // Background jobs are off in tests: they are called directly with an injected clock.
  // Redirect and link-creation limits are off unless a test turns them on (rate-limits.test.ts).
  const config = loadConfig({
    NODE_ENV: 'test',
    PGLITE_DIR: 'memory://',
    // Inline by default. TEST_PGLITE_MODE=worker runs the whole suite through the worker thread.
    PGLITE_MODE: process.env.TEST_PGLITE_MODE === 'worker' ? 'worker' : 'inline',
    STATS_JOBS_ENABLED: 'false',
    REDIRECT_RATE_LIMIT_PER_MIN: '0',
    LINK_CREATE_RATE_LIMIT_PER_MIN: '0',
    ...env,
  });
  const database = await openDatabase(config);
  await database.migrate();
  const app = await buildApp({ config, database, logger: false, ...overrides });
  await app.ready();
  return {
    app,
    database,
    async close() {
      await app.close();
      await database.close();
    },
  };
}

let counter = 0;
/** Register a fresh user and return its session cookie header value. */
export async function registerAndLogin(
  app: FastifyInstance,
  email = `user${++counter}-${Date.now()}@example.com`,
  password = 'correct horse battery',
): Promise<{ cookie: string; userId: string; email: string }> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email, password } });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const cookie = res.cookies.find((c) => c.name === 'fl_session');
  if (!cookie) throw new Error('no session cookie');
  const body: { data: { id: string } } = res.json();
  return { cookie: `fl_session=${cookie.value}`, userId: body.data.id, email };
}

export interface LogLine {
  level: number;
  msg: string;
  [key: string]: unknown;
}

/** Collects pino's JSON log lines. */
export function logCollector(): { stream: Writable; lines: () => LogLine[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk));
      cb();
    },
  });
  return {
    stream,
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as LogLine),
  };
}
