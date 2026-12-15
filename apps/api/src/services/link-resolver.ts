import { MISSING, type CachedLink, type LinkCache } from '../cache/link-cache.js';

export type Resolution =
  | { kind: 'found'; link: CachedLink }
  | { kind: 'expired'; link: CachedLink }
  | { kind: 'missing' };

/** Loads a link by code from the database; null when the code does not exist. */
export type LinkLoader = (code: string) => Promise<CachedLink | null>;

interface InFlightLoad {
  promise: Promise<CachedLink | null>;
  /** Set when the code was invalidated while this load ran: its result must not be cached. */
  stale: boolean;
}

export interface LinkResolverStats {
  hits: number;
  misses: number;
  /** Database queries actually run (misses minus those that joined an in-flight query). */
  loads: number;
}

/**
 * Resolves a short code for the redirect route: cache first, database on a miss.
 *
 * - Negative cache: unknown codes are cached as MISSING so floods of random codes do not reach the DB.
 * - Single-flight: concurrent misses for the same code share one database query.
 * - Expiry is checked on every hit (the expiry is part of the cached value); expired links are evicted.
 */
export class LinkResolver {
  private readonly inFlight = new Map<string, InFlightLoad>();
  readonly stats: LinkResolverStats = { hits: 0, misses: 0, loads: 0 };

  constructor(
    private readonly cache: LinkCache,
    private readonly load: LinkLoader,
    private readonly now: () => number = Date.now,
  ) {}

  async resolve(code: string): Promise<Resolution> {
    const cached = await this.cache.get(code);
    let link: CachedLink | null;
    if (cached !== undefined) {
      this.stats.hits++;
      link = cached === MISSING ? null : cached;
    } else {
      this.stats.misses++;
      link = await this.loadOnce(code);
    }

    if (!link) return { kind: 'missing' };
    if (link.expiresAt !== null && link.expiresAt <= this.now()) {
      await this.cache.delete(code);
      return { kind: 'expired', link };
    }
    return { kind: 'found', link };
  }

  /**
   * Evict a code after its row changed (create, update, delete). Call after the database commit.
   * A load already in flight may have read the old row, so it is marked stale and will not be cached.
   */
  async invalidate(code: string): Promise<void> {
    const pending = this.inFlight.get(code);
    if (pending) {
      pending.stale = true;
      this.inFlight.delete(code);
    }
    await this.cache.delete(code);
  }

  private loadOnce(code: string): Promise<CachedLink | null> {
    const pending = this.inFlight.get(code);
    if (pending) return pending.promise;

    const entry: InFlightLoad = { stale: false, promise: Promise.resolve(null) };
    entry.promise = (async () => {
      this.stats.loads++;
      try {
        const link = await this.load(code);
        if (!entry.stale) {
          if (link) await this.cache.set(code, link);
          else await this.cache.setMissing(code);
        }
        return link;
      } finally {
        if (this.inFlight.get(code) === entry) this.inFlight.delete(code);
      }
    })();
    this.inFlight.set(code, entry);
    return entry.promise;
  }
}
