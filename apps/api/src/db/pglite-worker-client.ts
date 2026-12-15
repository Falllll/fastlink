import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { FromWorker, PgliteWorkerData, ToWorker } from './pglite-worker.js';

export interface PgliteWorkerHandle {
  /** TCP port the worker's pglite-socket server listens on (127.0.0.1). */
  readonly port: number;
  /** False once the worker thread has exited (crash or close). */
  readonly alive: boolean;
  /** Stop the socket server, close PGlite (flushes it to disk) and wait for the thread to exit. */
  close(): Promise<void>;
}

export interface StartPgliteWorkerOptions {
  dataDir: string;
  /** Called if the worker dies unexpectedly (not after close()). */
  onUnexpectedExit?: (info: { code: number; error?: Error }) => void;
  /** How long to wait for PGlite to start (opening a large data dir takes a while). */
  startTimeoutMs?: number;
  closeTimeoutMs?: number;
}

/**
 * The worker's entry. Built code (dist/*.js) runs the compiled worker directly. Source (*.ts,
 * under tsx or vitest) needs TypeScript support in the new thread, and Node 22 neither inherits
 * the parent's loader hooks nor runs `--import` from a worker's execArgv (verified), so a small
 * eval bootstrap loads the entry through tsx's `tsImport` (tsx is a devDependency: source only).
 */
function workerEntry(): { entry: string | URL; eval: boolean } {
  const ext = extname(fileURLToPath(import.meta.url));
  const url = new URL(`./pglite-worker${ext}`, import.meta.url);
  if (ext !== '.ts') return { entry: url, eval: false };
  const href = JSON.stringify(url.href);
  return {
    entry: `import('tsx/esm/api').then((m) => m.tsImport(${href}, ${href}))`,
    eval: true,
  };
}

/** Start the PGlite worker thread and wait until its socket server listens. */
export function startPgliteWorker(opts: StartPgliteWorkerOptions): Promise<PgliteWorkerHandle> {
  const { entry, eval: isEval } = workerEntry();
  const data: PgliteWorkerData = { dataDir: opts.dataDir };
  const worker = new Worker(entry, { workerData: data, eval: isEval });

  let alive = true;
  let closing = false;
  let lastError: Error | undefined;
  const exited = new Promise<number>((resolve) => {
    worker.once('exit', (code) => {
      alive = false;
      if (!closing) opts.onUnexpectedExit?.({ code, ...(lastError ? { error: lastError } : {}) });
      resolve(code);
    });
  });
  worker.on('error', (err) => {
    lastError = err;
  });

  return new Promise<PgliteWorkerHandle>((resolve, reject) => {
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error('PGlite worker did not start in time'));
    }, opts.startTimeoutMs ?? 60_000);

    const onStartupExit = (code: number): void => {
      clearTimeout(timer);
      reject(lastError ?? new Error(`PGlite worker exited during startup (code ${code})`));
    };
    worker.once('exit', onStartupExit);

    const onStartupMessage = (msg: FromWorker): void => {
      if (msg.type === 'error') {
        clearTimeout(timer);
        worker.off('exit', onStartupExit);
        void worker.terminate();
        reject(new Error(`PGlite worker failed to start: ${msg.message}`));
        return;
      }
      if (msg.type !== 'ready') return;
      clearTimeout(timer);
      worker.off('exit', onStartupExit);
      worker.off('message', onStartupMessage);

      const port = msg.port;
      resolve({
        port,
        get alive() {
          return alive;
        },
        async close() {
          if (closing) {
            await exited;
            return;
          }
          closing = true;
          if (!alive) return;
          const done = new Promise<void>((res, rej) => {
            worker.on('message', (m: FromWorker) => {
              if (m.type === 'closed') res();
              else if (m.type === 'error') rej(new Error(`PGlite worker close failed: ${m.message}`));
            });
            void exited.then(() => res());
          });
          worker.postMessage({ type: 'close' } satisfies ToWorker);
          const timeout = new Promise<'timeout'>((res) => setTimeout(() => res('timeout'), opts.closeTimeoutMs ?? 30_000).unref());
          const result = await Promise.race([done.then(() => 'ok' as const), timeout]);
          if (result === 'timeout') {
            await worker.terminate();
            throw new Error('PGlite worker did not close in time; terminated');
          }
          await exited;
        },
      });
    };
    worker.on('message', onStartupMessage);
  });
}
