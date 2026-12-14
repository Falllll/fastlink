import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sessions, users } from '../src/db/schema.js';
import { sha256 } from '../src/lib/crypto.js';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

describe('auth', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestApp();
  });
  afterEach(async () => {
    await ctx.close();
  });

  it('registers a user, sets an httpOnly session cookie and stores only hashes', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'Ada@Example.com', password: 'correct horse battery' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data).toMatchObject({ email: 'ada@example.com' });
    expect(res.json().data).not.toHaveProperty('passwordHash');

    const cookie = res.cookies.find((c) => c.name === 'fl_session');
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Lax');

    const [user] = await ctx.database.db.select().from(users).where(eq(users.email, 'ada@example.com'));
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/);
    const [session] = await ctx.database.db.select().from(sessions);
    expect(session?.tokenHash).toBe(sha256(cookie?.value ?? ''));
    expect(session?.tokenHash).not.toBe(cookie?.value);
  });

  it('rejects a duplicate email with 409', async () => {
    const payload = { email: 'dup@example.com', password: 'correct horse battery' };
    await ctx.app.inject({ method: 'POST', url: '/api/auth/register', payload });
    const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/register', payload: { ...payload, email: 'DUP@example.com' } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: { code: 'EMAIL_TAKEN', message: expect.any(String) } });
  });

  it('validates the body and returns the error envelope', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'nope', password: 'x' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in with correct credentials and rejects wrong ones with the same error', async () => {
    const { email } = await registerAndLogin(ctx.app);
    const ok = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'correct horse battery' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.cookies.some((c) => c.name === 'fl_session')).toBe(true);

    const wrongPw = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: 'wrong password!' } });
    const noUser = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'ghost@example.com', password: 'whatever123' },
    });
    expect(wrongPw.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(wrongPw.json()).toEqual(noUser.json());
  });

  it('GET /api/me needs a valid session; logout invalidates it', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: 'fl_session=forged' } })).statusCode,
    ).toBe(401);

    const { cookie, email } = await registerAndLogin(ctx.app);
    const me = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.email).toBe(email);

    const out = await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).statusCode).toBe(401);
  });

  it('rejects expired sessions', async () => {
    const { cookie } = await registerAndLogin(ctx.app);
    await ctx.database.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).statusCode).toBe(401);
  });

  it('rate limits login to 10 per minute per IP', async () => {
    const payload = { email: 'ghost@example.com', password: 'whatever123' };
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push((await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload })).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    const last = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload });
    expect(last.statusCode).toBe(429);
    expect(last.json().error.code).toBe('RATE_LIMITED');
  });

  it('keys the rate limit on the client IP forwarded by a trusted local proxy', async () => {
    const payload = { email: 'ghost@example.com', password: 'whatever123' };
    const from = (ip: string) =>
      ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload, headers: { 'x-forwarded-for': ip } });
    for (let i = 0; i < 10; i++) await from('203.0.113.1');
    expect((await from('203.0.113.1')).statusCode).toBe(429);
    expect((await from('203.0.113.2')).statusCode).toBe(401);
  });
});
