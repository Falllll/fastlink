import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_ACTIVE_API_KEYS } from '@fastlink/shared';
import { apiKeys } from '../src/db/schema.js';
import { sha256 } from '../src/lib/crypto.js';
import { LastUsedThrottle } from '../src/services/api-keys.js';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

describe('API keys', () => {
  let ctx: TestContext;
  let clock = new Date('2026-06-15T12:00:00Z');
  let alice: { cookie: string };
  let bob: { cookie: string };

  beforeAll(async () => {
    ctx = await createTestApp({}, { now: () => clock });
    alice = await registerAndLogin(ctx.app);
    bob = await registerAndLogin(ctx.app);
  });
  afterAll(async () => {
    await ctx.close();
  });

  const createKey = async (cookie: string, name = 'ci') => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/keys', headers: { cookie }, payload: { name } });
    expect(res.statusCode).toBe(201);
    return res.json().data as { id: string; key: string; prefix: string; name: string };
  };
  const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

  it('creates a key shown once, storing only its hash and an 11-char prefix', async () => {
    const created = await createKey(alice.cookie, 'deploy bot');
    expect(created.key).toMatch(/^fl_[A-Za-z0-9_-]{43}$/);
    expect(created.prefix).toBe(created.key.slice(0, 11));
    expect(created).toMatchObject({ name: 'deploy bot', lastUsedAt: null, revokedAt: null });

    const [row] = await ctx.database.db.select().from(apiKeys).where(eq(apiKeys.id, created.id));
    expect(row?.keyHash).toBe(sha256(created.key));
    expect(JSON.stringify(row)).not.toContain(created.key);

    const list = await ctx.app.inject({ method: 'GET', url: '/api/keys', headers: { cookie: alice.cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(created.key);
    expect(list.json().data.find((k: { id: string }) => k.id === created.id)).toEqual({
      id: created.id,
      name: 'deploy bot',
      prefix: created.prefix,
      createdAt: expect.any(String),
      lastUsedAt: null,
      revokedAt: null,
    });
  });

  it('validates the name', async () => {
    for (const name of ['', ' ', 'x'.repeat(51)]) {
      const res = await ctx.app.inject({ method: 'POST', url: '/api/keys', headers: { cookie: alice.cookie }, payload: { name } });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('works as a Bearer token on every /api/links route, stats included', async () => {
    const { key } = await createKey(alice.cookie);
    const headers = bearer(key);
    const created = await ctx.app.inject({ method: 'POST', url: '/api/links', headers, payload: { targetUrl: 'https://key.example/' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    for (const [method, url, payload] of [
      ['GET', '/api/links', undefined],
      ['GET', `/api/links/${id}`, undefined],
      ['GET', `/api/links/${id}/stats`, undefined],
      ['PATCH', `/api/links/${id}`, { targetUrl: 'https://key.example/v2' }],
    ] as const) {
      const res = await ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(200);
    }
    // The link belongs to the key's owner: visible with alice's cookie.
    const viaCookie = await ctx.app.inject({ method: 'GET', url: `/api/links/${id}`, headers: { cookie: alice.cookie } });
    expect(viaCookie.json().data.targetUrl).toBe('https://key.example/v2');
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/links/${id}`, headers })).statusCode).toBe(204);
  });

  it('rejects a revoked key on the very next request', async () => {
    const { id, key } = await createKey(alice.cookie);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/links', headers: bearer(key) })).statusCode).toBe(200);
    const del = await ctx.app.inject({ method: 'DELETE', url: `/api/keys/${id}`, headers: { cookie: alice.cookie } });
    expect(del.statusCode).toBe(204);
    const after = await ctx.app.inject({ method: 'GET', url: '/api/links', headers: bearer(key) });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe('UNAUTHORIZED');

    const listed = (await ctx.app.inject({ method: 'GET', url: '/api/keys', headers: { cookie: alice.cookie } })).json().data;
    const revokedAt = listed.find((k: { id: string }) => k.id === id).revokedAt;
    expect(revokedAt).toEqual(expect.any(String));
    // Revoking again is harmless and keeps the first timestamp.
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/keys/${id}`, headers: { cookie: alice.cookie } })).statusCode).toBe(204);
    const again = (await ctx.app.inject({ method: 'GET', url: '/api/keys', headers: { cookie: alice.cookie } })).json().data;
    expect(again.find((k: { id: string }) => k.id === id).revokedAt).toBe(revokedAt);
  });

  it.each([
    ['an unknown key', 'Bearer fl_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
    ['a key without the fl_ prefix', 'Bearer abcdef'],
    ['a malformed header', 'Bearer'],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['an empty header', ''],
  ])('answers 401 for %s, even with a valid session cookie', async (_label, authorization) => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/links', headers: { authorization, cookie: alice.cookie } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('UNAUTHORIZED');
  });

  it("answers 404 when revoking another user's key, and leaves it working", async () => {
    const { id, key } = await createKey(alice.cookie);
    const res = await ctx.app.inject({ method: 'DELETE', url: `/api/keys/${id}`, headers: { cookie: bob.cookie } });
    expect(res.statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/links', headers: bearer(key) })).statusCode).toBe(200);
    const bobs = (await ctx.app.inject({ method: 'GET', url: '/api/keys', headers: { cookie: bob.cookie } })).json().data;
    expect(bobs.some((k: { id: string }) => k.id === id)).toBe(false);
  });

  it('keeps /api/keys, /api/me and logout cookie-only', async () => {
    const { key, id } = await createKey(alice.cookie);
    const headers = bearer(key);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/keys', headers })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/keys', headers, payload: { name: 'minted by a key' } })).statusCode).toBe(
      401,
    );
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/keys/${id}`, headers })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me', headers })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers })).statusCode).toBe(401);
  });

  it(`allows at most ${MAX_ACTIVE_API_KEYS} active keys; revoking one frees a slot`, async () => {
    const carol = await registerAndLogin(ctx.app);
    const ids: string[] = [];
    // Key creation is also limited to 10 per minute: move only Date forward a minute every 10 keys.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let i = 0; i < MAX_ACTIVE_API_KEYS; i++) {
        if (i > 0 && i % 10 === 0) vi.setSystemTime(Date.now() + 61_000);
        ids.push((await createKey(carol.cookie, `k${i}`)).id);
      }
      vi.setSystemTime(Date.now() + 61_000);
      const over = await ctx.app.inject({ method: 'POST', url: '/api/keys', headers: { cookie: carol.cookie }, payload: { name: 'one too many' } });
      expect(over.statusCode).toBe(409);
      expect(over.json().error.code).toBe('API_KEY_LIMIT');

      await ctx.app.inject({ method: 'DELETE', url: `/api/keys/${ids[0]}`, headers: { cookie: carol.cookie } });
      await createKey(carol.cookie, 'replacement');
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes last_used_at at most once per minute per key', async () => {
    const { id, key } = await createKey(alice.cookie);
    const lastUsed = async () =>
      (await ctx.database.db.select({ at: apiKeys.lastUsedAt }).from(apiKeys).where(eq(apiKeys.id, id)))[0]?.at?.toISOString() ?? null;
    const call = () => ctx.app.inject({ method: 'GET', url: '/api/links', headers: bearer(key) });

    clock = new Date('2026-06-15T12:00:00Z');
    await call();
    expect(await lastUsed()).toBe('2026-06-15T12:00:00.000Z');

    clock = new Date('2026-06-15T12:00:59Z');
    await call();
    expect(await lastUsed()).toBe('2026-06-15T12:00:00.000Z'); // throttled, not rewritten

    clock = new Date('2026-06-15T12:01:00Z');
    await call();
    expect(await lastUsed()).toBe('2026-06-15T12:01:00.000Z');
  });
});

describe('LastUsedThrottle', () => {
  it('allows one write per interval per key and prunes stale entries when full', () => {
    const t = new LastUsedThrottle(60_000, 2);
    expect(t.shouldWrite('a', 0)).toBe(true);
    expect(t.shouldWrite('a', 59_999)).toBe(false);
    expect(t.shouldWrite('b', 1)).toBe(true);
    expect(t.shouldWrite('a', 60_000)).toBe(true);
    // Full (a, b): adding c prunes b (stale at 61 001) and keeps a.
    expect(t.shouldWrite('c', 61_001)).toBe(true);
    expect(t.shouldWrite('a', 61_002)).toBe(false);
  });
});
