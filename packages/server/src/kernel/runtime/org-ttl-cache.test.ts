import { describe, expect, it, vi } from "vitest";
import { OrgTtlCache } from "./org-ttl-cache";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("OrgTtlCache", () => {
  it("single-flights concurrent loads and reuses the value within the TTL", async () => {
    let now = 1_000;
    const load = vi.fn(async (orgId: string) => `value:${orgId}`);
    const cache = new OrgTtlCache<string>({ load, ttlMs: 100, maxEntries: 10, now: () => now });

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

  it("evicts the least recently used org when the entry cap is reached", async () => {
    const now = 1_000;
    const load = vi.fn(async (orgId: string) => `value:${orgId}`);
    const cache = new OrgTtlCache<string>({
      load,
      ttlMs: 1_000,
      maxEntries: 2,
      now: () => now,
    });

    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    await expect(cache.get("org-2")).resolves.toBe("value:org-2");
    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    await expect(cache.get("org-3")).resolves.toBe("value:org-3");

    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    expect(load).toHaveBeenCalledTimes(3);
    await expect(cache.get("org-2")).resolves.toBe("value:org-2");
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("prunes expired entries before applying the entry cap", async () => {
    let now = 1_000;
    const load = vi.fn(async (orgId: string) => `value:${orgId}`);
    const cache = new OrgTtlCache<string>({
      load,
      ttlMs: 100,
      maxEntries: 2,
      now: () => now,
    });

    await cache.get("org-1");
    now += 50;
    await cache.get("org-2");
    now += 10;
    await cache.get("org-1");
    now += 41;
    await cache.get("org-3");

    await cache.get("org-2");
    expect(load).toHaveBeenCalledTimes(3);
    await cache.get("org-4");
    expect(load).toHaveBeenCalledTimes(4);
    await cache.get("org-3");
    expect(load).toHaveBeenCalledTimes(5);
    await cache.get("org-2");
    expect(load).toHaveBeenCalledTimes(6);
  });

  it("prunes expired entries when a load finishes, before evicting a live entry", async () => {
    let now = 1_000;
    const org3 = deferred<string>();
    const load = vi.fn((orgId: string) =>
      orgId === "org-3" ? org3.promise : Promise.resolve(`value:${orgId}`),
    );
    const cache = new OrgTtlCache<string>({
      load,
      ttlMs: 100,
      maxEntries: 2,
      now: () => now,
    });

    await cache.get("org-1"); // expires at 1100
    now += 50;
    await cache.get("org-2"); // expires at 1150
    now += 10;
    await cache.get("org-1"); // refresh recency without extending TTL
    const pending = cache.get("org-3");
    await flushMicrotasks();
    now += 41; // org-1 is now expired, org-2 is still live
    org3.resolve("value:org-3");

    await expect(pending).resolves.toBe("value:org-3");
    await expect(cache.get("org-2")).resolves.toBe("value:org-2");
    expect(load).toHaveBeenCalledTimes(3);
    await cache.get("org-4");
    expect(load).toHaveBeenCalledTimes(4);
    await cache.get("org-3");
    expect(load).toHaveBeenCalledTimes(5);
    await cache.get("org-2");
    expect(load).toHaveBeenCalledTimes(6);
  });

  it("expires exactly at the TTL boundary and respects the entry cap", async () => {
    let now = 1_000;
    const load = vi.fn(async (orgId: string) => `value:${orgId}`);
    const cache = new OrgTtlCache<string>({
      load,
      ttlMs: 100,
      maxEntries: 1,
      now: () => now,
    });

    await cache.get("org-1");
    now = 1_099;
    await cache.get("org-1");
    expect(load).toHaveBeenCalledTimes(1);
    now = 1_100;
    await cache.get("org-1");
    expect(load).toHaveBeenCalledTimes(2);
    await cache.get("org-2");
    await cache.get("org-1");
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("does not cache a load that finishes after invalidation", async () => {
    const now = 1_000;
    const stale = deferred<string>();
    const fresh = deferred<string>();
    const queued = [stale.promise, fresh.promise];
    const load = vi.fn((_orgId: string) => queued.shift()!);
    const cache = new OrgTtlCache<string>({ load, ttlMs: 100, maxEntries: 10, now: () => now });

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

  it("does not let an invalidated in-flight load evict a newer cached org", async () => {
    const now = 1_000;
    const stale = deferred<string>();
    const load = vi.fn((orgId: string) =>
      orgId === "org-1" ? stale.promise : Promise.resolve(`value:${orgId}`),
    );
    const cache = new OrgTtlCache<string>({
      load,
      ttlMs: 100,
      maxEntries: 1,
      now: () => now,
    });

    const staleRead = cache.get("org-1");
    cache.invalidate("org-1");
    await expect(cache.get("org-2")).resolves.toBe("value:org-2");

    stale.resolve("stale");
    await expect(staleRead).resolves.toBe("stale");
    await expect(cache.get("org-2")).resolves.toBe("value:org-2");
    expect(load).toHaveBeenCalledTimes(2);
    await cache.get("org-3");
    await cache.get("org-2");
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("does not cache a load whose storage invalidates its org synchronously", async () => {
    const now = 1_000;
    let cache!: OrgTtlCache<string>;
    const load = vi.fn((orgId: string) => {
      if (orgId === "org-1") cache.invalidate("org-1");
      return Promise.resolve(`value:${orgId}`);
    });
    cache = new OrgTtlCache<string>({
      load,
      ttlMs: 100,
      maxEntries: 1,
      now: () => now,
    });

    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    await expect(cache.get("org-1")).resolves.toBe("value:org-1");
    expect(load).toHaveBeenCalledTimes(2);
    await cache.get("org-2");
    await cache.get("org-1");
    await cache.get("org-2");
    expect(load).toHaveBeenCalledTimes(4);
    await cache.get("org-3");
    await cache.get("org-2");
    expect(load).toHaveBeenCalledTimes(6);
  });

  it("keeps a newer same-org load in flight when a stale load settles", async () => {
    const now = 1_000;
    const older = deferred<string>();
    const newer = deferred<string>();
    const queued = [older.promise, newer.promise, Promise.resolve("reloaded")];
    const load = vi.fn((orgId: string) =>
      orgId === "org-1" ? queued.shift()! : Promise.resolve(`value:${orgId}`),
    );
    const cache = new OrgTtlCache<string>({
      load,
      ttlMs: 100,
      maxEntries: 1,
      now: () => now,
    });

    const first = cache.get("org-1");
    await flushMicrotasks();
    cache.invalidate("org-1");
    const second = cache.get("org-1");
    await flushMicrotasks();
    older.resolve("old");
    await expect(first).resolves.toBe("old");

    const third = cache.get("org-1");
    expect(load).toHaveBeenCalledTimes(2);
    newer.resolve("new");
    await expect(second).resolves.toBe("new");
    await expect(third).resolves.toBe("new");
    expect(load).toHaveBeenCalledTimes(2);
    await cache.get("org-2");
    await cache.get("org-1");
    expect(load).toHaveBeenCalledTimes(4);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects an invalid maxEntries bound (%s)",
    (maxEntries) => {
      expect(
        () => new OrgTtlCache<string>({ load: async () => "value", ttlMs: 100, maxEntries }),
      ).toThrow(RangeError);
    },
  );
});
