import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database, type Db } from '../src/db/client.js';
import { clicks, jobState, linkDailyStats, links, sessions } from '../src/db/schema.js';
import { rowsOf } from '../src/lib/db-rows.js';
import { DELETE_BATCH, retentionCutoffDay, runClickRetention, runSessionCleanup } from '../src/jobs/cleanup.js';
import { writeJobState } from '../src/jobs/context.js';
import { lastRollableDay, readRollupWatermark, ROLLUP_WATERMARK, runStatsRollup } from '../src/jobs/stats-rollup.js';
import { clicksOn, insertClicks, insertLinks, insertUser, jobContext } from './stats-helpers.js';

describe('stats jobs', () => {
  let database: Database;
  let db: Db;
  let userId: string;

  beforeAll(async () => {
    database = createDatabase({ pgliteDir: 'memory://' });
    await database.migrate();
    db = database.db;
    userId = await insertUser(db);
  });
  afterAll(async () => {
    await database.close();
  });
  // Each test starts from empty stats tables and no watermark.
  afterEach(async () => {
    for (const table of [clicks, linkDailyStats, jobState, links, sessions]) await db.delete(table);
  });

  const rollup = (now: string, linkChunk = 200) => runStatsRollup(jobContext(db, new Date(now)), { linkChunk });
  const statsOf = (linkId: string) =>
    db.select().from(linkDailyStats).where(eq(linkDailyStats.linkId, linkId)).orderBy(asc(linkDailyStats.day));

  describe('stats.rollup', () => {
    it('applies the definitions: bots count in clicks and devices, not in uniques or referrers', async () => {
      const [link] = await insertLinks(db, userId, 1);
      await insertClicks(db, link!, [
        ...clicksOn('2026-05-01', 3, { device: 'desktop', ip: 'A', ref: 'news.ycombinator.com' }),
        { at: '2026-05-01T10:00:00Z', device: 'mobile', ip: 'B', ref: 't.co' },
        { at: '2026-05-01T11:00:00Z', device: 'mobile', ip: null, ref: null },
        { at: '2026-05-01T12:00:00Z', device: 'other', ip: 'A', ref: null },
        ...clicksOn('2026-05-01', 2, { device: 'bot', ip: 'C', ref: 'spam.example' }),
        // Next day (UTC) must not leak into this one.
        { at: '2026-05-02T00:00:00Z', device: 'desktop', ip: 'Z', ref: 'next.example' },
      ]);

      await rollup('2026-05-02T12:00:00Z');

      const [row] = await statsOf(link!);
      expect(row).toMatchObject({
        day: '2026-05-01',
        clicks: 8,
        uniqueVisitors: 2, // A and B; null ip and bot-only C not counted
        devices: { mobile: 2, desktop: 3, bot: 2, other: 1 },
        topReferrers: [
          { host: 'news.ycombinator.com', clicks: 3 },
          { host: 't.co', clicks: 1 },
        ],
      });
      expect(await readRollupWatermark(db)).toBe('2026-05-01');
    });

    it('keeps the top 10 referrers per day', async () => {
      const [link] = await insertLinks(db, userId, 1);
      const list = Array.from({ length: 12 }, (_, i) => clicksOn('2026-05-01', i + 1, { ref: `r${i}.example` })).flat();
      await insertClicks(db, link!, list);
      await rollup('2026-05-02T12:00:00Z');
      const [row] = await statsOf(link!);
      expect(row?.topReferrers).toHaveLength(10);
      expect(row?.topReferrers[0]).toEqual({ host: 'r11.example', clicks: 12 });
      expect(row?.topReferrers.at(-1)).toEqual({ host: 'r2.example', clicks: 3 });
    });

    it('is idempotent when a day is rolled up again', async () => {
      const [link] = await insertLinks(db, userId, 1);
      await insertClicks(db, link!, clicksOn('2026-05-01', 5, { ip: 'A', ref: 'a.example' }));
      await rollup('2026-05-02T12:00:00Z');
      const first = await statsOf(link!);
      // Forget the watermark: the next run redoes the same day (what a crash mid-day causes).
      await db.delete(jobState);
      await rollup('2026-05-02T12:00:00Z');
      expect(await statsOf(link!)).toEqual(first);
      expect(first).toHaveLength(1);
    });

    it('catches up on several missed days, starting from the earliest raw click', async () => {
      const [link] = await insertLinks(db, userId, 1);
      await insertClicks(db, link!, [
        ...clicksOn('2026-05-01', 1),
        ...clicksOn('2026-05-03', 3),
        ...clicksOn('2026-05-04', 4),
        ...clicksOn('2026-05-05', 5), // "today"
      ]);
      const days = await rollup('2026-05-05T09:00:00Z');
      expect(days.map((d) => d.day)).toEqual(['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04']);
      expect((await statsOf(link!)).map((r) => [r.day, r.clicks])).toEqual([
        ['2026-05-01', 1],
        ['2026-05-03', 3],
        ['2026-05-04', 4],
      ]);
      expect(await readRollupWatermark(db)).toBe('2026-05-04');

      // The next run starts after the watermark.
      await insertClicks(db, link!, clicksOn('2026-05-01', 7)); // late rows for a rolled day are not re-read
      expect(await rollup('2026-05-05T19:00:00Z')).toEqual([]);
      expect((await statsOf(link!))[0]?.clicks).toBe(1);
    });

    it('never rolls up today, and waits a grace period after midnight', async () => {
      const [link] = await insertLinks(db, userId, 1);
      await insertClicks(db, link!, [...clicksOn('2026-05-01', 2), ...clicksOn('2026-05-02', 2)]);

      expect(lastRollableDay(new Date('2026-05-02T00:02:00Z'))).toBe('2026-04-30');
      await rollup('2026-05-02T00:02:00Z'); // yesterday's late clicks may still be in the batcher
      expect(await statsOf(link!)).toEqual([]);

      await rollup('2026-05-02T23:59:59Z');
      expect((await statsOf(link!)).map((r) => r.day)).toEqual(['2026-05-01']);
      expect(await readRollupWatermark(db)).toBe('2026-05-01');
    });

    it('covers every link across chunk boundaries', async () => {
      const ids = await insertLinks(db, userId, 6);
      for (const [i, id] of ids.entries()) await insertClicks(db, id, clicksOn('2026-05-01', i + 1));
      // 6 links in chunks of 3: two full chunks plus the empty query that ends the day.
      const [day] = await rollup('2026-05-02T12:00:00Z', 3);
      expect(day).toMatchObject({ day: '2026-05-01', rows: 6, chunks: 2 });
      // Chunks of 4: one full, one partial.
      await db.delete(jobState);
      const [again] = await rollup('2026-05-02T12:00:00Z', 4);
      expect(again).toMatchObject({ rows: 6, chunks: 2 });
      const all = await db.select().from(linkDailyStats);
      expect(all.map((r) => r.clicks).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('moves the watermark only after a whole day is done', async () => {
      const ids = await insertLinks(db, userId, 4);
      for (const id of ids) await insertClicks(db, id, clicksOn('2026-05-01', 2));

      // The second chunk's transaction fails, as if the process died mid-day.
      let transactions = 0;
      const failing = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === 'transaction') {
            return (fn: Parameters<Db['transaction']>[0]) => {
              if (++transactions === 2) throw new Error('crash');
              return target.transaction(fn);
            };
          }
          return Reflect.get(target, prop, receiver) as unknown;
        },
      });
      await expect(runStatsRollup(jobContext(failing, new Date('2026-05-02T12:00:00Z')), { linkChunk: 2 })).rejects.toThrow(
        'crash',
      );
      expect(await readRollupWatermark(db)).toBeNull();
      expect(await db.select().from(linkDailyStats)).toHaveLength(2); // first chunk only

      // The next run redoes the whole day; the upsert makes the repeated chunk harmless.
      await rollup('2026-05-02T12:00:00Z', 2);
      expect(await readRollupWatermark(db)).toBe('2026-05-01');
      const rows = await db.select().from(linkDailyStats);
      expect(rows).toHaveLength(4);
      expect(rows.every((r) => r.clicks === 2)).toBe(true);
    });

    it('stops between chunks when aborted, without moving the watermark', async () => {
      const ids = await insertLinks(db, userId, 4);
      for (const id of ids) await insertClicks(db, id, clicksOn('2026-05-01', 1));
      const controller = new AbortController();
      controller.abort();
      const result = await runStatsRollup(jobContext(db, new Date('2026-05-02T12:00:00Z'), { signal: controller.signal }), {
        linkChunk: 2,
      });
      expect(result).toEqual([]);
      expect(await readRollupWatermark(db)).toBeNull();
    });

    it('does nothing when there are no clicks', async () => {
      expect(await rollup('2026-05-02T12:00:00Z')).toEqual([]);
      expect(await readRollupWatermark(db)).toBeNull();
    });
  });

  describe('clicks.retention', () => {
    const retention = (now: string) => runClickRetention(jobContext(db, new Date(now)), { retentionDays: 30 });
    const remainingDays = async () =>
      rowsOf<{ d: string }>(
        await db.execute(sql`select distinct (clicked_at at time zone 'UTC')::date::text as d from clicks order by d`),
      ).map((r) => r.d);

    it('computes the cutoff from both the retention window and the watermark', () => {
      expect(retentionCutoffDay('2026-06-30', 30, null)).toBeNull();
      expect(retentionCutoffDay('2026-06-30', 30, '2026-06-29')).toBe('2026-05-31');
      expect(retentionCutoffDay('2026-06-30', 30, '2026-05-10')).toBe('2026-05-11');
    });

    it('deletes only rolled-up days past the cutoff, in batches', async () => {
      const [link] = await insertLinks(db, userId, 1);
      await insertClicks(db, link!, [
        ...clicksOn('2026-05-01', DELETE_BATCH * 2 + 7), // more than two delete batches
        ...clicksOn('2026-05-30', 2),
        ...clicksOn('2026-05-31', 2),
        ...clicksOn('2026-06-28', 2),
      ]);

      // No rollup yet: nothing may be deleted, however old.
      expect(await retention('2026-06-30T12:00:00Z')).toBe(0);

      // Rolled up to 05-10 only: 05-01 goes, 05-30 stays although it is older than 30 days.
      await writeJobState(db, ROLLUP_WATERMARK, '2026-05-10');
      expect(await retention('2026-06-30T12:00:00Z')).toBe(DELETE_BATCH * 2 + 7);
      expect(await remainingDays()).toEqual(['2026-05-30', '2026-05-31', '2026-06-28']);

      // Rolled up to yesterday: the 30-day window decides (05-31 is exactly 30 days old and stays).
      await writeJobState(db, ROLLUP_WATERMARK, '2026-06-29');
      expect(await retention('2026-06-30T12:00:00Z')).toBe(2);
      expect(await remainingDays()).toEqual(['2026-05-31', '2026-06-28']);
    });
  });

  describe('sessions.cleanup', () => {
    it('deletes expired sessions only', async () => {
      await db.insert(sessions).values([
        { userId, tokenHash: 'expired', expiresAt: new Date('2026-05-01T00:00:00Z') },
        { userId, tokenHash: 'valid', expiresAt: new Date('2026-07-01T00:00:00Z') },
      ]);
      expect(await runSessionCleanup(jobContext(db, new Date('2026-06-01T00:00:00Z')))).toBe(1);
      const left = await db.select({ t: sessions.tokenHash }).from(sessions);
      expect(left.map((s) => s.t)).toEqual(['valid']);
    });
  });
});
