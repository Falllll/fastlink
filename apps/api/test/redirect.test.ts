import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { links } from '../src/db/schema.js';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

describe('GET /:code', () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    ({ cookie } = await registerAndLogin(ctx.app));
  });
  afterAll(async () => {
    await ctx.close();
  });

  async function createLink(payload: object): Promise<{ code: string; id: string }> {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload });
    return res.json().data;
  }

  it('redirects with 302 to the target', async () => {
    const { code } = await createLink({ targetUrl: 'https://example.com/landing?x=1' });
    const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('https://example.com/landing?x=1');
  });

  it('returns 404 for unknown and malformed codes', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/zzzzzzz' })).statusCode).toBe(404);
    const malformed = await ctx.app.inject({ method: 'GET', url: '/a%20b' });
    expect(malformed.statusCode).toBe(404);
    expect(malformed.json().error.code).toBe('NOT_FOUND');
  });

  it('returns 410 for expired links', async () => {
    const { code, id } = await createLink({ targetUrl: 'https://example.com', alias: 'soon-gone' });
    await ctx.database.db.update(links).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(links.id, id));
    const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe('GONE');
  });

  it('does not shadow /health', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });

  it('serves repeat hits from the cache without querying the database', async () => {
    const { code, id } = await createLink({ targetUrl: 'https://example.com/cached' });
    expect((await ctx.app.inject({ method: 'GET', url: `/${code}` })).headers.location).toBe('https://example.com/cached');
    // Change the row behind the API's back: a cache hit must not see it.
    await ctx.database.db.update(links).set({ targetUrl: 'https://example.com/direct' }).where(eq(links.id, id));
    const res = await ctx.app.inject({ method: 'GET', url: `/${code}` });
    expect(res.headers.location).toBe('https://example.com/cached');
  });

  it('evicts the cache on PATCH so the new target is served at once', async () => {
    const { code, id } = await createLink({ targetUrl: 'https://example.com/before' });
    await ctx.app.inject({ method: 'GET', url: `/${code}` }); // warm the cache
    const patch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/links/${id}`,
      headers: { cookie },
      payload: { targetUrl: 'https://example.com/after' },
    });
    expect(patch.statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/${code}` })).headers.location).toBe('https://example.com/after');
  });

  it('returns 410 once a cached link passes its expiry', async () => {
    const expiresAt = new Date(Date.now() + 400).toISOString();
    const { code } = await createLink({ targetUrl: 'https://example.com/short-lived', expiresAt });
    expect((await ctx.app.inject({ method: 'GET', url: `/${code}` })).statusCode).toBe(302); // now cached
    await new Promise((r) => setTimeout(r, 500));
    expect((await ctx.app.inject({ method: 'GET', url: `/${code}` })).statusCode).toBe(410);
  });

  it('evicts the cache on DELETE so the code returns 404 at once', async () => {
    const { code, id } = await createLink({ targetUrl: 'https://example.com/deleted' });
    await ctx.app.inject({ method: 'GET', url: `/${code}` });
    const del = await ctx.app.inject({ method: 'DELETE', url: `/api/links/${id}`, headers: { cookie } });
    expect(del.statusCode).toBe(204);
    expect((await ctx.app.inject({ method: 'GET', url: `/${code}` })).statusCode).toBe(404);
  });

  it('clears a negative-cache entry when that alias is created', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/fresh-alias' })).statusCode).toBe(404);
    await createLink({ targetUrl: 'https://example.com/new', alias: 'fresh-alias' });
    const res = await ctx.app.inject({ method: 'GET', url: '/fresh-alias' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('https://example.com/new');
  });

  it('answers repeated unknown codes from the negative cache', async () => {
    const before = ctx.app.linkResolver.stats.loads;
    for (let i = 0; i < 10; i++) await ctx.app.inject({ method: 'GET', url: '/unknown-code-1' });
    expect(ctx.app.linkResolver.stats.loads - before).toBe(1);
  });
});

describe('GET /:code with CACHE_ENABLED=false', () => {
  it('reads the database on every request', async () => {
    const ctx = await createTestApp({ CACHE_ENABLED: 'false' });
    try {
      const { cookie } = await registerAndLogin(ctx.app);
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/links',
        headers: { cookie },
        payload: { targetUrl: 'https://example.com/a' },
      });
      const { code, id } = created.json().data as { code: string; id: string };
      await ctx.app.inject({ method: 'GET', url: `/${code}` });
      await ctx.database.db.update(links).set({ targetUrl: 'https://example.com/b' }).where(eq(links.id, id));
      expect((await ctx.app.inject({ method: 'GET', url: `/${code}` })).headers.location).toBe('https://example.com/b');
    } finally {
      await ctx.close();
    }
  });
});
