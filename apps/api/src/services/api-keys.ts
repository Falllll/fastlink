import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  API_KEY_DISPLAY_LENGTH,
  API_KEY_PREFIX,
  MAX_ACTIVE_API_KEYS,
  type ApiKey,
  type CreatedApiKey,
  type User,
} from '@fastlink/shared';
import type { Db } from '../db/client.js';
import { apiKeys, users } from '../db/schema.js';
import { newToken, sha256 } from '../lib/crypto.js';
import { errors } from '../lib/errors.js';
import { toUser } from './auth.js';

type ApiKeyRow = typeof apiKeys.$inferSelect;

/** Longest Authorization value worth hashing; real keys are `fl_` + 43 base64url chars. */
const MAX_KEY_LENGTH = 100;

export function toApiKey(row: ApiKeyRow): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

/** `fl_` + 256 random bits. Only sha256(key) is stored; the key is shown once. */
export function generateApiKey(): { key: string; prefix: string; keyHash: string } {
  const key = `${API_KEY_PREFIX}${newToken()}`;
  return { key, prefix: key.slice(0, API_KEY_DISPLAY_LENGTH), keyHash: sha256(key) };
}

export async function createApiKey(db: Db, userId: string, name: string): Promise<CreatedApiKey> {
  return db.transaction(async (tx) => {
    // Lock the user row so two concurrent creates cannot both pass the limit check.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    const [active] = await tx
      .select({ n: count() })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));
    if ((active?.n ?? 0) >= MAX_ACTIVE_API_KEYS) {
      throw errors.conflict('API_KEY_LIMIT', `At most ${MAX_ACTIVE_API_KEYS} active API keys; revoke one first`);
    }
    const { key, prefix, keyHash } = generateApiKey();
    const [row] = await tx.insert(apiKeys).values({ userId, name, prefix, keyHash }).returning();
    if (!row) throw new Error('insert returned no row');
    return { ...toApiKey(row), key };
  });
}

/** Newest first, revoked keys included (shown as revoked). */
export async function listApiKeys(db: Db, userId: string): Promise<ApiKey[]> {
  const rows = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.userId, userId))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
  return rows.map(toApiKey);
}

/** Revoke one of the user's keys. Idempotent: revoking a revoked key keeps the first timestamp. */
export async function revokeOwnApiKey(db: Db, userId: string, id: string): Promise<void> {
  const [row] = await db
    .update(apiKeys)
    .set({ revokedAt: sql`coalesce(${apiKeys.revokedAt}, now())` })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)))
    .returning({ id: apiKeys.id });
  if (!row) throw errors.notFound('API key not found');
}

/** Resolve a presented key to its owner. No cache: a revoked key fails on the very next request. */
export async function findApiKeyUser(db: Db, key: string): Promise<{ user: User; keyId: string } | null> {
  if (!key.startsWith(API_KEY_PREFIX) || key.length > MAX_KEY_LENGTH) return null;
  const [row] = await db
    .select({ keyId: apiKeys.id, id: users.id, email: users.email, createdAt: users.createdAt })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(and(eq(apiKeys.keyHash, sha256(key)), isNull(apiKeys.revokedAt)))
    .limit(1);
  return row ? { user: toUser(row), keyId: row.keyId } : null;
}

export async function touchApiKey(db: Db, keyId: string, at: Date): Promise<void> {
  await db.update(apiKeys).set({ lastUsedAt: at }).where(eq(apiKeys.id, keyId));
}

/**
 * Decides when `last_used_at` is worth writing: at most once per `intervalMs` per key, so an API
 * client making many calls costs one UPDATE a minute, not one per request. In memory only; the
 * map drops stale entries once it grows past `maxEntries`.
 */
export class LastUsedThrottle {
  private readonly lastWrite = new Map<string, number>();

  constructor(
    private readonly intervalMs = 60_000,
    private readonly maxEntries = 10_000,
  ) {}

  shouldWrite(keyId: string, nowMs: number): boolean {
    const last = this.lastWrite.get(keyId);
    if (last !== undefined && nowMs - last < this.intervalMs) return false;
    if (this.lastWrite.size >= this.maxEntries) this.prune(nowMs);
    this.lastWrite.set(keyId, nowMs);
    return true;
  }

  private prune(nowMs: number): void {
    for (const [id, at] of this.lastWrite) if (nowMs - at >= this.intervalMs) this.lastWrite.delete(id);
  }
}
