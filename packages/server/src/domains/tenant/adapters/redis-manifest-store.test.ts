import { describe, expect, it } from "vitest";
import type { CatalogManifest, CatalogManifestRemote } from "../ports";
import { createRedisManifestStore, type ManifestRedis } from "./redis-manifest-store";

/**
 * R8: the tenant manifest was written with `SET` and no expiry (`TTL -1` measured live), so a
 * deleted or renamed manifest was served forever. Every write path must now carry an expiry, set in
 * the same command (`SET ... EX`) so it cannot be lost between two commands.
 */

const SEVEN_DAYS_SEC = 7 * 24 * 60 * 60;
const MIN_SEC = SEVEN_DAYS_SEC * 0.9; // 544_320 — jitter floor
const MAX_SEC = SEVEN_DAYS_SEC * 1.1; // 665_280 — jitter ceiling

const manifest: CatalogManifest = {
  platform: { version: "1", hash: "abc" },
  extensions: ["commerce"],
};

const remote: CatalogManifestRemote = {
  name: "private-ui",
  url: "https://cdn.example.com/private-ui/remoteEntry.js",
  hash: "deadbeef",
  version: 1,
};

type Write = { key: string; value: string; token: string; seconds: number };

function fakeRedis(seed: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(seed));
  const writes: Write[] = [];

  const redis: ManifestRedis = {
    async get(key) {
      return values.get(key) ?? null;
    },
    async set(key, value, token, seconds) {
      values.set(key, value);
      writes.push({ key, value, token, seconds });
      return "OK";
    },
  };

  return { redis, values, writes };
}

describe("createRedisManifestStore expiry", () => {
  it("writes the manifest with SET ... EX and a ~7 day jittered TTL", async () => {
    const { redis, writes, values } = fakeRedis();
    const store = createRedisManifestStore(redis);

    await store.set("org-1", manifest);

    expect(writes).toHaveLength(1);
    const [write] = writes;
    expect(write?.key).toBe("tenant:manifest:org-1");
    expect(write?.token).toBe("EX");
    expect(write?.seconds).toBeGreaterThanOrEqual(MIN_SEC);
    expect(write?.seconds).toBeLessThanOrEqual(MAX_SEC);
    expect(Number.isInteger(write?.seconds)).toBe(true);
    expect(write?.seconds).toBeGreaterThan(0);
    expect(JSON.parse(values.get("tenant:manifest:org-1") ?? "null")).toEqual(manifest);
  });

  it("addComponent refreshes the expiry instead of leaving the key unbounded", async () => {
    const { redis, writes, values } = fakeRedis();
    const store = createRedisManifestStore(redis);

    await store.addComponent("org-1", remote);

    expect(writes).toHaveLength(1);
    expect(writes[0]?.seconds).toBeGreaterThanOrEqual(MIN_SEC);
    expect(writes[0]?.seconds).toBeLessThanOrEqual(MAX_SEC);
    expect(JSON.parse(values.get("tenant:manifest:org-1") ?? "null").private).toEqual(remote);
  });

  it("removeComponent keeps the key bounded too", async () => {
    const seeded = JSON.stringify({ ...manifest, private: remote });
    const { redis, writes } = fakeRedis({ "tenant:manifest:org-1": seeded });
    const store = createRedisManifestStore(redis);

    await store.removeComponent("org-1", "private-ui");

    expect(writes).toHaveLength(1);
    expect(writes[0]?.seconds).toBeGreaterThanOrEqual(MIN_SEC);
    expect(writes[0]?.seconds).toBeLessThanOrEqual(MAX_SEC);
  });

  it("reads a stored manifest back", async () => {
    const { redis } = fakeRedis({ "tenant:manifest:org-1": JSON.stringify(manifest) });
    const store = createRedisManifestStore(redis);

    await expect(store.get("org-1")).resolves.toEqual(manifest);
    await expect(store.get("org-2")).resolves.toBeNull();
  });

  it("leaves the build-status TTL as it was (one day)", async () => {
    const { redis, writes } = fakeRedis();
    const store = createRedisManifestStore(redis);

    await store.setBuildStatus("build-1", "completed");

    expect(writes[0]?.key).toBe("tenant:build:build-1");
    expect(writes[0]?.seconds).toBe(86_400);
  });
});
