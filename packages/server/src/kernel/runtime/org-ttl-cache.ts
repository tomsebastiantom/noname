/**
 * Per-org read cache with single-flight loading, a short TTL, a bounded LRU, and fenced invalidation.
 *
 * A cache entry is only written when the promise that started the load is still the org's in-flight
 * load, so an invalidated in-flight read cannot restore stale data. TTL bounds freshness; the entry
 * cap bounds retained settled entries (concurrent distinct-org loads remain in flight only until they
 * settle). Expired entries are pruned lazily on get and on cache writes, then the least recently used
 * entry is evicted when the cap is reached. `invalidate` is synchronous and is meant to be called by
 * the owning domain's write path and its cross-replica change events.
 */
export interface OrgTtlCacheOptions<T> {
  load: (orgId: string) => Promise<T>;
  ttlMs: number;
  /** Maximum retained org entries. In-flight loads do not consume a slot until they finish. */
  maxEntries: number;
  now?: () => number;
}

export class OrgTtlCache<T> {
  private readonly loadValue: (orgId: string) => Promise<T>;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();
  private readonly inFlight = new Map<string, Promise<T>>();

  constructor(options: OrgTtlCacheOptions<T>) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new RangeError("org cache ttl must be a positive finite number of milliseconds");
    }
    if (!Number.isInteger(options.maxEntries) || options.maxEntries <= 0) {
      throw new RangeError("org cache maxEntries must be a positive integer");
    }
    this.loadValue = options.load;
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
    this.now = options.now ?? Date.now;
  }

  async get(orgId: string): Promise<T> {
    const now = this.now();
    this.pruneExpired(now);
    const cached = this.entries.get(orgId);
    if (cached) {
      // Refresh recency so the bounded Map evicts the least recently used org.
      this.entries.delete(orgId);
      this.entries.set(orgId, cached);
      return cached.value;
    }

    const pending = this.inFlight.get(orgId);
    if (pending) return pending;

    // Defer the load until its promise can be registered first, so even a load that synchronously
    // invalidates its own org is fenced by the identity check below.
    const promise = Promise.resolve()
      .then(() => this.loadValue(orgId))
      .then((value) => {
        if (this.inFlight.get(orgId) === promise) {
          this.store(orgId, value, this.now());
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(orgId) === promise) {
          this.inFlight.delete(orgId);
        }
      });
    this.inFlight.set(orgId, promise);
    return promise;
  }

  /** Drop the cached value and fence any load that started before this call. */
  invalidate(orgId: string): void {
    this.entries.delete(orgId);
    this.inFlight.delete(orgId);
  }

  private pruneExpired(now: number): void {
    for (const [orgId, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(orgId);
    }
  }

  private store(orgId: string, value: T, now: number): void {
    this.pruneExpired(now);
    this.entries.delete(orgId);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(orgId, { value, expiresAt: now + this.ttlMs });
  }
}
