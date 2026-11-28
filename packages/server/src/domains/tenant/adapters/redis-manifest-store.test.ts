import { describe, expect, it } from "vitest";
import type { CatalogManifest, CatalogManifestRemote } from "../ports";
import { createRedisManifestStore, type ManifestRedis } from "./redis-manifest-store";

/**
 * The tenant manifest is the only copy (no Postgres source), so its writes must NOT expire: a TTL would
 * delete it and reads would fall back to the empty default. This is the inverse of the earlier "give
 * the cache a TTL" change, and the reason is recorded in the adapter: expiry only becomes correct once
 * the manifest has a durable source.
 */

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

type Write = { key: string; value: string; token?: string; seconds?: number };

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

describe("createRedisManifestStore durability", () => {
  it("writes the manifest without an expiry", async () => {
    const { redis, writes, values } = fakeRedis();
    const store = createRedisManifestStore(redis);

    await store.set("org-1", manifest);

    expect(writes).toHaveLength(1);
    expect(writes[0]?.key).toBe("tenant:manifest:org-1");
    expect(writes[0]?.token).toBeUndefined();
    expect(writes[0]?.seconds).toBeUndefined();
    expect(JSON.parse(values.get("tenant:manifest:org-1") ?? "null")).toEqual(manifest);
  });

  it("addComponent does not expire the only copy either", async () => {
    const { redis, writes, values } = fakeRedis();
    const store = createRedisManifestStore(redis);

    await store.addComponent("org-1", remote);

    expect(writes).toHaveLength(1);
    expect(writes[0]?.token).toBeUndefined();
    expect(JSON.parse(values.get("tenant:manifest:org-1") ?? "null").private).toEqual(remote);
  });

  it("removeComponent keeps the key and clears the private entry", async () => {
    const seeded = JSON.stringify({ ...manifest, private: remote });
    const { redis, writes, values } = fakeRedis({ "tenant:manifest:org-1": seeded });
    const store = createRedisManifestStore(redis);

    await store.removeComponent("org-1", "private-ui");

    expect(writes).toHaveLength(1);
    expect(writes[0]?.token).toBeUndefined();
    expect(JSON.parse(values.get("tenant:manifest:org-1") ?? "null").private).toBeUndefined();
  });

  it("reads a stored manifest back", async () => {
    const { redis } = fakeRedis({ "tenant:manifest:org-1": JSON.stringify(manifest) });
    const store = createRedisManifestStore(redis);

    await expect(store.get("org-1")).resolves.toEqual(manifest);
    await expect(store.get("org-2")).resolves.toBeNull();
  });

  it("keeps the build-status TTL (transient by nature, one day)", async () => {
    const { redis, writes } = fakeRedis();
    const store = createRedisManifestStore(redis);

    await store.setBuildStatus("build-1", "completed");

    expect(writes[0]?.key).toBe("tenant:build:build-1");
    expect(writes[0]?.token).toBe("EX");
    expect(writes[0]?.seconds).toBe(86_400);
  });
});
