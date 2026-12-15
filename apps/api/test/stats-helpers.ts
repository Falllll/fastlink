import type { Db } from '../src/db/client.js';
import { clicks, links, users } from '../src/db/schema.js';
import type { JobContext, JobLogger } from '../src/jobs/context.js';

export const silentLogger: JobLogger = { info() {}, warn() {}, error() {} };

export function jobContext(db: Db, now: Date | (() => Date), extra: Partial<JobContext> = {}): JobContext {
  return { db, now: typeof now === 'function' ? now : () => now, logger: silentLogger, ...extra };
}

let seq = 0;
export async function insertUser(db: Db): Promise<string> {
  const [u] = await db.insert(users).values({ email: `seed${++seq}-${Date.now()}@example.com`, passwordHash: 'x' }).returning();
  if (!u) throw new Error('no user');
  return u.id;
}

/** Insert links directly; `createdAt` defaults to well before any test day. */
export async function insertLinks(db: Db, userId: string, n: number, createdAt = new Date('2020-01-01T00:00:00Z')) {
  const rows = await db
    .insert(links)
    .values(Array.from({ length: n }, () => ({ userId, code: `s${++seq}x${Math.random().toString(36).slice(2, 8)}`, targetUrl: 'https://example.com/', createdAt })))
    .returning({ id: links.id });
  return rows.map((r) => r.id);
}

export interface SeedClick {
  at: string;
  device?: 'mobile' | 'desktop' | 'bot' | 'other';
  ref?: string | null;
  ip?: string | null;
}

export async function insertClicks(db: Db, linkId: string, list: SeedClick[]): Promise<void> {
  if (list.length === 0) return;
  await db.insert(clicks).values(
    list.map((c) => ({
      linkId,
      clickedAt: new Date(c.at),
      device: c.device ?? 'desktop',
      referrerHost: c.ref ?? null,
      ipHash: c.ip === undefined ? 'ip-default' : c.ip,
    })),
  );
}

/** `count` clicks spread over one UTC day. */
export function clicksOn(day: string, count: number, c: Omit<SeedClick, 'at'> = {}): SeedClick[] {
  return Array.from({ length: count }, (_, i) => ({ ...c, at: `${day}T${String(i % 24).padStart(2, '0')}:30:00Z` }));
}
