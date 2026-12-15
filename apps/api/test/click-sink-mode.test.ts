import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SyncClickWriter } from '../src/clicks/sync-click-writer.js';
import { loadConfig } from '../src/config.js';
import { clicks, links } from '../src/db/schema.js';
import { createTestApp, logCollector, registerAndLogin, type TestContext } from './helpers.js';

async function setup(ctx: TestContext): Promise<{ code: string; id: string; count: () => Promise<[number, number]> }> {
  const { cookie } = await registerAndLogin(ctx.app);
  const res = await ctx.app.inject({
    method: 'POST',
    url: '/api/links',
    headers: { cookie },
    payload: { targetUrl: 'https://example.com/' },
  });
  const { code, id } = res.json().data as { code: string; id: string };
  const count = async (): Promise<[number, number]> => {
    const rows = await ctx.database.db.select().from(clicks).where(eq(clicks.linkId, id));
    const [link] = await ctx.database.db.select({ n: links.totalClicks }).from(links).where(eq(links.id, id));
    return [rows.length, link?.n ?? -1];
  };
  return { code, id, count };
}

describe('CLICK_SINK config', () => {
  it('defaults to batched and accepts only batched or sync', () => {
    expect(loadConfig({}).clicks.sink).toBe('batched');
    expect(loadConfig({ CLICK_SINK: 'sync' }).clicks.sink).toBe('sync');
    expect(() => loadConfig({ CLICK_SINK: 'direct' })).toThrow(/CLICK_SINK/);
  });
});

describe('CLICK_SINK=batched (default)', () => {
  let ctx: TestContext;
  const log = logCollector();

  beforeAll(async () => {
    ctx = await createTestApp({ CLICK_FLUSH_INTERVAL_MS: '600000' }, { logger: { level: 'warn', stream: log.stream } });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('queues the click: nothing is in the database until the batcher flushes', async () => {
    expect(ctx.app.syncClickWriter).toBeNull();
    const { code, count } = await setup(ctx);
    const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
    expect(res.statusCode).toBe(302);
    expect(await count()).toEqual([0, 0]);
    await ctx.app.clickSink.flush();
    expect(await count()).toEqual([1, 1]);
  });

  it('logs no sync-mode warning', () => {
    expect(log.lines().some((l) => l.msg.includes('CLICK_SINK=sync'))).toBe(false);
  });
});

describe('CLICK_SINK=sync (benchmark only)', () => {
  let ctx: TestContext;
  const log = logCollector();

  beforeAll(async () => {
    ctx = await createTestApp(
      { CLICK_SINK: 'sync', CLICK_FLUSH_INTERVAL_MS: '600000' },
      { logger: { level: 'warn', stream: log.stream } },
    );
  });
  afterAll(async () => {
    await ctx.close();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs a warning at startup', () => {
    const warning = log.lines().find((l) => l.msg.includes('CLICK_SINK=sync'));
    expect(warning?.level).toBe(40); // pino "warn"
  });

  it('writes the click row and total_clicks before the redirect returns, bypassing the batcher', async () => {
    const { code, count } = await setup(ctx);
    for (let i = 0; i < 3; i++) {
      const res = await ctx.app.inject({ method: 'GET', url: `/${code}`, headers: { referer: 'https://a.example/x' } });
      expect(res.statusCode).toBe(302);
      expect(await count()).toEqual([i + 1, i + 1]);
    }
    expect((ctx.app.clickSink as unknown as { buffered: number }).buffered).toBe(0);
  });

  it('still redirects when the write fails', async () => {
    const { code, count } = await setup(ctx);
    vi.spyOn(SyncClickWriter.prototype, 'record').mockRejectedValueOnce(new Error('database down'));
    const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
    expect(res.statusCode).toBe(302);
    expect(await count()).toEqual([0, 0]);
    expect(log.lines().some((l) => l.msg === 'click not recorded')).toBe(true);
  });
});
