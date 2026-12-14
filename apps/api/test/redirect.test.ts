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
});
