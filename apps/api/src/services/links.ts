import { and, desc, eq, sql } from 'drizzle-orm';
import {
  GENERATED_CODE_LENGTH,
  randomBase62,
  type CreateLinkInput,
  type Link,
  type LinkPage,
  type UpdateLinkInput,
} from '@fastlink/shared';
import type { CachedLink } from '../cache/link-cache.js';
import type { Db } from '../db/client.js';
import { links } from '../db/schema.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { AppError, errors } from '../lib/errors.js';

type LinkRow = typeof links.$inferSelect;

const MAX_CODE_ATTEMPTS = 4; // first try + 3 retries on collision

export function toLink(row: LinkRow, publicBaseUrl: URL): Link {
  return {
    id: row.id,
    code: row.code,
    shortUrl: new URL(row.code, publicBaseUrl).toString(),
    targetUrl: row.targetUrl,
    isCustom: row.isCustom,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    totalClicks: row.totalClicks,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Reject targets that point back at FastLink itself (redirect loops / laundering short links). */
export function assertNotSelfTarget(targetUrl: string, publicBaseUrl: URL): void {
  if (new URL(targetUrl).host.toLowerCase() === publicBaseUrl.host.toLowerCase()) {
    throw errors.validation('targetUrl: must not point to this short-link service');
  }
}

export async function createLink(
  db: Db,
  userId: string,
  input: CreateLinkInput,
  publicBaseUrl: URL,
): Promise<Link> {
  assertNotSelfTarget(input.targetUrl, publicBaseUrl);
  const base = {
    userId,
    targetUrl: input.targetUrl,
    expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
  };

  if (input.alias) {
    try {
      const [row] = await db.insert(links).values({ ...base, code: input.alias, isCustom: true }).returning();
      return toLink(mustExist(row), publicBaseUrl);
    } catch (err) {
      if (isUniqueViolation(err)) throw errors.conflict('ALIAS_TAKEN', 'This alias is already in use');
      throw err;
    }
  }

  for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt++) {
    try {
      const code = randomBase62(GENERATED_CODE_LENGTH);
      const [row] = await db.insert(links).values({ ...base, code, isCustom: false }).returning();
      return toLink(mustExist(row), publicBaseUrl);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new AppError(503, 'CODE_GENERATION_FAILED', 'Could not allocate a short code, please retry');
}

interface Cursor {
  createdAt: string; // Postgres timestamptz text, keeps microsecond precision
  id: string;
}

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify([c.createdAt, c.id])).toString('base64url');
}

function decodeCursor(raw: string): Cursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      typeof value[1] === 'string' &&
      !Number.isNaN(Date.parse(value[0])) &&
      /^[0-9a-f-]{36}$/i.test(value[1])
    ) {
      return { createdAt: value[0], id: value[1] };
    }
  } catch {
    // fall through
  }
  throw errors.validation('cursor: invalid');
}

export async function listLinks(
  db: Db,
  userId: string,
  opts: { cursor?: string | undefined; limit: number },
  publicBaseUrl: URL,
): Promise<LinkPage> {
  const cursor = opts.cursor ? decodeCursor(opts.cursor) : null;
  const rows = await db
    .select({ link: links, createdAtText: sql<string>`${links.createdAt}::text` })
    .from(links)
    .where(
      and(
        eq(links.userId, userId),
        cursor
          ? sql`(${links.createdAt}, ${links.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(links.createdAt), desc(links.id))
    .limit(opts.limit + 1);

  const page = rows.slice(0, opts.limit);
  const last = page.at(-1);
  return {
    links: page.map((r) => toLink(r.link, publicBaseUrl)),
    nextCursor:
      rows.length > opts.limit && last ? encodeCursor({ createdAt: last.createdAtText, id: last.link.id }) : null,
  };
}

/** Ownership is part of the WHERE clause: another user's link is indistinguishable from a missing one. */
export async function getOwnLink(db: Db, userId: string, id: string, publicBaseUrl: URL): Promise<Link> {
  const [row] = await db
    .select()
    .from(links)
    .where(and(eq(links.id, id), eq(links.userId, userId)))
    .limit(1);
  if (!row) throw errors.notFound('Link not found');
  return toLink(row, publicBaseUrl);
}

export async function updateOwnLink(
  db: Db,
  userId: string,
  id: string,
  input: UpdateLinkInput,
  publicBaseUrl: URL,
): Promise<Link> {
  if (input.targetUrl !== undefined) assertNotSelfTarget(input.targetUrl, publicBaseUrl);
  const [row] = await db
    .update(links)
    .set({
      ...(input.targetUrl !== undefined ? { targetUrl: input.targetUrl } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(links.id, id), eq(links.userId, userId)))
    .returning();
  if (!row) throw errors.notFound('Link not found');
  return toLink(row, publicBaseUrl);
}

/** Deletes the link and returns its code so the caller can evict it from the cache. */
export async function deleteOwnLink(db: Db, userId: string, id: string): Promise<{ code: string }> {
  const [deleted] = await db
    .delete(links)
    .where(and(eq(links.id, id), eq(links.userId, userId)))
    .returning({ code: links.code });
  if (!deleted) throw errors.notFound('Link not found');
  return deleted;
}

/** Cache-loader for the redirect route: the few fields the hot path needs. */
export async function findRedirectTarget(db: Db, code: string): Promise<CachedLink | null> {
  const [row] = await db
    .select({ linkId: links.id, targetUrl: links.targetUrl, expiresAt: links.expiresAt })
    .from(links)
    .where(eq(links.code, code))
    .limit(1);
  if (!row) return null;
  return { linkId: row.linkId, targetUrl: row.targetUrl, expiresAt: row.expiresAt?.getTime() ?? null };
}

function mustExist<T>(row: T | undefined): T {
  if (!row) throw new Error('insert returned no row');
  return row;
}
