import { describe, expect, it } from 'vitest';
import { createTestApp, logCollector, registerAndLogin } from './helpers.js';

describe('shutdown stats log', () => {
  it('logs the resolver DB-load counter at info level on close; repeated unknown codes load once', async () => {
    const log = logCollector();
    const ctx = await createTestApp({}, { logger: { level: 'info', stream: log.stream } });
    const { cookie } = await registerAndLogin(ctx.app);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/links',
      headers: { cookie },
      payload: { targetUrl: 'https://example.com/' },
    });
    const { code } = created.json().data as { code: string };

    for (let i = 0; i < 20; i++) await ctx.app.inject({ method: 'GET', url: '/unknownCode1' }); // 1 load, then negative cache
    for (let i = 0; i < 5; i++) await ctx.app.inject({ method: 'GET', url: `/${code}` }); // 1 load, then cached
    await ctx.close();

    const line = log.lines().find((l) => l.msg === 'shutdown stats');
    expect(line?.level).toBe(30); // pino "info"
    expect(line?.linkResolver).toEqual({ hits: 23, misses: 2, loads: 2 });
    expect(line?.clicks).toMatchObject({ accepted: 5, written: 5 });
  });

  it('is not printed at LOG_LEVEL=warn', async () => {
    const log = logCollector();
    const ctx = await createTestApp({}, { logger: { level: 'warn', stream: log.stream } });
    await ctx.close();
    expect(log.lines().some((l) => l.msg === 'shutdown stats')).toBe(false);
  });
});
