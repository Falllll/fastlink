/**
 * Rows of a raw `db.execute()` result. The PGlite driver returns `{ rows }`, postgres-js returns
 * the row array itself; this hides the difference.
 */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown } | null)?.rows;
  if (Array.isArray(rows)) return rows as T[];
  throw new Error('unexpected query result shape');
}
