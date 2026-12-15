import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobRunner, type Job } from '../src/jobs/job-runner.js';
import { createTestApp } from './helpers.js';
import { silentLogger } from './stats-helpers.js';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('JobRunner', () => {
  let runner: JobRunner | undefined;
  afterEach(async () => {
    await runner?.stop();
    runner = undefined;
  });

  it('runs every job on start, then again after the interval', async () => {
    const order: string[] = [];
    const jobs: Job[] = ['a', 'b'].map((name) => ({ name, run: async () => void order.push(name) }));
    runner = new JobRunner(jobs, 30, silentLogger);
    runner.start();
    await tick(5);
    expect(order).toEqual(['a', 'b']);
    await tick(60);
    expect(order.slice(0, 4)).toEqual(['a', 'b', 'a', 'b']);
  });

  it('never overlaps runs, even when a run is slower than the interval', async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    runner = new JobRunner(
      [
        {
          name: 'slow',
          run: async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            await tick(40);
            active--;
            runs++;
          },
        },
      ],
      5,
      silentLogger,
    );
    runner.start();
    await tick(150);
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(maxActive).toBe(1);
  });

  it('logs a failing job and still runs the others', async () => {
    const error = vi.fn();
    const ran = vi.fn();
    runner = new JobRunner(
      [
        { name: 'broken', run: () => Promise.reject(new Error('boom')) },
        { name: 'fine', run: async () => ran() },
      ],
      1_000,
      { ...silentLogger, error },
    );
    runner.start();
    await tick(5);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ job: 'broken' }), 'job failed');
    expect(ran).toHaveBeenCalledOnce();
  });

  it('stop() aborts the running job and waits for it to finish', async () => {
    let finished = false;
    let sawAbort = false;
    runner = new JobRunner(
      [
        {
          name: 'long',
          run: async (signal) => {
            while (!signal.aborted) await tick(2);
            sawAbort = true;
            await tick(10);
            finished = true;
          },
        },
      ],
      1_000,
      silentLogger,
    );
    runner.start();
    await tick(5);
    await runner.stop();
    expect(sawAbort).toBe(true);
    expect(finished).toBe(true);
  });

  it('starts with the app and stops on close when enabled', async () => {
    const ctx = await createTestApp({ STATS_JOBS_ENABLED: 'true' });
    // On an empty database every job is a no-op; close() must wait for the run and not hang.
    await ctx.close();
  });
});
