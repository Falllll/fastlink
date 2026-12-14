/** True if the error (or its cause, as Drizzle wraps driver errors) is a Postgres unique violation. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  let e: unknown = err;
  for (let depth = 0; e && depth < 3; depth++) {
    const pgErr = e as { code?: unknown; constraint?: unknown; constraint_name?: unknown; cause?: unknown };
    if (pgErr.code === '23505') {
      const name = pgErr.constraint ?? pgErr.constraint_name;
      return constraint === undefined || name === undefined || name === constraint;
    }
    e = pgErr.cause;
  }
  return false;
}
