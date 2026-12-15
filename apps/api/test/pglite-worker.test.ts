import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDatabase, openDatabase, type Database } from '../src/db/client.js';
import { rowsOf } from '../src/lib/db-rows.js';
import { registerAndLogin } from './helpers.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('PGLITE_MODE=worker', () => {
  let database: Database;

  beforeAll(async () => {
    database = await openDatabase({ pgliteDir: 'memory://', pgliteMode: 'worker' });
    await database.migrate();
    await database.db.execute(sql`create table tx_probe (n int not null)`);
  });
  afterAll(async () => {
    await database.close();
  });

  it('serves PGlite through postgres-js', async () => {
    expect(database.kind).toBe('pglite-worker');
    expect(await database.ping()).toBe(true);
    const [row] = rowsOf<{ v: string }>(await database.db.execute(sql`select version() as v`));
    expect(row?.v).toMatch(/PostgreSQL/);
  });

  it('runs concurrent transactions one after the other, never interleaved', async () => {
    const events: string[] = [];
    // T1 inserts, then keeps its transaction open across a JS-side pause: the moment another
    // request's statements could sneak in if the connection were shared.
    const t1 = database.db.transaction(async (tx) => {
      events.push('t1 begin');
      await tx.execute(sql`insert into tx_probe (n) values (1)`);
      await sleep(150);
      events.push('t1 commit');
    });
    await sleep(20); // T1 is inside its transaction now
    const t2 = database.db.transaction(async (tx) => {
      events.push('t2 begin');
      const [row] = rowsOf<{ c: number }>(await tx.execute(sql`select count(*)::int as c from tx_probe`));
      events.push(`t2 sees ${row?.c}`);
    });
    // A plain query issued meanwhile also waits for T1 (it would otherwise run inside T1's transaction).
    const outside = database.db.execute(sql`select count(*)::int as c from tx_probe`).then((r) => {
      events.push(`outside sees ${rowsOf<{ c: number }>(r)[0]?.c}`);
    });
    await Promise.all([t1, t2, outside]);
    expect(events.slice(0, 2)).toEqual(['t1 begin', 't1 commit']);
    expect(events).toContain('t2 sees 1');
    expect(events).toContain('outside sees 1');
  });

  it('rolls back a failed transaction and the next one starts clean', async () => {
    await database.db.execute(sql`delete from tx_probe`);
    await expect(
      database.db.transaction(async (tx) => {
        await tx.execute(sql`insert into tx_probe (n) values (2)`);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const failing = database.db.transaction(async (tx) => {
      await tx.execute(sql`insert into tx_probe (n) values (3)`);
      await tx.execute(sql`select 1/0`);
    });
    const after = database.db.transaction(async (tx) => {
      await tx.execute(sql`insert into tx_probe (n) values (4)`);
    });
    await expect(failing).rejects.toThrow(/select 1\/0/); // drizzle wraps "division by zero"
    await after;
    const rows = rowsOf<{ n: number }>(await database.db.execute(sql`select n from tx_probe order by n`));
    expect(rows.map((r) => r.n)).toEqual([4]);
  });

  it('is the default mode; tests opt into inline explicitly', () => {
    expect(loadConfig({}).pgliteMode).toBe('worker');
    expect(loadConfig({ PGLITE_MODE: 'inline' }).pgliteMode).toBe('inline');
    expect(() => loadConfig({ PGLITE_MODE: 'thread' })).toThrow(/PGLITE_MODE/);
  });

  it('createDatabase refuses worker mode (it needs the async openDatabase)', () => {
    expect(() => createDatabase({ pgliteDir: 'memory://', pgliteMode: 'worker' })).toThrow(/openDatabase/);
  });
});

describe('api in worker mode', () => {
  it('serves /health, links, redirects and flushed clicks; shuts down in order', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      PGLITE_DIR: 'memory://',
      PGLITE_MODE: 'worker',
      STATS_JOBS_ENABLED: 'false',
      REDIRECT_RATE_LIMIT_PER_MIN: '0',
      LINK_CREATE_RATE_LIMIT_PER_MIN: '0',
      CLICK_FLUSH_INTERVAL_MS: '600000',
    });
    const database = await openDatabase(config);
    await database.migrate();
    const app = await buildApp({ config, database, logger: false });
    await app.ready();

    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.json()).toEqual({ ok: true, db: 'up' });

    const { cookie } = await registerAndLogin(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/links',
      headers: { cookie },
      payload: { targetUrl: 'https://example.com/w' },
    });
    const { code, id } = created.json().data as { code: string; id: string };
    for (let i = 0; i < 3; i++) {
      const res = await app.inject({ method: 'GET', url: `/${code}` });
      expect(res.statusCode).toBe(302);
    }
    // Buffered clicks are flushed by app.close() (onClose) before the worker is closed.
    await app.close();
    const [row] = rowsOf<{ total_clicks: string | number }>(
      await database.db.execute(sql`select total_clicks from links where id = ${id}`),
    );
    expect(Number(row?.total_clicks)).toBe(3);

    await database.close();
    expect(await database.ping()).toBe(false);
  });

  it('/health is 503 once the database is gone', async () => {
    const config = loadConfig({ NODE_ENV: 'test', PGLITE_DIR: 'memory://', PGLITE_MODE: 'worker', STATS_JOBS_ENABLED: 'false' });
    const database = await openDatabase(config);
    await database.migrate();
    const app = await buildApp({ config, database, logger: false });
    await app.ready();
    await database.close();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ ok: false, db: 'down' });
    await app.close();
  });

  it('keeps data on disk across a close and reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fastlink-worker-'));
    try {
      const first = await openDatabase({ pgliteDir: dir, pgliteMode: 'worker' });
      await first.migrate();
      await first.db.execute(sql`insert into job_state (name, value) values ('probe', 'kept')`);
      await first.close();

      const second = await openDatabase({ pgliteDir: dir, pgliteMode: 'worker' });
      await second.migrate(); // already applied: no-op
      const rows = rowsOf<{ value: string }>(await second.db.execute(sql`select value from job_state where name = 'probe'`));
      expect(rows[0]?.value).toBe('kept');
      await second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
