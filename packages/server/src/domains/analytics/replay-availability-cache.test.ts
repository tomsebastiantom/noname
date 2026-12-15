import { describe, expect, it, vi } from "vitest";
import { createReplayAvailabilityCache } from "./replay-availability-cache";

describe("replay availability cache", () => {
  it("reuses a present/missing result within its TTL and re-probes after expiry", async () => {
    let now = 1_000;
    const cache = createReplayAvailabilityCache({ ttlMs: 30_000, now: () => now });
    const probe = vi.fn(async () => "present" as const);

    await expect(cache.resolve("key", probe)).resolves.toBe("present");
    await expect(cache.resolve("key", probe)).resolves.toBe("present");
    expect(probe).toHaveBeenCalledTimes(1);

    now += 30_001;
    await expect(cache.resolve("key", probe)).resolves.toBe("present");
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("dedupes concurrent probes for one key", async () => {
    let settle: ((state: "present") => void) | undefined;
    const cache = createReplayAvailabilityCache();
    const probe = vi.fn(
      () =>
        new Promise<"present">((resolve) => {
          settle = resolve;
        }),
    );

    const first = cache.resolve("key", probe);
    const second = cache.resolve("key", probe);
    expect(probe).toHaveBeenCalledTimes(1);
    settle?.("present");
    await expect(Promise.all([first, second])).resolves.toEqual(["present", "present"]);
  });

  it("never caches an outage, and clear() prevents an old in-flight probe from repopulating", async () => {
    let settle: ((state: "present") => void) | undefined;
    const cache = createReplayAvailabilityCache();
    const unavailable = vi.fn(async () => "unavailable" as const);
    await expect(cache.resolve("down", unavailable)).resolves.toBe("unavailable");
    await expect(cache.resolve("down", unavailable)).resolves.toBe("unavailable");
    expect(unavailable).toHaveBeenCalledTimes(2);

    const slow = vi.fn(
      () =>
        new Promise<"present">((resolve) => {
          settle = resolve;
        }),
    );
    const oldRequest = cache.resolve("key", slow);
    cache.clear();
    settle?.("present");
    await expect(oldRequest).resolves.toBe("present");
    expect(cache.get("key")).toBeUndefined();
  });
});
