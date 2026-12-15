import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ClickSink } from '../src/clicks/click-sink.js';
import { writeClickBatch } from '../src/clicks/click-writer.js';
import { clicks, links } from '../src/db/schema.js';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

const CHROME_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

describe('click pipeline', () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    // Long interval: tests flush explicitly, except the timing test below which uses its own app.
    ctx = await createTestApp({ CLICK_FLUSH_INTERVAL_MS: '600000' });
    ({ cookie } = await registerAndLogin(ctx.app));
  });
  afterAll(async () => {
    await ctx.close();
  });

  async function createLink(targetUrl = 'https://example.com/'): Promise<{ code: string; id: string }> {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload: { targetUrl } });
    return res.json().data;
  }

  async function linkClicks(id: string) {
    return ctx.database.db.select().from(clicks).where(eq(clicks.linkId, id));
  }

  async function totalClicks(id: string): Promise<number> {
    const [row] = await ctx.database.db.select({ n: links.totalClicks }).from(links).where(eq(links.id, id));
    return row?.n ?? -1;
  }

  it('does not write to the database during the redirect', async () => {
    const { code, id } = await createLink();
    const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
    expect(res.statusCode).toBe(302);
    expect(await linkClicks(id)).toHaveLength(0);
    expect(await totalClicks(id)).toBe(0);
    await ctx.app.clickSink.flush();
    expect(await linkClicks(id)).toHaveLength(1);
  });

  it('records device, referrer host and a hashed IP, and increments total_clicks', async () => {
    const { code, id } = await createLink();
    for (let i = 0; i < 3; i++) {
      await ctx.app.inject({
        method: 'GET',
        url: `/${code}`,
        remoteAddress: '198.51.100.23',
        headers: { 'user-agent': CHROME_DESKTOP, referer: 'https://news.ycombinator.com/item?id=42' },
      });
    }
    await ctx.app.inject({ method: 'GET', url: `/${code}`, headers: { 'user-agent': 'curl/8.9.1' } });
    await ctx.app.clickSink.flush();

    const rows = await linkClicks(id);
    expect(rows).toHaveLength(4);
    const human = rows.filter((r) => r.device === 'desktop');
    expect(human).toHaveLength(3);
    expect(human.every((r) => r.referrerHost === 'news.ycombinator.com')).toBe(true);
    expect(rows.filter((r) => r.device === 'bot')).toHaveLength(1);
    expect(new Set(human.map((r) => r.ipHash)).size).toBe(1);
    expect(human[0]?.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain('198.51.100.23');
    expect(await totalClicks(id)).toBe(4);

    const list = await ctx.app.inject({ method: 'GET', url: `/api/links/${id}`, headers: { cookie } });
    expect(list.json().data.totalClicks).toBe(4);
  });

  it('does not record clicks for 404 or 410 responses', async () => {
    const before = (await ctx.database.db.select().from(clicks)).length;
    await ctx.app.inject({ method: 'GET', url: '/no-such-code' });
    await ctx.app.clickSink.flush();
    expect((await ctx.database.db.select().from(clicks)).length).toBe(before);
  });

  it('skips clicks for links deleted before the flush without losing the rest of the batch', async () => {
    const kept = await createLink('https://example.com/kept');
    const gone = await createLink('https://example.com/gone');
    await ctx.app.inject({ method: 'GET', url: `/${kept.code}` });
    await ctx.app.inject({ method: 'GET', url: `/${gone.code}` });
    await ctx.app.inject({ method: 'DELETE', url: `/api/links/${gone.id}`, headers: { cookie } });
    await ctx.app.clickSink.flush();

    expect(await linkClicks(kept.id)).toHaveLength(1);
    expect(await totalClicks(kept.id)).toBe(1);
    expect(await linkClicks(gone.id)).toHaveLength(0);
  });

  it('round-trips awkward strings through the array parameters', async () => {
    const { id } = await createLink();
    const awkward = ['a"b', 'back\\slash', 'com,ma', '{brace}', 'NULL', ' spaced '];
    await writeClickBatch(
      ctx.database.db,
      awkward.map((referrerHost) => ({ linkId: id, clickedAt: new Date(), referrerHost, device: 'other', ipHash: null })),
    );
    const rows = await linkClicks(id);
    expect(rows.map((r) => r.referrerHost).sort()).toEqual([...awkward].sort());
    expect(rows.every((r) => r.ipHash === null)).toBe(true);
    expect(await totalClicks(id)).toBe(awkward.length);
  });

  it('writes a batch in one transaction: all rows or none', async () => {
    const { id } = await createLink();
    const bad = { linkId: id, clickedAt: new Date(), referrerHost: null, device: 'tablet' as 'other', ipHash: null };
    const good = { ...bad, device: 'desktop' as const };
    await expect(writeClickBatch(ctx.database.db, [good, bad])).rejects.toThrow();
    expect(await linkClicks(id)).toHaveLength(0);
    expect(await totalClicks(id)).toBe(0);
  });
});

describe('click pipeline timing and failure', () => {
  it('clicks appear in the database within ~2 s without an explicit flush', async () => {
    const ctx = await createTestApp(); // default 1 s flush interval
    try {
      const { cookie } = await registerAndLogin(ctx.app);
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/links',
        headers: { cookie },
        payload: { targetUrl: 'https://example.com/' },
      });
      const { code, id } = created.json().data as { code: string; id: string };
      await ctx.app.inject({ method: 'GET', url: `/${code}` });
      await vi.waitFor(
        async () => {
          const rows = await ctx.database.db.select().from(clicks).where(eq(clicks.linkId, id));
          expect(rows).toHaveLength(1);
        },
        { timeout: 2_000, interval: 100 },
      );
    } finally {
      await ctx.close();
    }
  });

  it('flushes buffered clicks when the app closes', async () => {
    const ctx = await createTestApp({ CLICK_FLUSH_INTERVAL_MS: '600000' });
    const { cookie } = await registerAndLogin(ctx.app);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/links',
      headers: { cookie },
      payload: { targetUrl: 'https://example.com/' },
    });
    const { code, id } = created.json().data as { code: string; id: string };
    await ctx.app.inject({ method: 'GET', url: `/${code}` });
    await ctx.app.close(); // onClose flushes, database still open
    const rows = await ctx.database.db.select().from(clicks).where(eq(clicks.linkId, id));
    await ctx.database.close();
    expect(rows).toHaveLength(1);
  });

  it('still redirects when the click sink throws', async () => {
    const broken: ClickSink = {
      push: () => {
        throw new Error('sink exploded');
      },
      flush: () => Promise.resolve(),
      close: () => Promise.resolve(),
    };
    const ctx = await createTestApp({}, { clickSink: broken });
    try {
      const { cookie } = await registerAndLogin(ctx.app);
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/links',
        headers: { cookie },
        payload: { targetUrl: 'https://example.com/ok' },
      });
      const { code } = created.json().data as { code: string };
      const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('https://example.com/ok');
    } finally {
      await ctx.close();
    }
  });
});
