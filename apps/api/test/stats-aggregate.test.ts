import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../src/db/client.js';
import { computeDailyStats, normalizeDevices, upsertDailyStats } from '../src/stats/aggregate.js';
import { clicksOn, insertClicks, insertLinks, insertUser } from './stats-helpers.js';

describe('stats aggregation edges', () => {
  let database: Database;
  beforeAll(async () => {
    database = createDatabase({ pgliteDir: 'memory://' });
    await database.migrate();
  });
  afterAll(async () => {
    await database.close();
  });

  it('fills missing device classes with 0 (rows rolled up before a class existed, or no clicks)', () => {
    expect(normalizeDevices(null)).toEqual({ mobile: 0, desktop: 0, bot: 0, other: 0 });
    expect(normalizeDevices({ bot: 2 })).toEqual({ mobile: 0, desktop: 0, bot: 2, other: 0 });
  });

  it('returns nothing for an empty link list or an empty/inverted range, without querying', async () => {
    const day = new Date('2026-12-14T00:00:00Z');
    const next = new Date('2026-12-15T00:00:00Z');
    expect(await computeDailyStats(database.db, [], day, next)).toEqual([]);
    expect(await computeDailyStats(database.db, ['00000000-0000-0000-0000-000000000000'], next, day)).toEqual([]);
    expect(await computeDailyStats(database.db, ['00000000-0000-0000-0000-000000000000'], day, day)).toEqual([]);
    expect(await upsertDailyStats(database.db, [], day, next)).toBe(0);
  });

  it('writes nothing for links without clicks in the range, and one row per link-day otherwise', async () => {
    const userId = await insertUser(database.db);
    const [busy, idle] = await insertLinks(database.db, userId, 2);
    await insertClicks(database.db, busy!, clicksOn('2026-12-14', 3));
    const from = new Date('2026-12-14T00:00:00Z');
    const to = new Date('2026-12-15T00:00:00Z');
    expect(await upsertDailyStats(database.db, [idle!], from, to)).toBe(0);
    expect(await upsertDailyStats(database.db, [busy!, idle!], from, to)).toBe(1);
    const live = await computeDailyStats(database.db, [busy!, idle!], from, to);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ linkId: busy, day: '2026-12-14', clicks: 3 });
  });
});
