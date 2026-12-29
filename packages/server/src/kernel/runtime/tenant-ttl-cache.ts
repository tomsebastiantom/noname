/**
 * Per-tenant read cache with single-flight loading, a short TTL, and generation-fenced invalidation.
 *
 * A cache entry is only written when the tenant generation that started the load is still current, so
 * an invalidated in-flight read cannot restore stale data. `invalidate` is synchronous and is meant
 * to be called by the owning domain's write path and its cross-replica change events.
 */
export interface TenantTtlCacheOptions<T> {
  load: (tenantId: string) => Promise<T>;
  ttlMs: number;
  now?: () => number;
}

export class TenantTtlCache<T> {
  private readonly loadValue: (tenantId: string) => Promise<T>;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();
  private readonly inFlight = new Map<string, { version: number; promise: Promise<T> }>();
  private readonly versions = new Map<string, number>();

  constructor(options: TenantTtlCacheOptions<T>) {
    if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) {
      throw new RangeError("tenant cache ttl must be a positive finite number of milliseconds");
    }
    this.loadValue = options.load;
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? Date.now;
  }

  async get(tenantId: string): Promise<T> {
    const cached = this.entries.get(tenantId);
    if (cached) {
      if (cached.expiresAt > this.now()) return cached.value;
      this.entries.delete(tenantId);
    }

    const version = this.versions.get(tenantId) ?? 0;
    const pending = this.inFlight.get(tenantId);
    if (pending?.version === version) return pending.promise;

    const promise = this.loadValue(tenantId)
      .then((value) => {
        if ((this.versions.get(tenantId) ?? 0) === version) {
          this.entries.set(tenantId, { value, expiresAt: this.now() + this.ttlMs });
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(tenantId)?.promise === promise) {
          this.inFlight.delete(tenantId);
        }
      });
    this.inFlight.set(tenantId, { version, promise });
    return promise;
  }

  /** Drop the cached value and fence any load that started before this call. */
  invalidate(tenantId: string): void {
    this.versions.set(tenantId, (this.versions.get(tenantId) ?? 0) + 1);
    this.entries.delete(tenantId);
    this.inFlight.delete(tenantId);
  }
}
