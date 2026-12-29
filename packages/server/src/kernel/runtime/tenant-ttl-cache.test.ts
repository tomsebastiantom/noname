import { describe, expect, it, vi } from "vitest";
import { TenantTtlCache } from "./tenant-ttl-cache";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("TenantTtlCache", () => {
  it("single-flights concurrent loads and reuses the value within the TTL", async () => {
    let now = 1_000;
    const load = vi.fn(async (tenantId: string) => `value:${tenantId}`);
    const cache = new TenantTtlCache<string>({ load, ttlMs: 100, now: () => now });

    await expect(Promise.all([cache.get("org-1"), cache.get("org-1")])).resolves.toEqual([
      "value:org-1",
      "value:org-1",
    ]);
    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    expect(load).toHaveBeenCalledTimes(1);

    now += 101;
    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not cache a load that finishes after invalidation", async () => {
    const now = 1_000;
    const stale = deferred<string>();
    const fresh = deferred<string>();
    const queued = [stale.promise, fresh.promise];
    const load = vi.fn((_tenantId: string) => queued.shift()!);
    const cache = new TenantTtlCache<string>({ load, ttlMs: 100, now: () => now });

    const staleRead = cache.get("org-1");
    cache.invalidate("org-1");
    const freshRead = cache.get("org-1");
    stale.resolve("stale");
    fresh.resolve("fresh");

    await expect(staleRead).resolves.toBe("stale");
    await expect(freshRead).resolves.toBe("fresh");
    await expect(cache.get("org-1")).resolves.toBe("fresh");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
