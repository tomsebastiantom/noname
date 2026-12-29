/**
 * Per-org read cache with single-flight loading, a short TTL, and generation-fenced invalidation.
 *
 * A cache entry is only written when the org generation that started the load is still current, so
 * an invalidated in-flight read cannot restore stale data. `invalidate` is synchronous and is meant
 * to be called by the owning domain's write path and its cross-replica change events.
 */
export interface OrgTtlCacheOptions<T> {
  load: (orgId: string) => Promise<T>;
  ttlMs: number;
  now?: () => number;
}

export class OrgTtlCache<T> {
  private readonly loadValue: (orgId: string) => Promise<T>;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();
  private readonly inFlight = new Map<string, { version: number; promise: Promise<T> }>();
  private readonly versions = new Map<string, number>();

  constructor(options: OrgTtlCacheOptions<T>) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new RangeError("org cache ttl must be a positive finite number of milliseconds");
    }
    this.loadValue = options.load;
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? Date.now;
  }

  async get(orgId: string): Promise<T> {
    const cached = this.entries.get(orgId);
    if (cached) {
      if (cached.expiresAt > this.now()) return cached.value;
      this.entries.delete(orgId);
    }

    const version = this.versions.get(orgId) ?? 0;
    const pending = this.inFlight.get(orgId);
    if (pending?.version === version) return pending.promise;

    const promise = this.loadValue(orgId)
      .then((value) => {
        if ((this.versions.get(orgId) ?? 0) === version) {
          this.entries.set(orgId, { value, expiresAt: this.now() + this.ttlMs });
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(orgId)?.promise === promise) {
          this.inFlight.delete(orgId);
        }
      });
    this.inFlight.set(orgId, { version, promise });
    return promise;
  }

  /** Drop the cached value and fence any load that started before this call. */
  invalidate(orgId: string): void {
    this.versions.set(orgId, (this.versions.get(orgId) ?? 0) + 1);
    this.entries.delete(orgId);
    this.inFlight.delete(orgId);
  }
}
