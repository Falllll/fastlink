import { and, between, eq } from 'drizzle-orm';
import {
  addDays,
  dayRange,
  dayStart,
  type DeviceCounts,
  type LinkStats,
  type LinkStatsQuery,
} from '@fastlink/shared';
import type { Db } from '../db/client.js';
import { linkDailyStats, links } from '../db/schema.js';
import { errors } from '../lib/errors.js';
import { readRollupWatermark } from '../jobs/stats-rollup.js';
import { computeDailyStats, normalizeDevices, TOP_REFERRERS, type DailyStatsRow } from '../stats/aggregate.js';

/**
 * Stats for one of the user's links. Days up to the rollup watermark come from
 * `link_daily_stats`; later days (today, and yesterday until the rollup has run) are computed
 * live from raw clicks with the same aggregation, so both halves use one definition.
 */
export async function getOwnLinkStats(db: Db, userId: string, linkId: string, query: LinkStatsQuery): Promise<LinkStats> {
  const { from, to } = query;

  // One transaction: the watermark and the rows it splits are read together.
  const days = await db.transaction(async (tx) => {
    const [link] = await tx
      .select({ id: links.id })
      .from(links)
      .where(and(eq(links.id, linkId), eq(links.userId, userId)))
      .limit(1);
    if (!link) throw errors.notFound('Link not found');

    const watermark = await readRollupWatermark(tx);
    const rows: DailyStatsRow[] = [];

    const rolledTo = watermark && watermark < to ? watermark : to;
    if (watermark && from <= rolledTo) {
      const stored = await tx
        .select()
        .from(linkDailyStats)
        .where(and(eq(linkDailyStats.linkId, linkId), between(linkDailyStats.day, from, rolledTo)));
      for (const s of stored) {
        rows.push({
          linkId: s.linkId,
          day: s.day,
          clicks: s.clicks,
          uniqueVisitors: s.uniqueVisitors,
          topReferrers: s.topReferrers,
          devices: normalizeDevices(s.devices),
        });
      }
    }

    const liveFrom = watermark && addDays(watermark, 1) > from ? addDays(watermark, 1) : from;
    if (liveFrom <= to) {
      rows.push(...(await computeDailyStats(tx, [linkId], dayStart(liveFrom), dayStart(addDays(to, 1)))));
    }
    return rows;
  });

  return buildLinkStats(query, days);
}

/** Merge per-day rows into the response shape: zero-filled days, summed devices, merged referrers. */
export function buildLinkStats({ from, to, includeBots }: LinkStatsQuery, rows: readonly DailyStatsRow[]): LinkStats {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const devices: DeviceCounts = { mobile: 0, desktop: 0, bot: 0, other: 0 };
  const referrers = new Map<string, number>();
  let total = 0;

  const daily = dayRange(from, to).map((day) => {
    const r = byDay.get(day);
    if (!r) return { day, clicks: 0, uniqueVisitors: 0 };
    devices.mobile += r.devices.mobile;
    devices.desktop += r.devices.desktop;
    devices.bot += r.devices.bot;
    devices.other += r.devices.other;
    for (const ref of r.topReferrers) referrers.set(ref.host, (referrers.get(ref.host) ?? 0) + ref.clicks);
    const clicks = includeBots ? r.clicks : r.clicks - r.devices.bot;
    total += clicks;
    return { day, clicks, uniqueVisitors: r.uniqueVisitors };
  });

  const topReferrers = [...referrers]
    .map(([host, clicks]) => ({ host, clicks }))
    .sort((a, b) => b.clicks - a.clicks || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0))
    .slice(0, TOP_REFERRERS);

  return { from, to, includeBots, totals: { clicks: total }, daily, devices, topReferrers };
}
