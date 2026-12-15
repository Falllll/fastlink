/**
 * What the redirect hot path needs to know about a link. Small on purpose: it is what the
 * cache stores for every hot code.
 */
export interface CachedLink {
  linkId: string;
  targetUrl: string;
  /** Epoch milliseconds, or null when the link never expires. Checked on every hit. */
  expiresAt: number | null;
}

/** Marker stored for codes that do not exist (negative cache). */
export const MISSING = '__none__';
export type CacheEntry = CachedLink | typeof MISSING;

/**
 * Cache for redirect lookups, keyed by short code. Async so a Redis adapter can implement the
 * same interface later; the in-memory adapter resolves immediately.
 */
export interface LinkCache {
  /** The cached entry, or undefined on a miss. */
  get(code: string): Promise<CacheEntry | undefined>;
  /** Cache a found link (positive TTL). */
  set(code: string, link: CachedLink): Promise<void>;
  /** Remember that a code does not exist (short negative TTL). */
  setMissing(code: string): Promise<void>;
  /** Evict one code. Call after the database change is committed, never before. */
  delete(code: string): Promise<void>;
  clear(): Promise<void>;
}

/** Cache that stores nothing; used to measure the "no cache" baseline (CACHE_ENABLED=false). */
export class NoopLinkCache implements LinkCache {
  get(): Promise<undefined> {
    return Promise.resolve(undefined);
  }
  set(): Promise<void> {
    return Promise.resolve();
  }
  setMissing(): Promise<void> {
    return Promise.resolve();
  }
  delete(): Promise<void> {
    return Promise.resolve();
  }
  clear(): Promise<void> {
    return Promise.resolve();
  }
}
