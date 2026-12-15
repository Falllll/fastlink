import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js';
import { migrate as migratePostgres } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { startPgliteWorker, type PgliteWorkerHandle } from './pglite-worker-client.js';
import * as schema from './schema.js';

export type Schema = typeof schema;
/** Driver-independent database handle: PGlite and postgres-js both produce a PgDatabase. */
export type Db = PgDatabase<PgQueryResultHKT, Schema>;

export interface Database {
  db: Db;
  /**
   * Which driver is in use: `pglite` (embedded, on the api's event loop), `pglite-worker` (PGlite
   * in a worker thread, reached through postgres-js over 127.0.0.1) or `postgres` (a real server).
   */
  kind: 'pglite' | 'pglite-worker' | 'postgres';
  migrate(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export const MIGRATIONS_FOLDER = resolve(import.meta.dirname, '../../drizzle');

export interface DatabaseOptions {
  databaseUrl?: string;
  /** PGlite data dir, or `memory://` (tests). */
  pgliteDir: string;
  /** Where PGlite runs when no databaseUrl is set; `worker` needs openDatabase(). Default inline. */
  pgliteMode?: 'inline' | 'worker';
}

export interface OpenDatabaseOptions extends DatabaseOptions {
  /** Called if the PGlite worker thread dies unexpectedly (worker mode only). */
  onWorkerExit?: (info: { code: number; error?: Error }) => void;
}

function postgresDatabase(url: string, max: number, kind: Database['kind']): Database {
  const client = postgres(url, {
    max,
    // pglite-socket does not support TLS; a real server URL can still ask for it (?sslmode=require).
    ...(kind === 'pglite-worker' ? { ssl: false } : {}),
    // Migrations emit NOTICEs ("already exists, skipping"); postgres-js prints them by default.
    onnotice: () => {},
  });
  const db = drizzlePostgres({ client, schema });
  return {
    db,
    kind,
    migrate: () => migratePostgres(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    ping: () => ping(db),
    close: () => client.end(),
  };
}

/**
 * Open the database for the running api: a real Postgres when databaseUrl is set, otherwise
 * PGlite inline or in a worker thread (PGLITE_MODE).
 *
 * Worker mode uses ONE connection (postgres-js max 1, socket server max 1). PGlite is a
 * single-session database: one connection means a transaction (click batch, rollup chunk) holds
 * the session until it commits and every other query waits for it in postgres-js's queue, so
 * statements from different requests can never interleave inside a transaction.
 */
export async function openDatabase(opts: OpenDatabaseOptions): Promise<Database> {
  if (opts.databaseUrl || opts.pgliteMode !== 'worker') return createDatabase(opts);

  const worker: PgliteWorkerHandle = await startPgliteWorker({
    dataDir: opts.pgliteDir,
    ...(opts.onWorkerExit ? { onUnexpectedExit: opts.onWorkerExit } : {}),
  });
  const inner = postgresDatabase(`postgres://postgres@127.0.0.1:${worker.port}/postgres`, 1, 'pglite-worker');
  return {
    ...inner,
    ping: async () => worker.alive && (await inner.ping()),
    // Order matters: end the client connection first, then stop the server and close PGlite.
    close: async () => {
      try {
        await inner.close();
      } finally {
        await worker.close();
      }
    },
  };
}

/** Synchronous open for a real Postgres or inline PGlite (tests, scripts). */
export function createDatabase(opts: DatabaseOptions): Database {
  if (opts.databaseUrl) return postgresDatabase(opts.databaseUrl, 10, 'postgres');
  if (opts.pgliteMode === 'worker') throw new Error('PGLITE_MODE=worker needs openDatabase()');

  if (!opts.pgliteDir.startsWith('memory://')) mkdirSync(opts.pgliteDir, { recursive: true });
  const client = new PGlite(opts.pgliteDir);
  const db = drizzlePglite({ client, schema });
  return {
    db,
    kind: 'pglite',
    migrate: () => migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    ping: () => ping(db),
    close: () => client.close(),
  };
}

async function ping(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}
