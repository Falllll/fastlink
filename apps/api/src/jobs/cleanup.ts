import { sql, type SQL } from 'drizzle-orm';
import { addDays, dayStart, utcDay } from '@fastlink/shared';
import { rowsOf } from '../lib/db-rows.js';
import { yieldToEventLoop, type JobContext } from './context.js';
import { readRollupWatermark } from './stats-rollup.js';

/** Rows deleted per statement; small enough that one batch never stalls PGlite for long. */
export const DELETE_BATCH = 5_000;

/**
 * Delete matching rows in batches of {@link DELETE_BATCH}, yielding between batches.
 * `table` and `where` are trusted SQL built in this module, never user input.
 */
async function deleteInBatches(ctx: JobContext, table: SQL, where: SQL): Promise<number> {
  let total = 0;
  for (;;) {
    if (ctx.signal?.aborted) break;
    const [row] = rowsOf<{ n: number }>(
      await ctx.db.execute(sql`
        with deleted as (
          delete from ${table} where id in (select id from ${table} where ${where} limit ${DELETE_BATCH})
          returning 1
        )
        select count(*)::int as n from deleted
      `),
    );
    const n = row?.n ?? 0;
    total += n;
    if (n < DELETE_BATCH) break;
    await yieldToEventLoop();
  }
  return total;
}

/**
 * The first day whose raw clicks must be kept: everything before it is both older than the
 * retention window and already rolled up. Null when nothing may be deleted (no rollup yet).
 */
export function retentionCutoffDay(today: string, retentionDays: number, watermark: string | null): string | null {
  if (!watermark) return null;
  const byAge = addDays(today, -retentionDays);
  const byRollup = addDays(watermark, 1);
  return byAge < byRollup ? byAge : byRollup;
}

/** clicks.retention: delete raw clicks older than the retention window, only for rolled-up days. */
export async function runClickRetention(ctx: JobContext, opts: { retentionDays: number }): Promise<number> {
  const cutoffDay = retentionCutoffDay(utcDay(ctx.now()), opts.retentionDays, await readRollupWatermark(ctx.db));
  if (!cutoffDay) return 0;
  const cutoff = dayStart(cutoffDay).toISOString();
  const deleted = await deleteInBatches(ctx, sql`clicks`, sql`clicked_at < ${cutoff}::timestamptz`);
  if (deleted > 0) ctx.logger.info({ job: 'clicks.retention', deleted, before: cutoffDay }, 'raw clicks deleted');
  return deleted;
}

/** sessions.cleanup: delete expired sessions. */
export async function runSessionCleanup(ctx: JobContext): Promise<number> {
  const now = ctx.now().toISOString();
  const deleted = await deleteInBatches(ctx, sql`sessions`, sql`expires_at < ${now}::timestamptz`);
  if (deleted > 0) ctx.logger.info({ job: 'sessions.cleanup', deleted }, 'expired sessions deleted');
  return deleted;
}
