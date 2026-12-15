import type { JobLogger } from './context.js';

export interface Job {
  name: string;
  run(signal: AbortSignal): Promise<unknown>;
}

/**
 * Runs a list of jobs on start and then every `intervalMs`, inside the api process.
 *
 * - Runs never overlap: the next run is scheduled only after the previous one finished.
 * - The timer is unref'd, so it never keeps the process alive on its own.
 * - One failing job is logged and does not stop the others or later runs.
 * - `stop()` aborts the current run at its next chunk boundary and waits for it, so the caller
 *   can close the database afterwards.
 */
export class JobRunner {
  private timer: NodeJS.Timeout | undefined;
  private current: Promise<void> | undefined;
  private readonly abort = new AbortController();
  private started = false;

  constructor(
    private readonly jobs: readonly Job[],
    private readonly intervalMs: number,
    private readonly logger: JobLogger,
  ) {}

  start(): void {
    if (this.started || this.abort.signal.aborted) return;
    this.started = true;
    this.tick();
  }

  async stop(): Promise<void> {
    this.abort.abort();
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.current;
  }

  private tick(): void {
    this.current = this.runAll().finally(() => {
      this.current = undefined;
      if (this.abort.signal.aborted) return;
      this.timer = setTimeout(() => this.tick(), this.intervalMs);
      this.timer.unref();
    });
  }

  private async runAll(): Promise<void> {
    for (const job of this.jobs) {
      if (this.abort.signal.aborted) return;
      const started = performance.now();
      try {
        await job.run(this.abort.signal);
      } catch (err) {
        this.logger.error({ err, job: job.name, ms: Math.round(performance.now() - started) }, 'job failed');
      }
    }
  }
}
