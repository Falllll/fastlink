import { describe, expect, it, vi } from 'vitest';
import { MISSING, type CachedLink } from '../src/cache/link-cache.js';
import { MemoryLinkCache } from '../src/cache/memory-link-cache.js';
import { LinkResolver } from '../src/services/link-resolver.js';

const link = (overrides: Partial<CachedLink> = {}): CachedLink => ({
  linkId: '00000000-0000-4000-8000-000000000001',
  targetUrl: 'https://example.com/',
  expiresAt: null,
  ...overrides,
});

function newCache(negativeTtlMs = 60_000): MemoryLinkCache {
  return new MemoryLinkCache({ maxEntries: 100, ttlMs: 60_000, negativeTtlMs });
}

/** A loader backed by a mutable map that counts calls and can be held open. */
function fakeLoader(rows: Map<string, CachedLink>) {
  let gate: Promise<void> = Promise.resolve();
  const state = {
    calls: 0,
    hold() {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return release;
    },
    load: async (code: string) => {
      state.calls++;
      const row = rows.get(code) ?? null; // read before waiting: simulates a query snapshot
      await gate;
      return row;
    },
  };
  return state;
}

describe('LinkResolver', () => {
  it('loads from the database once, then serves from the cache', async () => {
    const loader = fakeLoader(new Map([['abcd', link()]]));
    const resolver = new LinkResolver(newCache(), loader.load);

    expect((await resolver.resolve('abcd')).kind).toBe('found');
    expect((await resolver.resolve('abcd')).kind).toBe('found');
    expect(loader.calls).toBe(1);
    expect(resolver.stats).toEqual({ hits: 1, misses: 1, loads: 1 });
  });

  it('negative-caches unknown codes', async () => {
    const cache = newCache();
    const loader = fakeLoader(new Map());
    const resolver = new LinkResolver(cache, loader.load);

    for (let i = 0; i < 5; i++) expect((await resolver.resolve('nope')).kind).toBe('missing');
    expect(loader.calls).toBe(1);
    expect(await cache.get('nope')).toBe(MISSING);
  });

  it('expires negative entries after the negative TTL', async () => {
    const rows = new Map<string, CachedLink>();
    const loader = fakeLoader(rows);
    const resolver = new LinkResolver(newCache(20), loader.load);

    expect((await resolver.resolve('late')).kind).toBe('missing');
    rows.set('late', link());
    await new Promise((r) => setTimeout(r, 40));
    expect((await resolver.resolve('late')).kind).toBe('found');
    expect(loader.calls).toBe(2);
  });

  it('shares one database query between concurrent misses (single-flight)', async () => {
    const loader = fakeLoader(new Map([['hot1', link()]]));
    const resolver = new LinkResolver(newCache(), loader.load);
    const release = loader.hold();

    const pending = Array.from({ length: 50 }, () => resolver.resolve('hot1'));
    release();
    const results = await Promise.all(pending);

    expect(results.every((r) => r.kind === 'found')).toBe(true);
    expect(loader.calls).toBe(1);
    expect(resolver.stats.loads).toBe(1);
  });

  it('checks expiry on cache hits and evicts expired links', async () => {
    let now = 1_000_000;
    const cache = newCache();
    const loader = fakeLoader(new Map([['tick', link({ expiresAt: now + 5_000 })]]));
    const resolver = new LinkResolver(cache, loader.load, () => now);

    expect((await resolver.resolve('tick')).kind).toBe('found');
    now += 5_000;
    expect((await resolver.resolve('tick')).kind).toBe('expired');
    expect(await cache.get('tick')).toBeUndefined();
  });

  it('invalidate() evicts the cached entry', async () => {
    const rows = new Map([['edit', link({ targetUrl: 'https://old.example/' })]]);
    const loader = fakeLoader(rows);
    const resolver = new LinkResolver(newCache(), loader.load);

    await resolver.resolve('edit');
    rows.set('edit', link({ targetUrl: 'https://new.example/' }));
    await resolver.invalidate('edit');

    const result = await resolver.resolve('edit');
    expect(result.kind === 'found' && result.link.targetUrl).toBe('https://new.example/');
  });

  it('does not cache a load that was in flight when the code was invalidated', async () => {
    const cache = newCache();
    const rows = new Map([['race', link({ targetUrl: 'https://old.example/' })]]);
    const loader = fakeLoader(rows);
    const resolver = new LinkResolver(cache, loader.load);

    const release = loader.hold();
    const stale = resolver.resolve('race');
    await vi.waitFor(() => expect(loader.calls).toBe(1)); // the load has read the old row and waits
    rows.set('race', link({ targetUrl: 'https://new.example/' }));
    await resolver.invalidate('race'); // PATCH committed while the load was running
    release();
    await stale;

    expect(await cache.get('race')).toBeUndefined();
    const fresh = await resolver.resolve('race');
    expect(fresh.kind === 'found' && fresh.link.targetUrl).toBe('https://new.example/');
  });

  it('does not cache anything when the loader throws', async () => {
    const cache = newCache();
    const resolver = new LinkResolver(cache, () => Promise.reject(new Error('db down')));
    await expect(resolver.resolve('boom')).rejects.toThrow('db down');
    expect(await cache.get('boom')).toBeUndefined();
  });
});

describe('MemoryLinkCache', () => {
  it('is bounded by maxEntries (least recently used goes first)', async () => {
    const cache = new MemoryLinkCache({ maxEntries: 2, ttlMs: 60_000, negativeTtlMs: 60_000 });
    await cache.set('a', link());
    await cache.set('b', link());
    await cache.get('a');
    await cache.setMissing('c');
    expect(cache.size).toBe(2);
    expect(await cache.get('b')).toBeUndefined();
    expect(await cache.get('a')).toBeDefined();
  });
});
