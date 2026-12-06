import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplayChunkRow } from "./ports";
import {
  applyReplayRetention,
  DEFAULT_MAX_BYTES,
  DEFAULT_RETENTION_DAYS,
  defaultRetentionPolicy,
  effectiveRetentionPolicy,
  planReplayRetention,
  REPLAY_RETENTION_BYTES_BOUNDS,
  REPLAY_RETENTION_DAYS_BOUNDS,
  ReplayRetentionError,
  resolveRetentionUpdate,
  summarizeReplayUsage,
} from "./replay-retention";
import {
  createReplayRetentionStore,
  type ReplayPolicyStorage,
  resetReplayRetentionCacheForTests,
} from "./replay-retention-store";

const ORG = "org-1";
const NOW = new Date("2026-12-05T12:00:00.000Z");
const DAY = 86_400_000;

function row(
  id: string,
  sessionId: string,
  daysAgo: number,
  bytes: number | null,
  key = `replays/${ORG}/${sessionId}/${id}.json.gz`,
): ReplayChunkRow {
  return {
    eventId: id,
    sessionId,
    timestamp: new Date(NOW.getTime() - daysAgo * DAY),
    storageKey: key,
    bytes,
  };
}

function memoryPolicyStorage(initial: Record<string, unknown> = {}): ReplayPolicyStorage & {
  writes: unknown[];
} {
  const stored = new Map<string, unknown>(Object.entries(initial));
  const writes: unknown[] = [];
  return {
    writes,
    async readPolicy(orgId) {
      return stored.get(orgId) ?? null;
    },
    async writePolicy(orgId, policy) {
      writes.push(policy);
      stored.set(orgId, policy);
    },
  };
}

beforeEach(() => {
  resetReplayRetentionCacheForTests();
});

describe("replay retention policy", () => {
  it("applies the 30-day / 5 GiB default when a tenant has never saved one", async () => {
    // The contract is the single source for the bounds, and the defaults are the product decision. Pinned here so a change to
    // either is a deliberate edit rather than a drift.
    expect(REPLAY_RETENTION_DAYS_BOUNDS).toEqual({ min: 1, max: 3650 });
    expect(REPLAY_RETENTION_BYTES_BOUNDS).toEqual({ min: 52_428_800, max: 1_099_511_627_776 });

    const store = createReplayRetentionStore(memoryPolicyStorage());
    const policy = await store.get(ORG);

    expect(policy).toEqual({
      retentionDays: DEFAULT_RETENTION_DAYS,
      maxBytes: DEFAULT_MAX_BYTES,
      source: "default",
      updatedAt: null,
    });
  });

  it("honours a raised limit immediately after it is saved (no stale cache window)", async () => {
    const storage = memoryPolicyStorage();
    const store = createReplayRetentionStore(storage);

    // Prime the cache with the default, then save a longer window: without invalidation the next read would keep the old one
    // for the TTL and a purge running on the old window would delete recordings the tenant just asked to keep.
    expect((await store.get(ORG)).retentionDays).toBe(30);

    const saved = await store.put(ORG, { retentionDays: 365 });
    expect(saved.retentionDays).toBe(365);
    expect(saved.source).toBe("tenant");

    const reread = await store.get(ORG);
    expect(reread.retentionDays).toBe(365);
    expect(reread.updatedAt).not.toBeNull();
    expect(storage.writes).toHaveLength(1);
  });

  it("refuses a value outside the contract bounds with a named error", async () => {
    const store = createReplayRetentionStore(memoryPolicyStorage());

    await expect(store.put(ORG, { retentionDays: 3651 })).rejects.toMatchObject({
      code: "REPLAY_RETENTION_OUT_OF_RANGE",
      httpStatus: 400,
    });
    await expect(store.put(ORG, { maxBytes: 1_099_511_627_777 })).rejects.toMatchObject({
      code: "REPLAY_RETENTION_OUT_OF_RANGE",
      details: { field: "maxBytes" },
    });
  });

  it("refuses an indefinite window by name instead of silently clamping it", () => {
    // "Keep forever" cannot be enforced while the storage cap is finite: saying no is the honest answer.
    expect(() =>
      resolveRetentionUpdate(defaultRetentionPolicy(), { keepIndefinitely: true }),
    ).toThrow(ReplayRetentionError);
    try {
      resolveRetentionUpdate(defaultRetentionPolicy(), { retentionDays: null });
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as ReplayRetentionError).code).toBe("REPLAY_RETENTION_UNENFORCEABLE");
    }
  });

  it("refuses to save when the object store is not configured, naming why", async () => {
    const store = createReplayRetentionStore(null);
    await expect(store.put(ORG, { retentionDays: 10 })).rejects.toMatchObject({
      code: "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
      httpStatus: 503,
    });
  });

  it("falls back to the default when the stored object is corrupt, instead of hiding the surface", () => {
    expect(effectiveRetentionPolicy({ retentionDays: "soon" })).toEqual(defaultRetentionPolicy());
    expect(effectiveRetentionPolicy(null)).toEqual(defaultRetentionPolicy());
  });
});

describe("replay retention plan", () => {
  it("expires rows past the window and keeps recent ones", () => {
    const rows = [
      row("old-1", "session-old", 40, 1000),
      row("old-2", "session-old", 39, 1000),
      row("new-1", "session-new", 1, 1000),
    ];

    const plan = planReplayRetention(rows, { retentionDays: 30, maxBytes: DEFAULT_MAX_BYTES }, NOW);

    expect(plan.expiredChunks).toBe(2);
    expect(plan.expiredSessions).toBe(1);
    expect(plan.eventIds.sort()).toEqual(["old-1", "old-2"]);
    expect(plan.storageKeys).toEqual([
      `replays/${ORG}/session-old/old-1.json.gz`,
      `replays/${ORG}/session-old/old-2.json.gz`,
    ]);
    expect(plan.overCap).toBe(false);
  });

  it("evicts the oldest sessions first when the cap is exceeded, whole sessions at a time", () => {
    const rows = [
      row("a-1", "oldest", 20, 4_000),
      row("b-1", "middle", 10, 4_000),
      row("c-1", "newest", 1, 4_000),
    ];

    // 12,000 bytes against a 5,500 cap: one eviction (oldest, 4,000 -> 8,000, still over) then middle (4,000 -> 4,000, fits).
    const plan = planReplayRetention(rows, { retentionDays: 30, maxBytes: 5_500 }, NOW);

    expect(plan.overCap).toBe(true);
    expect(plan.evictedSessions).toBe(2);
    expect(plan.eventIds.sort()).toEqual(["a-1", "b-1"]);
    expect(plan.bytesToRemove).toBe(8_000);
  });

  it("does not evict a session that also has expired chunks twice", () => {
    const rows = [row("old", "session-1", 40, 100), row("fresh", "session-1", 2, 9000)];
    const plan = planReplayRetention(rows, { retentionDays: 30, maxBytes: 1000 }, NOW);
    // Expiry removed the old chunk; the surviving session (9,000) is over the 1,000 cap and is evicted as a whole.
    expect(plan.eventIds.sort()).toEqual(["fresh", "old"]);
    expect(plan.evictedSessions).toBe(1);
  });
});

describe("applyReplayRetention", () => {
  it("deletes expired blobs and their rows together, blobs first", async () => {
    const order: string[] = [];
    const deletedKeys: string[] = [];
    const deletedIds: string[] = [];

    const result = await applyReplayRetention({
      policy: { retentionDays: 30, maxBytes: DEFAULT_MAX_BYTES },
      now: NOW,
      listRows: async () => [row("old", "session-old", 45, 512), row("new", "session-new", 1, 512)],
      deleteBlobs: async (keys) => {
        order.push("blobs");
        deletedKeys.push(...keys);
        return keys.length;
      },
      deleteRows: async (ids) => {
        order.push("rows");
        deletedIds.push(...ids);
        return ids.length;
      },
    });

    expect(deletedKeys).toEqual([`replays/${ORG}/session-old/old.json.gz`]);
    expect(deletedIds).toEqual(["old"]);
    // Blob-first is the recovery story: a crash between the two leaves a row whose blob is gone (visible), not a blob nobody
    // references (invisible, and impossible to find again).
    expect(order).toEqual(["blobs", "rows"]);
    expect(result).toMatchObject({
      expiredChunks: 1,
      expiredSessions: 1,
      removedBlobs: 1,
      removedRows: 1,
    });
  });

  it("resolves sizes the recorder never stored before applying the cap", async () => {
    const rows = [row("a", "s1", 3, null), row("b", "s2", 2, null), row("c", "s3", 1, null)];
    const evicted: string[] = [];

    await applyReplayRetention({
      policy: { retentionDays: 30, maxBytes: 100 },
      now: NOW,
      listRows: async () => rows,
      sizeOf: async (key) => (key.includes("/s1/") ? 60 : 60),
      deleteBlobs: async (keys) => {
        evicted.push(...keys);
        return keys.length;
      },
      deleteRows: async (ids) => ids.length,
    });

    // 180 bytes against 100: the two oldest sessions go, which is only possible because the sizes were measured.
    expect(evicted).toHaveLength(2);
  });
});

describe("summarizeReplayUsage", () => {
  it("counts expired sessions, unknown sizes and an over-cap state", () => {
    const rows = [
      row("old", "expired", 40, 100),
      row("fresh", "live", 1, 4_000),
      row("fresh-2", "live", 2, null),
    ];

    const usage = summarizeReplayUsage(rows, { retentionDays: 30, maxBytes: 3_000 }, NOW);

    expect(usage).toMatchObject({
      sessions: 2,
      chunks: 3,
      bytes: 4_100,
      unknownSizeChunks: 1,
      expiredSessions: 1,
      overCap: true,
    });
    expect(usage.oldestTimestamp).toBe(new Date(NOW.getTime() - 40 * DAY).toISOString());
  });
});

describe("the retention store's cache", () => {
  it("shares one read between concurrent misses", async () => {
    const readPolicy = vi.fn(async () => null);
    const store = createReplayRetentionStore({
      readPolicy,
      writePolicy: async () => undefined,
    });

    await Promise.all([store.get(ORG), store.get(ORG), store.get(ORG)]);
    expect(readPolicy).toHaveBeenCalledTimes(1);
  });
});
