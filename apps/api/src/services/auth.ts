import { and, eq, gt } from 'drizzle-orm';
import type { User } from '@fastlink/shared';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema.js';
import { getDummyHash, hashPassword, newToken, sha256, verifyPassword } from '../lib/crypto.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { AppError, errors } from '../lib/errors.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type UserRow = typeof users.$inferSelect;

export function toUser(row: Pick<UserRow, 'id' | 'email' | 'createdAt'>): User {
  return { id: row.id, email: row.email, createdAt: row.createdAt.toISOString() };
}

export async function registerUser(db: Db, email: string, password: string): Promise<User> {
  const passwordHash = await hashPassword(password);
  try {
    const [row] = await db.insert(users).values({ email, passwordHash }).returning();
    if (!row) throw new Error('insert returned no row');
    return toUser(row);
  } catch (err) {
    if (isUniqueViolation(err)) throw errors.conflict('EMAIL_TAKEN', 'An account with this email already exists');
    throw err;
  }
}

export async function authenticate(db: Db, email: string, password: string): Promise<User> {
  const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  // Verify against a dummy hash for unknown emails so response time does not reveal which emails exist.
  const ok = await verifyPassword(row?.passwordHash ?? (await getDummyHash()), password);
  if (!row || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  return toUser(row);
}

export interface NewSession {
  token: string;
  expiresAt: Date;
}

export async function createSession(db: Db, userId: string): Promise<NewSession> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({ userId, tokenHash: sha256(token), expiresAt });
  return { token, expiresAt };
}

export async function findSessionUser(db: Db, token: string): Promise<User | null> {
  const [row] = await db
    .select({ id: users.id, email: users.email, createdAt: users.createdAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return row ? toUser(row) : null;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
}
