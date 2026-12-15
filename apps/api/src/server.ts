import { buildApp } from './app.js';
import { loadConfig, loadDotEnv } from './config.js';
import { openDatabase } from './db/client.js';

loadDotEnv();
const config = loadConfig();
const database = await openDatabase({
  ...config,
  onWorkerExit: ({ code, error }) => {
    // /health turns 503 once the worker is gone; there is no automatic restart.
    console.error(`PGlite worker exited unexpectedly (code ${code})`, error ?? '');
  },
});
await database.migrate();

const app = await buildApp({
  config,
  database,
  logger: {
    level: config.logLevel,
    ...(config.nodeEnv === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
  },
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    await database.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// Windows has no catchable SIGTERM from another process: a parent that spawned the api with an IPC
// channel (process manager, load-test harness) sends the message 'shutdown' instead.
process.on('message', (msg) => {
  if (msg === 'shutdown') void shutdown('ipc');
});

await app.listen({ host: config.host, port: config.port });
app.log.info(`database: ${database.kind}`);
