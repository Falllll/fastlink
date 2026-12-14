import { describe, expect, it } from 'vitest';
import { aliasSchema, createLinkSchema, credentialsSchema, targetUrlSchema } from './schemas.js';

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
