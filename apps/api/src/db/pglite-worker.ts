/**
 * Worker-thread entry for PGLITE_MODE=worker. This thread owns the PGlite instance (Postgres in
 * WASM) and serves it over the Postgres wire protocol with @electric-sql/pglite-socket on
 * 127.0.0.1 (OS-assigned port, one connection). The api thread talks to it through the regular
 * postgres-js driver, so query execution no longer blocks the api's event loop.
 *
 * Protocol with the parent (see pglite-worker-client.ts):
 *   worker -> parent: { type: 'ready', port } | { type: 'closed' } | { type: 'error', message }
 *   parent -> worker: { type: 'close' }
 */
import { mkdirSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

export interface PgliteWorkerData {
  /** PGlite data directory (absolute) or `memory://`. */
  dataDir: string;
}

export type FromWorker = { type: 'ready'; port: number } | { type: 'closed' } | { type: 'error'; message: string };
export type ToWorker = { type: 'close' };

if (!parentPort) throw new Error('pglite-worker must run in a worker thread');
const parent = parentPort;
const { dataDir } = workerData as PgliteWorkerData;

function send(msg: FromWorker): void {
  parent.postMessage(msg);
}

try {
  if (!dataDir.startsWith('memory://')) mkdirSync(dataDir, { recursive: true });
  const db = await PGlite.create(dataDir);
  // One connection: the api uses postgres-js with max 1, and a second client must not be able to
  // join in the middle of the api's transactions.
  const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 1 });
  await server.start();
  const port = Number(server.getServerConn().split(':').pop());

  let closing = false;
  parent.on('message', (msg: ToWorker) => {
    if (msg.type !== 'close' || closing) return;
    closing = true;
    void (async () => {
      try {
        await server.stop();
        await db.close();
        send({ type: 'closed' });
      } catch (err) {
        send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      } finally {
        parent.close(); // lets the thread exit
      }
    })();
  });

  send({ type: 'ready', port });
} catch (err) {
  send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  parent.close();
}
