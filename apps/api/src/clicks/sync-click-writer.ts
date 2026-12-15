import type { Db } from '../db/client.js';
import type { ClickEvent } from './click-sink.js';
import { writeClickBatch } from './click-writer.js';

/**
 * BENCHMARK ONLY (`CLICK_SINK=sync`). Writes each click inside the redirect request: one
 * transaction with one INSERT and one `total_clicks` UPDATE, awaited before the 302.
 *
 * This deliberately breaks the "no database write in the request path" rule. It exists only to
 * measure the "sync DB write vs queued clicks" row of the load-test table; the default
 * (`batched`) uses the in-process ClickBatcher.
 */
export class SyncClickWriter {
  constructor(private readonly db: Db) {}

  record(event: ClickEvent): Promise<void> {
    return writeClickBatch(this.db, [event]);
  }
}
