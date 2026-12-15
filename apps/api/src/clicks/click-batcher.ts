import type { ClickEvent, ClickSink } from './click-sink.js';

/** Writes one batch atomically (all rows or none). */
export type ClickBatchWriter = (batch: ClickEvent[]) => Promise<void>;

export interface ClickBatcherLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface ClickBatcherOptions {
  write: ClickBatchWriter;
  /** Flush as soon as this many clicks are buffered (and never write more in one batch). */
  maxBatch: number;
  /** Flush at least this often while clicks are buffered, in milliseconds. */
  flushIntervalMs: number;
  /** Clicks beyond this many buffered are dropped, so a stuck database cannot exhaust memory. */
  maxBuffer: number;
  /** Attempts per batch before its clicks are dropped. */
  maxAttempts?: number;
  logger?: ClickBatcherLogger;
}

export interface ClickBatcherStats {
  accepted: number;
  written: number;
  /** Dropped because the buffer was full. */
  droppedFull: number;
  /** Dropped after the batch failed `maxAttempts` times. */
  droppedFailed: number;
  failedFlushes: number;
}

interface Pending {
  event: ClickEvent;
  attempts: number;
}

const silentLogger: ClickBatcherLogger = { warn: () => {}, error: () => {} };

/**
 * In-process click buffer: the redirect pushes, a timer (or a full batch) flushes with one
 * multi-row INSERT. Flushes are serialised, so batches never overlap.
 *
 * Delivery: a batch is written in one transaction, so a failed attempt writes nothing and is
 * retried. A crash loses what is still buffered; a commit whose acknowledgement is lost can be
 * retried and counted twice (at-least-once for flushed clicks).
 */
export class ClickBatcher implements ClickSink {
  readonly stats: ClickBatcherStats = { accepted: 0, written: 0, droppedFull: 0, droppedFailed: 0, failedFlushes: 0 };
  private buffer: Pending[] = [];
  private chain: Promise<void> = Promise.resolve();
  private flushQueued = false;
  private readonly timer: NodeJS.Timeout;
  private readonly maxAttempts: number;
  private readonly logger: ClickBatcherLogger;
  private closed = false;
  private lastFullWarning = 0;
  /** After a failed write, size-triggered flushes wait until this time; the timer still retries. */
  private backoffUntil = 0;

  constructor(private readonly opts: ClickBatcherOptions) {
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.logger = opts.logger ?? silentLogger;
    this.timer = setInterval(() => {
      if (this.buffer.length > 0) void this.flush();
    }, opts.flushIntervalMs);
    this.timer.unref(); // never keep the process alive just for the timer
  }

  get buffered(): number {
    return this.buffer.length;
  }

  push(event: ClickEvent): void {
    if (this.closed || this.buffer.length >= this.opts.maxBuffer) {
      this.stats.droppedFull++;
      const now = Date.now();
      if (now - this.lastFullWarning > 10_000) {
        this.lastFullWarning = now;
        this.logger.warn({ dropped: this.stats.droppedFull, closed: this.closed }, 'click buffer full, dropping clicks');
      }
      return;
    }
    this.buffer.push({ event, attempts: 0 });
    this.stats.accepted++;
    this.maybeFlushFullBatch();
  }

  private maybeFlushFullBatch(): void {
    if (this.buffer.length >= this.opts.maxBatch && !this.flushQueued && Date.now() >= this.backoffUntil) {
      void this.flush();
    }
  }

  /** Write one batch (up to maxBatch). Resolves when it is done; never rejects. */
  flush(): Promise<void> {
    this.flushQueued = true;
    this.chain = this.chain.then(() => {
      this.flushQueued = false;
      return this.writeOneBatch();
    });
    return this.chain;
  }

  async close(): Promise<void> {
    if (this.closed) return this.chain;
    this.closed = true;
    clearInterval(this.timer);
    // Keep flushing until the buffer is empty; every failing batch eventually hits maxAttempts.
    while (this.buffer.length > 0) await this.flush();
  }

  private async writeOneBatch(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer.splice(0, this.opts.maxBatch);
    try {
      await this.opts.write(batch.map((p) => p.event));
      this.stats.written += batch.length;
    } catch (err) {
      this.stats.failedFlushes++;
      const retry = batch.filter((p) => ++p.attempts < this.maxAttempts);
      // Put retries back at the front, without exceeding the buffer limit.
      const room = Math.max(0, this.opts.maxBuffer - this.buffer.length);
      const requeued = retry.slice(0, room);
      const dropped = batch.length - requeued.length;
      this.stats.droppedFailed += dropped;
      this.buffer.unshift(...requeued);
      this.logger.error({ err, batch: batch.length, requeued: requeued.length, dropped }, 'click batch write failed');
      // Let the timer retry, so a broken database is not hammered by size-triggered flushes.
      this.backoffUntil = Date.now() + this.opts.flushIntervalMs;
      return;
    }
    // A backlog of full batches drains straight away instead of one batch per timer tick.
    this.maybeFlushFullBatch();
  }
}
