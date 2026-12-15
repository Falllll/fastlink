import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { KEY_CREATE_PER_MIN } from '../src/routes/keys.js';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

async function withApp(env: Record<string, string>, fn: (ctx: TestContext) => Promise<void>): Promise<void> {
  const ctx = await createTestApp(env);
  try {
    await fn(ctx);
  } finally {
    await ctx.close();
  }
}

describe('rate limits', () => {
  it('limits redirects per IP, unknown codes included, with Retry-After on the 429', async () => {
    await withApp({ REDIRECT_RATE_LIMIT_PER_MIN: '3' }, async ({ app }) => {
      const { cookie } = await registerAndLogin(app);
      const code = (await app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload: { targetUrl: 'https://a.example/' } })).json()
        .data.code;
      const from = (remoteAddress: string, url: string) => app.inject({ method: 'GET', url, remoteAddress });

      expect((await from('203.0.113.1', `/${code}`)).statusCode).toBe(302);
      expect((await from('203.0.113.1', '/doesNotExist1')).statusCode).toBe(404);
      expect((await from('203.0.113.1', '/doesNotExist2')).statusCode).toBe(404);
      const limited = await from('203.0.113.1', `/${code}`);
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      // Another IP has its own budget.
      expect((await from('203.0.113.2', `/${code}`)).statusCode).toBe(302);
    });
  });

  it('limits link creation per user, shared between cookie and API key', async () => {
    await withApp({ LINK_CREATE_RATE_LIMIT_PER_MIN: '3' }, async ({ app }) => {
      const alice = await registerAndLogin(app);
      const bob = await registerAndLogin(app);
      const { key } = (await app.inject({ method: 'POST', url: '/api/keys', headers: { cookie: alice.cookie }, payload: { name: 'k' } })).json().data;
      const create = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
        app.inject({ method: 'POST', url: '/api/links', headers, remoteAddress, payload: { targetUrl: 'https://a.example/' } });

      expect((await create({ cookie: alice.cookie })).statusCode).toBe(201);
      expect((await create({ authorization: `Bearer ${key}` }, '198.51.100.7')).statusCode).toBe(201);
      expect((await create({ cookie: alice.cookie }, '198.51.100.8')).statusCode).toBe(201);
      // Fourth call by the same user, whatever the credential or IP.
      const limited = await create({ authorization: `Bearer ${key}` }, '198.51.100.9');
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect((await create({ cookie: alice.cookie })).statusCode).toBe(429);

      // Other users are unaffected, and reads are not limited.
      expect((await create({ cookie: bob.cookie })).statusCode).toBe(201);
      expect((await app.inject({ method: 'GET', url: '/api/links', headers: { cookie: alice.cookie } })).statusCode).toBe(200);
    });
  });

  it('does not count unauthenticated creation attempts against anyone', async () => {
    await withApp({ LINK_CREATE_RATE_LIMIT_PER_MIN: '1' }, async ({ app }) => {
      for (let i = 0; i < 3; i++) {
        const res = await app.inject({ method: 'POST', url: '/api/links', payload: { targetUrl: 'https://a.example/' } });
        expect(res.statusCode).toBe(401);
      }
      const { cookie } = await registerAndLogin(app);
      const ok = await app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload: { targetUrl: 'https://a.example/' } });
      expect(ok.statusCode).toBe(201);
    });
  });

  it('treats 0 as "no limit" for both', async () => {
    await withApp({ REDIRECT_RATE_LIMIT_PER_MIN: '0', LINK_CREATE_RATE_LIMIT_PER_MIN: '0' }, async ({ app }) => {
      const { cookie } = await registerAndLogin(app);
      let code = '';
      for (let i = 0; i < 40; i++) {
        const res = await app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload: { targetUrl: 'https://a.example/' } });
        expect(res.statusCode).toBe(201);
        code = res.json().data.code;
      }
      for (let i = 0; i < 400; i++) {
        const res = await app.inject({ method: 'GET', url: `/${code}` });
        expect(res.statusCode).toBe(302);
        expect(res.headers['x-ratelimit-limit']).toBeUndefined();
      }
    });
  });

  it(`limits API key creation to ${KEY_CREATE_PER_MIN} per minute per user`, async () => {
    await withApp({}, async ({ app }) => {
      const { cookie } = await registerAndLogin(app);
      const create = () => app.inject({ method: 'POST', url: '/api/keys', headers: { cookie }, payload: { name: 'k' } });
      for (let i = 0; i < KEY_CREATE_PER_MIN; i++) {
        const res = await create();
        expect(res.statusCode).toBe(201);
        await app.inject({ method: 'DELETE', url: `/api/keys/${res.json().data.id}`, headers: { cookie } });
      }
      const limited = await create();
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
    });
  });

  it('defaults to 300 redirects and 30 creations per minute', () => {
    // createTestApp turns both limits off, so check the defaults on loadConfig directly.
    const config = loadConfig({ NODE_ENV: 'test' });
    expect(config.rateLimits).toEqual({ redirectPerMin: 300, linkCreatePerMin: 30 });
  });
});
