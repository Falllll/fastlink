import { describe, expect, it } from 'vitest';
import {
  aliasSchema,
  createApiKeySchema,
  createLinkSchema,
  credentialsSchema,
  linkStatsQuerySchema,
  targetUrlSchema,
} from './schemas.js';

describe('targetUrlSchema', () => {
  it.each(['https://example.com', 'http://example.com/a?b=c#d', '  https://x.io/path  '])('accepts %s', (url) => {
    expect(targetUrlSchema.safeParse(url).success).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.com',
    'example.com',
    '',
    `https://example.com/${'a'.repeat(2100)}`,
  ])('rejects %s', (url) => {
    expect(targetUrlSchema.safeParse(url).success).toBe(false);
  });
});

describe('aliasSchema', () => {
  it('accepts valid aliases', () => {
    expect(aliasSchema.parse('my-link_01')).toBe('my-link_01');
  });
  it.each(['abc', 'a'.repeat(33), 'has space', 'slash/x', 'API', 'Dashboard', 'health'])('rejects %s', (a) => {
    expect(aliasSchema.safeParse(a).success).toBe(false);
  });
});

describe('createLinkSchema', () => {
  it('rejects expiry in the past', () => {
    const r = createLinkSchema.safeParse({ targetUrl: 'https://a.io', expiresAt: '2000-01-01T00:00:00Z' });
    expect(r.success).toBe(false);
  });
  it('accepts expiry in the future', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(createLinkSchema.safeParse({ targetUrl: 'https://a.io', expiresAt: future }).success).toBe(true);
  });
});

describe('credentialsSchema', () => {
  it('normalises email to lower case', () => {
    expect(credentialsSchema.parse({ email: ' Me@Example.COM ', password: 'longenough' }).email).toBe('me@example.com');
  });
  it('rejects short passwords', () => {
    expect(credentialsSchema.safeParse({ email: 'a@b.co', password: 'short' }).success).toBe(false);
  });
});

describe('linkStatsQuerySchema', () => {
  const schema = linkStatsQuerySchema('2026-06-15');

  it('defaults to the 7 days ending today, bots excluded', () => {
    expect(schema.parse({})).toEqual({ from: '2026-06-09', to: '2026-06-15', includeBots: false });
    expect(schema.parse({ to: '2026-01-07' })).toEqual({ from: '2026-01-01', to: '2026-01-07', includeBots: false });
  });

  it('parses includeBots from query strings', () => {
    expect(schema.parse({ includeBots: 'true' }).includeBots).toBe(true);
    expect(schema.parse({ includeBots: 'false' }).includeBots).toBe(false);
    expect(schema.safeParse({ includeBots: 'maybe' }).success).toBe(false);
  });

  it('allows up to 90 days', () => {
    expect(schema.safeParse({ from: '2026-01-01', to: '2026-03-31' }).success).toBe(true); // 90 days
    expect(schema.safeParse({ from: '2026-01-01', to: '2026-04-01' }).success).toBe(false); // 91 days
  });

  it.each([
    [{ from: '2026-06-16', to: '2026-06-15' }],
    [{ from: '2026-6-1' }],
    [{ to: '2026-02-30' }],
    [{ from: 'yesterday' }],
  ])('rejects %j', (q) => {
    expect(schema.safeParse(q).success).toBe(false);
  });
});

describe('createApiKeySchema', () => {
  it('trims and accepts 1-50 characters', () => {
    expect(createApiKeySchema.parse({ name: '  CI deploy  ' })).toEqual({ name: 'CI deploy' });
    expect(createApiKeySchema.safeParse({ name: 'x'.repeat(50) }).success).toBe(true);
  });
  it.each([[{}], [{ name: '' }], [{ name: '   ' }], [{ name: 'x'.repeat(51) }], [{ name: 42 }]])('rejects %j', (v) => {
    expect(createApiKeySchema.safeParse(v).success).toBe(false);
  });
});
