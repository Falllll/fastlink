import { LRUCache } from 'lru-cache';
import { MISSING, type CacheEntry, type CachedLink, type LinkCache } from './link-cache.js';

export interface MemoryLinkCacheOptions {
  /** Maximum number of codes kept (positive and negative entries together). */
  maxEntries: number;
  /** TTL for found links, in milliseconds. */
  ttlMs: number;
  /** TTL for the "does not exist" marker, in milliseconds. */
  negativeTtlMs: number;
}

/**
 * In-process LRU adapter. Bounded by entry count so a flood of random codes can only push
 * out older entries, never grow memory without limit.
 */
export class MemoryLinkCache implements LinkCache {
  private readonly lru: LRUCache<string, CacheEntry>;
  private readonly negativeTtlMs: number;

  constructor(opts: MemoryLinkCacheOptions) {
    this.negativeTtlMs = opts.negativeTtlMs;
    this.lru = new LRUCache<string, CacheEntry>({
      max: opts.maxEntries,
      ttl: opts.ttlMs,
      // Expired entries are dropped lazily on read; `max` bounds memory, so no purge timer is needed.
      ttlAutopurge: false,
    });
  }

  get(code: string): Promise<CacheEntry | undefined> {
    return Promise.resolve(this.lru.get(code));
  }

  set(code: string, link: CachedLink): Promise<void> {
    this.lru.set(code, link);
    return Promise.resolve();
  }

  setMissing(code: string): Promise<void> {
    this.lru.set(code, MISSING, { ttl: this.negativeTtlMs });
    return Promise.resolve();
  }

  delete(code: string): Promise<void> {
    this.lru.delete(code);
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.lru.clear();
    return Promise.resolve();
  }

  /** Number of entries currently held (tests and diagnostics). */
  get size(): number {
    return this.lru.size;
  }
}
