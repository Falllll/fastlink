import type * as Shared from '@fastlink/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, registerAndLogin, type TestContext } from './helpers.js';

const sequence: string[] = [];
vi.mock('@fastlink/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof Shared>();
  return { ...actual, randomBase62: (n: number) => sequence.shift() ?? actual.randomBase62(n) };
});

describe('short code generation', () => {
  let ctx: TestContext;
  let cookie: string;
  beforeAll(async () => {
    ctx = await createTestApp();
    ({ cookie } = await registerAndLogin(ctx.app));
  });
  afterAll(async () => {
    await ctx.close();
  });

  const create = () =>
    ctx.app.inject({ method: 'POST', url: '/api/links', headers: { cookie }, payload: { targetUrl: 'https://a.io' } });

  it('retries on a code collision', async () => {
    sequence.push('AAAAAAA');
    expect((await create()).json().data.code).toBe('AAAAAAA');
    sequence.push('AAAAAAA', 'AAAAAAA', 'BBBBBBB');
    const res = await create();
    expect(res.statusCode).toBe(201);
    expect(res.json().data.code).toBe('BBBBBBB');
  });

  it('gives up with 503 after 1 try + 3 retries', async () => {
    sequence.push('AAAAAAA', 'AAAAAAA', 'AAAAAAA', 'AAAAAAA', 'CCCCCCC');
    const res = await create();
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('CODE_GENERATION_FAILED');
    expect(sequence).toEqual(['CCCCCCC']);
    sequence.length = 0;
  });
});
