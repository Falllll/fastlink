import { setImmediate as nextTurn } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { jobState } from '../db/schema.js';

/** The subset of the pino/Fastify logger the jobs use (tests can pass a stub). */
export interface JobLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface JobContext {
  db: Db;
  /** Injected clock, so tests can run the jobs "on" any day. */
  now: () => Date;
  logger: JobLogger;
  /** Aborted when the app shuts down; jobs stop at the next chunk boundary. */
  signal?: AbortSignal;
}

/** Let queued redirects and other I/O run between chunks (PGlite shares the api's event loop). */
export function yieldToEventLoop(): Promise<void> {
  return nextTurn();
}

export async function readJobState(db: Db, name: string): Promise<string | null> {
  const [row] = await db.select({ value: jobState.value }).from(jobState).where(eq(jobState.name, name)).limit(1);
  return row?.value ?? null;
}

export async function writeJobState(db: Db, name: string, value: string): Promise<void> {
  await db
    .insert(jobState)
    .values({ name, value })
    .onConflictDoUpdate({ target: jobState.name, set: { value, updatedAt: sql`now()` } });
}
