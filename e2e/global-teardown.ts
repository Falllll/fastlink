import { rmSync } from 'node:fs';

/** Runs after the web servers are stopped: delete the scratch PGlite directory. */
export default function globalTeardown(): void {
  const dir = process.env.FASTLINK_E2E_PGLITE_DIR;
  if (dir) rmSync(dir, { recursive: true, force: true });
}
