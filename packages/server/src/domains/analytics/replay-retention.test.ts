import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReplayChunkRow } from "./ports";
import {
  applyReplayRetention,
  DEFAULT_MAX_BYTES,
  DEFAULT_RETENTION_DAYS,
  defaultRetentionPolicy,
  planReplayRetention,
  previewReplayRetention,
  REPLAY_RETENTION_BYTES_BOUNDS,
  REPLAY_RETENTION_DAYS_BOUNDS,
  ReplayRetentionError,
  resolveRetentionPolicy,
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
      state: "ok",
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

  it("refuses to purge when the stored policy cannot be read, instead of using the 30-day default", async () => {
    // The P0: a transient bucket 500 used to become `stored = null` -> default -> purge, deleting a 365-day tenant's recordings.
    const store = createReplayRetentionStore({
      readPolicy: async () => {
        throw new Error("S3 500");
      },
      writePolicy: async () => undefined,
    });

    await expect(store.resolveForPurge(ORG)).rejects.toMatchObject({
      code: "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
      httpStatus: 503,
      details: { policyState: "unreadable" },
    });

    // Display still answers — it must, so the console can say why the purge is blocked — but it is marked unreadable.
    const shown = await store.get(ORG);
    expect(shown.state).toBe("unreadable");
    expect(shown.retentionDays).toBe(DEFAULT_RETENTION_DAYS);
  });

  it("refuses to purge an out-of-bounds stored policy, and refuses a partial update against it", async () => {
    const storage = memoryPolicyStorage({
      [ORG]: {
        retentionDays: 999_999,
        maxBytes: 5 * 1024 ** 3,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    const store = createReplayRetentionStore(storage);

    await expect(store.resolveForPurge(ORG)).rejects.toMatchObject({
      code: "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
      details: { policyState: "invalid" },
    });

    // A partial update cannot merge against the default without silently shortening the window; an explicit full replacement
    // is the repair.
    await expect(store.put(ORG, { retentionDays: 90 })).rejects.toMatchObject({
      code: "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
    });
    const repaired = await store.put(ORG, { retentionDays: 90, maxBytes: 5 * 1024 ** 3 });
    expect(repaired).toMatchObject({ retentionDays: 90, source: "tenant", state: "ok" });
    await expect(store.resolveForPurge(ORG)).resolves.toMatchObject({ retentionDays: 90 });
  });

  it("reports a corrupt stored object as invalid instead of silently becoming the default", () => {
    const resolved = resolveRetentionPolicy({ retentionDays: "soon" });
    // Display may show the default numbers, but the state says the object is unusable — destructive paths refuse it.
    expect(resolved.state).toBe("invalid");
    expect(resolved.policy.retentionDays).toBe(DEFAULT_RETENTION_DAYS);
    expect(resolved.policy.state).toBe("invalid");

    expect(resolveRetentionPolicy(null).state).toBe("ok");
    expect(resolveRetentionPolicy(null).policy.source).toBe("default");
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
        return { removedKeys: keys, failedKeys: [] };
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
        return { removedKeys: keys, failedKeys: [] };
      },
      deleteRows: async (ids) => ids.length,
    });

    // 180 bytes against 100: the two oldest sessions go, which is only possible because the sizes were measured.
    expect(evicted).toHaveLength(2);
  });

  it("a dry run resolves sizes too, so it does not predict 'no eviction' for a run that evicts", async () => {
    // The reported bug: without size resolution the unknown bytes count as 0, the cap looks satisfied, and the dry run said
    // "nothing to do" while the real run evicted two sessions.
    const rows = [row("a", "s1", 3, null), row("b", "s2", 2, null), row("c", "s3", 1, null)];
    const policy = { retentionDays: 30, maxBytes: 100 };

    const naive = planReplayRetention(rows, policy, NOW);
    expect(naive.evictedSessions).toBe(0);

    const preview = await previewReplayRetention({
      policy,
      now: NOW,
      listRows: async () => rows,
      sizeOf: async () => 60,
    });

    expect(preview.evictedSessions).toBe(2);
    expect(preview.storageKeys).toHaveLength(2);
    // All three sizes were resolved, so nothing is left counted as "unknown" in the preview.
    expect(preview).toMatchObject({ sessions: 3, chunks: 3, unknownSizeChunks: 0 });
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

describe("applyReplayRetention — orphaned sessions", () => {
  const policy = { retentionDays: 30, maxBytes: 5 * 1024 ** 3 };

  it("removes a session whose sampled blobs are all missing, after the grace window", async () => {
    const rows = [
      row("orphan-1", "sess-orphan", 2, 100),
      row("orphan-2", "sess-orphan", 2, 100),
      row("keep-1", "sess-keep", 2, 100),
    ];
    const deletedIds: string[] = [];

    const result = await applyReplayRetention({
      policy,
      now: new Date(),
      listRows: async () => rows,
      headChunk: async (key) => (key.includes("sess-orphan") ? "missing" : "present"),
      deleteBlobs: async () => ({ removedKeys: [], failedKeys: [] }),
      deleteRows: async (ids) => {
        deletedIds.push(...ids);
        return ids.length;
      },
    });

    expect(result.orphanedSessions).toBe(1);
    expect(result.orphanedRows).toBe(2);
    expect(deletedIds.sort()).toEqual(["orphan-1", "orphan-2"]);
  });

  it("never deletes when the store is unavailable, and skips sessions inside the grace window", async () => {
    const rows = [row("recent-1", "sess-recent", 0, 100)];
    const deletedIds: string[] = [];

    const result = await applyReplayRetention({
      policy,
      now: new Date(),
      listRows: async () => rows,
      headChunk: async () => "unavailable",
      deleteBlobs: async () => ({ removedKeys: [], failedKeys: [] }),
      deleteRows: async (ids) => {
        deletedIds.push(...ids);
        return ids.length;
      },
    });

    expect(result.orphanedSessions).toBe(0);
    expect(result.orphanedRows).toBe(0);
    expect(deletedIds).toEqual([]);
  });
});
