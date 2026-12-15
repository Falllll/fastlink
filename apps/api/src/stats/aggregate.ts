import { sql, type SQL } from 'drizzle-orm';
import type { DeviceCounts, ReferrerCount } from '@fastlink/shared';
import { pgArrayLiteral } from '../clicks/click-writer.js';
import type { Db } from '../db/client.js';
import { rowsOf } from '../lib/db-rows.js';

/** How many referrer hosts are kept per link and day (and returned over a range). */
export const TOP_REFERRERS = 10;

/** One link's numbers for one UTC day, as stored in `link_daily_stats`. */
export interface DailyStatsRow {
  linkId: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  /** All clicks, bots included. */
  clicks: number;
  /** Distinct ip_hash over non-bot clicks with an ip_hash. */
  uniqueVisitors: number;
  /** Top referrer hosts by clicks over non-bot clicks with a host. */
  topReferrers: ReferrerCount[];
  /** Clicks per device class, bots included. */
  devices: DeviceCounts;
}

/**
 * THE definition of the daily numbers, used both by the rollup (stored in `link_daily_stats`) and
 * by the stats endpoint for days not rolled up yet, so the two can never drift:
 *
 * - clicks          = all clicks, bots included
 * - devices         = clicks per device class, bots included
 * - unique_visitors = count(distinct ip_hash) over non-bot clicks with a non-null ip_hash
 * - top_referrers   = top 10 referrer_host by clicks over non-bot clicks with a non-null host
 *
 * Days are UTC. Returns one row per (link, day) that has at least one click in [from, to).
 * Columns: link_id, day (text), clicks, unique_visitors, top_referrers (jsonb), devices (jsonb).
 */
export function dailyStatsQuery(linkIds: readonly string[], from: Date, to: Date): SQL {
  return sql`
    with c as (
      select link_id, (clicked_at at time zone 'UTC')::date as day, device, referrer_host, ip_hash
      from clicks
      where link_id = any(${pgArrayLiteral(linkIds)}::uuid[])
        and clicked_at >= ${from.toISOString()}::timestamptz
        and clicked_at < ${to.toISOString()}::timestamptz
    ),
    per_day as (
      select link_id, day,
        count(*)::int as clicks,
        count(distinct ip_hash) filter (where device <> 'bot')::int as unique_visitors,
        jsonb_build_object(
          'mobile', count(*) filter (where device = 'mobile'),
          'desktop', count(*) filter (where device = 'desktop'),
          'bot', count(*) filter (where device = 'bot'),
          'other', count(*) filter (where device = 'other')
        ) as devices
      from c
      group by link_id, day
    ),
    referrers as (
      select link_id, day, referrer_host as host, count(*)::int as clicks,
        row_number() over (partition by link_id, day order by count(*) desc, referrer_host) as rank
      from c
      where device <> 'bot' and referrer_host is not null
      group by link_id, day, referrer_host
    ),
    -- Grouped and joined, not a correlated subquery: that re-scanned c once per (link, day).
    top_referrers as (
      select link_id, day,
        jsonb_agg(jsonb_build_object('host', host, 'clicks', clicks) order by rank) as top_referrers
      from referrers
      where rank <= ${TOP_REFERRERS}
      group by link_id, day
    )
    select p.link_id, p.day::text as day, p.clicks, p.unique_visitors, p.devices,
      coalesce(t.top_referrers, '[]'::jsonb) as top_referrers
    from per_day p
    left join top_referrers t on t.link_id = p.link_id and t.day = p.day
  `;
}

interface RawDailyRow {
  link_id: string;
  day: string;
  clicks: number;
  unique_visitors: number;
  top_referrers: ReferrerCount[];
  devices: Partial<DeviceCounts>;
}

export function normalizeDevices(d: Partial<DeviceCounts> | null | undefined): DeviceCounts {
  return { mobile: d?.mobile ?? 0, desktop: d?.desktop ?? 0, bot: d?.bot ?? 0, other: d?.other ?? 0 };
}

/** Run {@link dailyStatsQuery} and return typed rows (the live path). */
export async function computeDailyStats(
  db: Db,
  linkIds: readonly string[],
  from: Date,
  to: Date,
): Promise<DailyStatsRow[]> {
  if (linkIds.length === 0 || from >= to) return [];
  const rows = rowsOf<RawDailyRow>(await db.execute(dailyStatsQuery(linkIds, from, to)));
  return rows.map((r) => ({
    linkId: r.link_id,
    day: r.day,
    clicks: r.clicks,
    uniqueVisitors: r.unique_visitors,
    topReferrers: r.top_referrers,
    devices: normalizeDevices(r.devices),
  }));
}

/**
 * Upsert {@link dailyStatsQuery} into `link_daily_stats` in one statement (the rollup path).
 * Returns the number of rows written.
 */
export async function upsertDailyStats(db: Db, linkIds: readonly string[], from: Date, to: Date): Promise<number> {
  if (linkIds.length === 0) return 0;
  const [row] = rowsOf<{ n: number }>(
    await db.execute(sql`
      with written as (
        insert into link_daily_stats (link_id, day, clicks, unique_visitors, top_referrers, devices)
        select s.link_id, s.day::date, s.clicks, s.unique_visitors, s.top_referrers, s.devices
        from (${dailyStatsQuery(linkIds, from, to)}) s
        on conflict (link_id, day) do update set
          clicks = excluded.clicks,
          unique_visitors = excluded.unique_visitors,
          top_referrers = excluded.top_referrers,
          devices = excluded.devices
        returning 1
      )
      select count(*)::int as n from written
    `),
  );
  return row?.n ?? 0;
}
