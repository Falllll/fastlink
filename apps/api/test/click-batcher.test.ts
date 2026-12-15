import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClickBatcher, type ClickBatcherOptions } from '../src/clicks/click-batcher.js';
import type { ClickEvent } from '../src/clicks/click-sink.js';

const click = (n = 0): ClickEvent => ({
  linkId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  clickedAt: new Date(),
  referrerHost: null,
  device: 'desktop',
  ipHash: null,
});

function recorder(failTimes = 0) {
  const batches: ClickEvent[][] = [];
  let failures = failTimes;
  const write = vi.fn(async (batch: ClickEvent[]) => {
    if (failures > 0) {
      failures--;
      throw new Error('db down');
    }
    batches.push(batch);
  });
  return { batches, write };
}

let batcher: ClickBatcher | undefined;
function make(opts: Partial<ClickBatcherOptions> & Pick<ClickBatcherOptions, 'write'>): ClickBatcher {
  batcher = new ClickBatcher({ maxBatch: 3, flushIntervalMs: 60_000, maxBuffer: 10, ...opts });
  return batcher;
}

afterEach(async () => {
  await batcher?.close();
  batcher = undefined;
  vi.useRealTimers();
});

describe('ClickBatcher', () => {
  it('flushes as soon as a full batch is buffered, as one write', async () => {
    const { batches, write } = recorder();
    const b = make({ write });
    b.push(click(1));
    b.push(click(2));
    expect(write).not.toHaveBeenCalled();
    b.push(click(3));
    await vi.waitFor(() => expect(batches).toHaveLength(1));
    expect(batches[0]).toHaveLength(3);
    expect(b.stats.written).toBe(3);
  });

  it('flushes a partial batch on the timer', async () => {
    vi.useFakeTimers();
    const { batches, write } = recorder();
    const b = make({ write, flushIntervalMs: 1_000 });
    b.push(click(1));
    await vi.advanceTimersByTimeAsync(999);
    expect(batches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toEqual([[expect.objectContaining({ linkId: click(1).linkId })]]);
  });

  it('never writes more than maxBatch rows at once and drains a backlog', async () => {
    const { batches, write } = recorder();
    const b = make({ write, maxBatch: 2, maxBuffer: 100 });
    for (let i = 0; i < 7; i++) b.push(click(i));
    await b.close();
    expect(batches.map((x) => x.length)).toEqual([2, 2, 2, 1]);
  });

  it('drops clicks when the buffer is full instead of growing', () => {
    const { write } = recorder();
    const b = make({ write, maxBatch: 100, maxBuffer: 5 });
    for (let i = 0; i < 8; i++) b.push(click(i));
    expect(b.buffered).toBe(5);
    expect(b.stats).toMatchObject({ accepted: 5, droppedFull: 3 });
  });

  it('retries a failed batch and does not lose or duplicate it', async () => {
    const { batches, write } = recorder(1);
    const b = make({ write, maxBatch: 10 });
    b.push(click(1));
    b.push(click(2));
    await b.flush(); // fails, clicks go back to the buffer
    expect(b.buffered).toBe(2);
    await b.flush(); // succeeds
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(2);
    expect(b.stats).toMatchObject({ written: 2, failedFlushes: 1, droppedFailed: 0 });
  });

  it('drops a batch after maxAttempts failures, and flush() never rejects', async () => {
    const { write } = recorder(Infinity);
    const logger = { warn: vi.fn(), error: vi.fn() };
    const b = make({ write, maxBatch: 10, maxAttempts: 3, logger });
    b.push(click(1));
    await expect(b.flush()).resolves.toBeUndefined();
    await b.flush();
    await b.flush();
    expect(b.buffered).toBe(0);
    expect(b.stats).toMatchObject({ written: 0, failedFlushes: 3, droppedFailed: 1 });
    expect(logger.error).toHaveBeenCalledTimes(3);
  });

  it('does not start size-triggered flushes right after a failure', async () => {
    const { write } = recorder(1);
    const b = make({ write, maxBatch: 2, maxBuffer: 100, flushIntervalMs: 60_000 });
    b.push(click(1));
    b.push(click(2)); // size flush -> fails
    await vi.waitFor(() => expect(b.stats.failedFlushes).toBe(1));
    b.push(click(3));
    b.push(click(4));
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1); // waiting for the timer, not hammering the database
  });

  it('flushes everything on close and rejects pushes afterwards', async () => {
    const { batches, write } = recorder();
    const b = make({ write, maxBatch: 100 });
    b.push(click(1));
    b.push(click(2));
    await b.close();
    expect(batches.flat()).toHaveLength(2);
    b.push(click(3));
    expect(b.buffered).toBe(0);
    expect(b.stats.droppedFull).toBe(1);
  });

  it('serialises flushes so batches never overlap', async () => {
    let active = 0;
    let maxActive = 0;
    const write = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    };
    const b = make({ write, maxBatch: 1, maxBuffer: 100 });
    for (let i = 0; i < 5; i++) b.push(click(i));
    await b.close();
    expect(maxActive).toBe(1);
  });
});
