import { asc, gt, sql } from 'drizzle-orm';
import { addDays, dayStart, utcDay } from '@fastlink/shared';
import type { Db } from '../db/client.js';
import { links } from '../db/schema.js';
import { rowsOf } from '../lib/db-rows.js';
import { upsertDailyStats } from '../stats/aggregate.js';
import { readJobState, writeJobState, yieldToEventLoop, type JobContext } from './context.js';

/** job_state key holding the last UTC day that is fully rolled up (YYYY-MM-DD). */
export const ROLLUP_WATERMARK = 'stats.rollup.watermark';

/**
 * A day is only rolled up this long after it ended, so clicks still sitting in the batcher at
 * midnight (flushed within ~1 s) are in the database before their day is summarised.
 */
export const ROLLUP_GRACE_MS = 5 * 60_000;

export function readRollupWatermark(db: Db): Promise<string | null> {
  return readJobState(db, ROLLUP_WATERMARK);
}

/** The latest day that may be rolled up at `now`: yesterday, once the grace period has passed. */
export function lastRollableDay(now: Date): string {
  return addDays(utcDay(new Date(now.getTime() - ROLLUP_GRACE_MS)), -1);
}

export interface RollupDayResult {
  day: string;
  rows: number;
  chunks: number;
  totalMs: number;
  longestChunkMs: number;
}

/**
 * stats.rollup: summarise every complete UTC day after the watermark (or, without one, from the
 * earliest raw click) up to yesterday into `link_daily_stats`. Today is never rolled up.
 *
 * Per day, links are processed in keyset-ordered chunks, one transaction per chunk, yielding to
 * the event loop between chunks: with PGlite the database runs on the api's own thread, so one
 * giant INSERT ... SELECT over a whole day would stall every redirect. The watermark moves only
 * after a whole day is done; a crash mid-day redoes that day and the upsert makes that safe.
 */
export async function runStatsRollup(ctx: JobContext, opts: { linkChunk: number }): Promise<RollupDayResult[]> {
  const { db, logger, signal } = ctx;
  const last = lastRollableDay(ctx.now());
  const watermark = await readRollupWatermark(db);
  const first = watermark ? addDays(watermark, 1) : await earliestClickDay(db);
  const done: RollupDayResult[] = [];
  if (!first) return done;

  for (let day = first; day <= last; day = addDays(day, 1)) {
    if (signal?.aborted) break;
    const result = await rollupDay(ctx, day, opts.linkChunk);
    if (!result) break; // aborted mid-day: the watermark stays, the day is redone next run
    await writeJobState(db, ROLLUP_WATERMARK, day);
    logger.info({ job: 'stats.rollup', ...result }, 'stats rollup: day done');
    done.push(result);
  }
  return done;
}

async function rollupDay(ctx: JobContext, day: string, linkChunk: number): Promise<RollupDayResult | null> {
  const { db, signal } = ctx;
  const from = dayStart(day);
  const to = dayStart(addDays(day, 1));
  const started = performance.now();
  let rows = 0;
  let chunks = 0;
  let longestChunkMs = 0;
  let afterId: string | null = null;

  for (;;) {
    if (signal?.aborted) return null;
    const chunkStarted = performance.now();
    const { ids, written } = await db.transaction(async (tx) => {
      // Every link, not only those created before the day ended: clicks are stamped by the api's
      // clock and created_at by the database's, so near midnight that filter could drop clicks.
      const chunk = await tx
        .select({ id: links.id })
        .from(links)
        .where(afterId ? gt(links.id, afterId) : undefined)
        .orderBy(asc(links.id))
        .limit(linkChunk);
      const chunkIds = chunk.map((l) => l.id);
      return { ids: chunkIds, written: await upsertDailyStats(tx, chunkIds, from, to) };
    });
    if (ids.length === 0) break;
    chunks++;
    rows += written;
    longestChunkMs = Math.max(longestChunkMs, performance.now() - chunkStarted);
    afterId = ids[ids.length - 1] ?? null;
    if (ids.length < linkChunk) break;
    await yieldToEventLoop();
  }

  return {
    day,
    rows,
    chunks,
    totalMs: Math.round(performance.now() - started),
    longestChunkMs: Math.round(longestChunkMs),
  };
}

async function earliestClickDay(db: Db): Promise<string | null> {
  const [row] = rowsOf<{ day: string | null }>(
    await db.execute(sql`select (min(clicked_at) at time zone 'UTC')::date::text as day from clicks`),
  );
  return row?.day ?? null;
}
