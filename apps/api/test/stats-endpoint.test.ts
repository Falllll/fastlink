import { lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clicks } from '../src/db/schema.js';
import { runStatsRollup } from '../src/jobs/stats-rollup.js';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';
import { clicksOn, insertClicks, jobContext } from './stats-helpers.js';

describe('GET /api/links/:id/stats', () => {
  let ctx: TestContext;
  let clock = new Date('2026-06-15T12:00:00Z');
  let alice: { cookie: string };
  let bob: { cookie: string };

  beforeAll(async () => {
    ctx = await createTestApp({}, { now: () => clock });
    alice = await registerAndLogin(ctx.app);
    bob = await registerAndLogin(ctx.app);
  });
  afterAll(async () => {
    await ctx.close();
  });

  async function newLink(cookie = alice.cookie): Promise<string> {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload: { targetUrl: 'https://example.com/' } });
    return res.json().data.id;
  }
  const stats = (id: string, qs = '', cookie = alice.cookie) =>
    ctx.app.inject({ method: 'GET', url: `/api/links/${id}/stats${qs}`, headers: { cookie } });

  it('requires a session', async () => {
    const id = await newLink();
    const res = await ctx.app.inject({ method: 'GET', url: `/api/links/${id}/stats` });
    expect(res.statusCode).toBe(401);
  });

  it("answers 404 for another user's link and for unknown ids", async () => {
    const id = await newLink();
    const asBob = await stats(id, '', bob.cookie);
    expect(asBob.statusCode).toBe(404);
    expect(asBob.json().error.code).toBe('NOT_FOUND');
    expect((await stats('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });

  it.each([
    ['?from=2026-6-1'],
    ['?to=2026-02-30'],
    ['?from=2026-06-16&to=2026-06-15'],
    ['?from=2026-01-01&to=2026-04-01'], // 91 days
    ['?includeBots=maybe'],
  ])('rejects %s with 400', async (qs) => {
    const res = await stats(await newLink(), qs);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('defaults to the last 7 UTC days and zero-fills them', async () => {
    const res = await stats(await newLink());
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data).toMatchObject({
      from: '2026-06-09',
      to: '2026-06-15',
      includeBots: false,
      totals: { clicks: 0 },
      devices: { mobile: 0, desktop: 0, bot: 0, other: 0 },
      topReferrers: [],
    });
    expect(data.daily).toHaveLength(7);
    expect(data.daily[0]).toEqual({ day: '2026-06-09', clicks: 0, uniqueVisitors: 0 });
  });

  it('leaves bots out of clicks unless includeBots=true; devices always include them', async () => {
    const id = await newLink();
    await insertClicks(ctx.database.db, id, [
      ...clicksOn('2026-06-14', 3, { device: 'mobile', ip: 'A', ref: 'x.example' }),
      ...clicksOn('2026-06-14', 2, { device: 'bot', ip: 'B', ref: 'bot.example' }),
      ...clicksOn('2026-06-15', 1, { device: 'desktop', ip: 'C' }),
    ]);

    const human = (await stats(id)).json().data;
    expect(human.totals.clicks).toBe(4);
    expect(human.daily.at(-2)).toEqual({ day: '2026-06-14', clicks: 3, uniqueVisitors: 1 });
    expect(human.devices).toEqual({ mobile: 3, desktop: 1, bot: 2, other: 0 });
    expect(human.topReferrers).toEqual([{ host: 'x.example', clicks: 3 }]);

    const all = (await stats(id, '?includeBots=true')).json().data;
    expect(all.includeBots).toBe(true);
    expect(all.totals.clicks).toBe(6);
    expect(all.daily.at(-2)).toEqual({ day: '2026-06-14', clicks: 5, uniqueVisitors: 1 });
    expect(all.devices).toEqual(human.devices);
    expect(all.topReferrers).toEqual(human.topReferrers);
  });

  it('returns the same numbers whether days are rolled up or computed live', async () => {
    const id = await newLink();
    const db = ctx.database.db;
    // Two weeks of mixed traffic, today included.
    for (let d = 1; d <= 15; d++) {
      const day = `2026-06-${String(d).padStart(2, '0')}`;
      await insertClicks(db, id, [
        ...clicksOn(day, d, { device: 'desktop', ip: `v${d % 3}`, ref: d % 2 ? 'odd.example' : 'even.example' }),
        ...clicksOn(day, d % 4, { device: 'mobile', ip: `m${d}`, ref: 'm.example' }),
        ...clicksOn(day, d % 3, { device: 'bot', ip: 'bot', ref: 'crawler.example' }),
        ...clicksOn(day, 1, { device: 'other', ip: null, ref: null }),
      ]);
    }
    const query = '?from=2026-06-02&to=2026-06-15';
    const read = async () => {
      const [a, b] = await Promise.all([stats(id, query), stats(id, `${query}&includeBots=true`)]);
      return [a.json().data, b.json().data];
    };

    const fullyLive = await read();
    expect(fullyLive[0].totals.clicks).toBeGreaterThan(0);

    // Rolled up to 06-08 (rollup "ran" on the 9th): 06-02..06-08 stored, 06-09..06-15 live.
    await runStatsRollup(jobContext(db, new Date('2026-06-09T06:00:00Z')), { linkChunk: 200 });
    expect(await read()).toEqual(fullyLive);

    // Raw clicks of rolled days gone: the stored rows alone must give the same answer.
    await db.delete(clicks).where(lte(clicks.clickedAt, new Date('2026-06-08T23:59:59.999Z')));
    expect(await read()).toEqual(fullyLive);

    // Rolled up to yesterday: only today is live.
    await runStatsRollup(jobContext(db, new Date('2026-06-15T06:00:00Z')), { linkChunk: 200 });
    expect(await read()).toEqual(fullyLive);
  });

  it('uses the app clock for "today"', async () => {
    clock = new Date('2026-07-01T00:30:00Z');
    try {
      const data = (await stats(await newLink(), '?from=2026-06-25')).json().data;
      expect(data.to).toBe('2026-07-01');
      expect(data.daily).toHaveLength(7);
    } finally {
      clock = new Date('2026-06-15T12:00:00Z');
    }
  });
});
