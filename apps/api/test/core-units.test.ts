import { describe, expect, it } from 'vitest';
import { MISSING, NoopLinkCache, type CachedLink, type LinkCache } from '../src/cache/link-cache.js';
import { MemoryLinkCache } from '../src/cache/memory-link-cache.js';
import { DailyIpHasher } from '../src/clicks/ip-hash.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const link = (n: number): CachedLink => ({ linkId: `id-${n}`, targetUrl: `https://example.com/${n}`, expiresAt: null });

describe('DailyIpHasher', () => {
  it('returns null when the IP is unknown', () => {
    const hasher = new DailyIpHasher();
    expect(hasher.hash(undefined)).toBeNull();
    expect(hasher.hash('')).toBeNull();
  });

  it('is stable for one IP within a UTC day, differs between IPs, and never contains the IP', () => {
    const hasher = new DailyIpHasher(() => new Date('2026-12-15T08:00:00Z'));
    const a = hasher.hash('203.0.113.7');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hasher.hash('203.0.113.7')).toBe(a);
    expect(hasher.hash('203.0.113.8')).not.toBe(a);
    expect(a).not.toContain('203.0.113.7');
  });

  it('starts a new salt at UTC midnight, so the same visitor cannot be linked across days', () => {
    let now = new Date('2026-12-15T23:59:59Z');
    const hasher = new DailyIpHasher(() => now);
    const before = hasher.hash('198.51.100.1');
    now = new Date('2026-12-16T00:00:01Z');
    const after = hasher.hash('198.51.100.1');
    expect(after).not.toBe(before);
    expect(hasher.hash('198.51.100.1')).toBe(after);
  });

  it('uses a random salt: two hashers (two processes) never agree', () => {
    const fixed = () => new Date('2026-12-15T08:00:00Z');
    expect(new DailyIpHasher(fixed).hash('192.0.2.1')).not.toBe(new DailyIpHasher(fixed).hash('192.0.2.1'));
  });
});

describe('MemoryLinkCache', () => {
  it('stores links and negative entries, and forgets a code on delete and clear', async () => {
    const cache = new MemoryLinkCache({ maxEntries: 10, ttlMs: 60_000, negativeTtlMs: 60_000 });
    expect(await cache.get('abcd')).toBeUndefined();
    await cache.set('abcd', link(1));
    await cache.setMissing('nope');
    expect(await cache.get('abcd')).toEqual(link(1));
    expect(await cache.get('nope')).toBe(MISSING);
    expect(cache.size).toBe(2);
    await cache.delete('abcd');
    expect(await cache.get('abcd')).toBeUndefined();
    await cache.clear();
    expect(cache.size).toBe(0);
    expect(await cache.get('nope')).toBeUndefined();
  });

  it('expires negative entries on their own (shorter) TTL while links stay', async () => {
    const cache = new MemoryLinkCache({ maxEntries: 10, ttlMs: 60_000, negativeTtlMs: 30 });
    await cache.set('real', link(1));
    await cache.setMissing('ghost');
    expect(await cache.get('ghost')).toBe(MISSING);
    await sleep(80);
    expect(await cache.get('ghost')).toBeUndefined();
    expect(await cache.get('real')).toEqual(link(1));
  });

  it('is bounded: a flood of codes evicts the least recently used, never grows past maxEntries', async () => {
    const cache = new MemoryLinkCache({ maxEntries: 3, ttlMs: 60_000, negativeTtlMs: 60_000 });
    await cache.set('a', link(1));
    await cache.set('b', link(2));
    await cache.set('c', link(3));
    await cache.get('a'); // a is now the most recently used
    for (let i = 0; i < 100; i++) await cache.setMissing(`flood${i}`);
    expect(cache.size).toBe(3);
    expect(await cache.get('a')).toBeUndefined(); // even the recent one goes under a big enough flood

    await cache.clear();
    await cache.set('a', link(1));
    await cache.set('b', link(2));
    await cache.set('c', link(3));
    await cache.get('a');
    await cache.setMissing('d'); // evicts b, the least recently used
    expect(await cache.get('a')).toEqual(link(1));
    expect(await cache.get('b')).toBeUndefined();
    expect(await cache.get('c')).toEqual(link(3));
  });
});

describe('NoopLinkCache (CACHE_ENABLED=false baseline)', () => {
  it('stores nothing', async () => {
    const cache: LinkCache = new NoopLinkCache();
    await cache.set('abcd', link(1));
    await cache.setMissing('nope');
    expect(await cache.get('abcd')).toBeUndefined();
    expect(await cache.get('nope')).toBeUndefined();
    await cache.delete('abcd');
    await cache.clear();
  });
});
