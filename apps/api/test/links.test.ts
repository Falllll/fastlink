import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

describe('links API', () => {
  let ctx: TestContext;
  let alice: { cookie: string };
  let bob: { cookie: string };

  beforeAll(async () => {
    ctx = await createTestApp({ PUBLIC_BASE_URL: 'http://fl.test' });
    alice = await registerAndLogin(ctx.app);
    bob = await registerAndLogin(ctx.app);
  });
  afterAll(async () => {
    await ctx.close();
  });

  const create = (cookie: string, payload: object) =>
    ctx.app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload });

  it('requires a session', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/links', payload: { targetUrl: 'https://a.io' } });
    expect(res.statusCode).toBe(401);
  });

  it('creates a link with a random 7-char base62 code', async () => {
    const res = await create(alice.cookie, { targetUrl: 'https://example.com/page' });
    expect(res.statusCode).toBe(201);
    const link = res.json().data;
    expect(link.code).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(link.shortUrl).toBe(`http://fl.test/${link.code}`);
    expect(link).toMatchObject({ targetUrl: 'https://example.com/page', isCustom: false, expiresAt: null, totalClicks: 0 });
  });

  it('creates a custom alias and rejects a taken one with 409', async () => {
    const first = await create(alice.cookie, { targetUrl: 'https://example.com', alias: 'my-alias' });
    expect(first.statusCode).toBe(201);
    expect(first.json().data).toMatchObject({ code: 'my-alias', isCustom: true });
    const again = await create(bob.cookie, { targetUrl: 'https://example.com', alias: 'my-alias' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('ALIAS_TAKEN');
  });

  it.each([
    [{ targetUrl: 'javascript:alert(1)' }],
    [{ targetUrl: 'http://fl.test/abcdefg' }],
    [{ targetUrl: 'https://ok.io', alias: 'api' }],
    [{ targetUrl: 'https://ok.io', expiresAt: '2001-01-01T00:00:00Z' }],
  ])('rejects invalid input %j with 400', async (payload) => {
    const res = await create(alice.cookie, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('lists only own links, newest first, with cursor pagination', async () => {
    const carol = await registerAndLogin(ctx.app);
    const created: string[] = [];
    for (let i = 0; i < 5; i++) {
      created.push((await create(carol.cookie, { targetUrl: `https://example.com/${i}` })).json().data.id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/api/links?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await ctx.app.inject({ method: 'GET', url, headers: { cookie: carol.cookie } });
      expect(res.statusCode).toBe(200);
      const page: { links: { id: string }[]; nextCursor: string | null } = res.json().data;
      seen.push(...page.links.map((l) => l.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([...created].reverse());

    const bad = await ctx.app.inject({ method: 'GET', url: '/api/links?cursor=garbage', headers: { cookie: carol.cookie } });
    expect(bad.statusCode).toBe(400);
  });

  it("never exposes or modifies another user's link", async () => {
    const link = (await create(alice.cookie, { targetUrl: 'https://alice.example' })).json().data;
    const asBob = { cookie: bob.cookie };

    const list = await ctx.app.inject({ method: 'GET', url: '/api/links?limit=100', headers: asBob });
    expect(list.json().data.links.some((l: { id: string }) => l.id === link.id)).toBe(false);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/links/${link.id}`, headers: asBob })).statusCode).toBe(404);
    expect(
      (await ctx.app.inject({ method: 'PATCH', url: `/api/links/${link.id}`, headers: asBob, payload: { targetUrl: 'https://evil.example' } }))
        .statusCode,
    ).toBe(404);
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/links/${link.id}`, headers: asBob })).statusCode).toBe(404);

    const still = await ctx.app.inject({ method: 'GET', url: `/api/links/${link.id}`, headers: { cookie: alice.cookie } });
    expect(still.json().data.targetUrl).toBe('https://alice.example');
  });

  it('updates and deletes own links', async () => {
    const link = (await create(alice.cookie, { targetUrl: 'https://before.example' })).json().data;
    const headers = { cookie: alice.cookie };
    const patched = await ctx.app.inject({ method: 'PATCH', url: `/api/links/${link.id}`, headers, payload: { targetUrl: 'https://after.example' } });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().data.targetUrl).toBe('https://after.example');
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/links/${link.id}`, headers })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/links/${link.id}`, headers })).statusCode).toBe(404);
  });

  it('rejects a non-uuid id with 400', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/links/not-a-uuid', headers: { cookie: alice.cookie } });
    expect(res.statusCode).toBe(400);
  });
});
