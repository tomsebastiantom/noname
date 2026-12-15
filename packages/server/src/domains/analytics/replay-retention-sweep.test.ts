import { describe, expect, it, vi } from "vitest";
import type { ReplayChunkRow } from "./ports";
import {
  resetReplayAvailabilityCacheForTests,
  sharedReplayAvailabilityCache,
} from "./replay-availability-cache";
import { DEFAULT_MAX_BYTES, ReplayRetentionError } from "./replay-retention";
import {
  createReplayRetentionSweep,
  REPLAY_SWEEP_ORG_LIMIT,
  rotateOrgs,
} from "./replay-retention-sweep";

/**
 * The scheduled replay sweep is the console's "Apply retention now" on a timer, so these pin the four promises the
 * brief made: a dry run reports and deletes nothing, an apply removes expired rows, the orphan path removes a session
 * only when every sampled chunk is `missing` (a `present` or `unavailable` answer keeps it), and one failing tenant
 * cannot stop the others.
 */
const NOW = new Date("2026-12-05T12:00:00.000Z");
const DAY = 86_400_000;
const POLICY = {
  retentionDays: 30,
  maxBytes: DEFAULT_MAX_BYTES,
  source: "default" as const,
  state: "ok" as const,
  updatedAt: null,
};

function row(id: string, sessionId: string, daysAgo: number): ReplayChunkRow {
  return {
    eventId: id,
    sessionId,
    timestamp: new Date(NOW.getTime() - daysAgo * DAY),
    storageKey: `replays/org/${sessionId}/${id}.json.gz`,
    bytes: 100,
  };
}

/** Expired row + an orphaned session (all sampled chunks missing) + a playable session (chunk present). */
function sampleRows(): ReplayChunkRow[] {
  return [
    row("exp-1", "sess-expired", 40),
    row("orph-1", "sess-orphan", 2),
    row("orph-2", "sess-orphan", 2),
    row("keep-1", "sess-keep", 2),
  ];
}

function harness(
  rowsByOrg: Record<string, ReplayChunkRow[]>,
  overrides: {
    probe?: (key: string) => "present" | "missing" | "unavailable";
    policyFor?: (orgId: string) => Promise<typeof POLICY>;
  } = {},
) {
  const logLines: string[] = [];
  const deletedIds: string[] = [];
  const deletedKeys: string[] = [];
  const storage = {
    sizeOf: vi.fn(async () => 100),
    headChunk: vi.fn(async (key: string) =>
      overrides.probe ? overrides.probe(key) : key.includes("orphan") ? "missing" : "present",
    ),
    deleteChunks: vi.fn(async (keys: string[]) => {
      deletedKeys.push(...keys);
      return { removedKeys: keys, failedKeys: [] };
    }),
  };
  const analytics = {
    listReplayOrgIds: vi.fn(async () => Object.keys(rowsByOrg)),
    listReplayChunkRows: vi.fn(async (orgId: string) => rowsByOrg[orgId] ?? []),
    deleteReplayChunkEvents: vi.fn(async (_orgId: string, eventIds: string[]) => {
      deletedIds.push(...eventIds);
      return eventIds.length;
    }),
  };
  const retention = {
    resolveForPurge: vi.fn(async (orgId: string) =>
      overrides.policyFor ? overrides.policyFor(orgId) : POLICY,
    ),
  };
  const sweep = createReplayRetentionSweep({
    analytics,
    storage,
    retention,
    now: () => NOW,
    log: (line) => logLines.push(line),
  });
  return { sweep, storage, analytics, retention, logLines, deletedIds, deletedKeys };
}

describe("replay-retention sweep — dry run", () => {
  it("reports the expired rows and the orphan rows, and deletes neither a row nor a blob", async () => {
    const ctx = harness({ org: sampleRows() });

    const result = await ctx.sweep({ dryRun: true });

    // 1 expired row + 2 orphan rows; the playable session is kept.
    expect(result).toEqual({ items: 3, dryRun: true });
    expect(ctx.analytics.deleteReplayChunkEvents).not.toHaveBeenCalled();
    expect(ctx.storage.deleteChunks).not.toHaveBeenCalled();
    // The expired session is already deletable for expiry; it must not be probed (and must not be counted twice).
    const probed = ctx.storage.headChunk.mock.calls.map(([key]) => key as string);
    expect(probed.every((key) => !key.includes("sess-expired"))).toBe(true);
    expect(ctx.logLines.join("\n")).toContain("dry-run");
  });

  it("still asks the store whether a session is orphaned, so its count is the count an apply would act on", async () => {
    const ctx = harness({ org: sampleRows() });

    await ctx.sweep({ dryRun: true });

    expect(ctx.storage.headChunk).toHaveBeenCalled();
    expect(ctx.logLines.join("\n")).toMatch(/orphaned session/);
  });
});

describe("replay-retention sweep — apply", () => {
  it("invalidates the shared availability cache after deleting recordings", async () => {
    resetReplayAvailabilityCacheForTests();
    const key = "replays/org/sess-expired/exp-1.json.gz";
    const cache = sharedReplayAvailabilityCache();
    await cache.resolve(key, async () => "present");
    expect(cache.get(key)).toBe("present");

    const ctx = harness({ org: sampleRows() });
    await ctx.sweep({ dryRun: false });

    expect(cache.get(key)).toBeUndefined();
  });

  it("removes expired rows and the orphaned session, and keeps a session with a present chunk", async () => {
    const ctx = harness({ org: sampleRows() });

    const result = await ctx.sweep({ dryRun: false });

    expect(result).toEqual({ items: 3, dryRun: false });
    expect(ctx.deletedIds.sort()).toEqual(["exp-1", "orph-1", "orph-2"]);
    // Only the expired blob is deleted: the orphaned session's blobs are already gone, so there is nothing to delete.
    expect(ctx.deletedKeys).toEqual(["replays/org/sess-expired/exp-1.json.gz"]);
    expect(ctx.logLines.join("\n")).toContain("applied");
  });

  it("keeps a session when any sampled chunk is present, even if another sample is missing", async () => {
    const ctx = harness(
      { org: [row("keep-1", "sess-keep", 2), row("keep-2", "sess-keep", 2)] },
      { probe: (key) => (key.includes("keep-1") ? "present" : "missing") },
    );

    const result = await ctx.sweep({ dryRun: false });

    expect(result.items).toBe(0);
    expect(ctx.analytics.deleteReplayChunkEvents).not.toHaveBeenCalled();
  });

  it("never deletes when the store answers `unavailable` — an outage is not evidence the recording is gone", async () => {
    const ctx = harness({ org: [row("ghost-1", "sess-ghost", 2)] }, { probe: () => "unavailable" });

    const result = await ctx.sweep({ dryRun: false });

    expect(result.items).toBe(0);
    expect(ctx.storage.deleteChunks).not.toHaveBeenCalled();
    expect(ctx.analytics.deleteReplayChunkEvents).not.toHaveBeenCalled();
  });

  it("does not treat a session inside the grace window as an orphan", async () => {
    // `now` is fixed and the row is written an hour ago: an upload may still be in flight.
    const fresh = {
      ...row("fresh-1", "sess-fresh", 0),
      timestamp: new Date(NOW.getTime() - 3_600_000),
    };
    const ctx = harness({ org: [fresh] });

    const result = await ctx.sweep({ dryRun: false });

    expect(result.items).toBe(0);
    expect(ctx.storage.headChunk).not.toHaveBeenCalled();
    expect(ctx.analytics.deleteReplayChunkEvents).not.toHaveBeenCalled();
  });
});

describe("replay-retention sweep — tenant isolation", () => {
  it("skips a tenant whose policy is unreadable and still sweeps the others", async () => {
    const ctx = harness(
      {
        "org-bad": [row("bad-1", "sess-bad", 40)],
        "org-good": [row("good-1", "sess-good", 40)],
      },
      {
        policyFor: async (orgId) => {
          if (orgId === "org-bad") {
            throw new ReplayRetentionError(
              "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
              "policy unreadable",
            );
          }
          return POLICY;
        },
      },
    );

    const result = await ctx.sweep({ dryRun: false });

    // Fail closed: the bad tenant is not purged with the default window, and the good one still runs.
    expect(result).toEqual({ items: 1, dryRun: false });
    expect(ctx.analytics.deleteReplayChunkEvents).toHaveBeenCalledTimes(1);
    expect(ctx.analytics.deleteReplayChunkEvents.mock.calls[0]?.[0]).toBe("org-good");
    expect(ctx.logLines.join("\n")).toContain(
      "org-bad failed: REPLAY_RETENTION_STORAGE_UNAVAILABLE",
    );
  });

  it("fails the tick when no tenant succeeded, instead of recording an ok run with a zero count", async () => {
    const ctx = harness(
      { "org-bad": [row("bad-1", "sess-bad", 40)] },
      {
        policyFor: async () => {
          throw new ReplayRetentionError(
            "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
            "policy unreadable",
          );
        },
      },
    );

    await expect(ctx.sweep({ dryRun: true })).rejects.toThrow(/every tenant/);
    expect(ctx.analytics.listReplayChunkRows).not.toHaveBeenCalled();
  });

  it("reports and does nothing when replay storage is not configured", async () => {
    const logLines: string[] = [];
    const analytics = {
      listReplayOrgIds: vi.fn(async () => ["org"]),
      listReplayChunkRows: vi.fn(async () => []),
      deleteReplayChunkEvents: vi.fn(async () => 0),
    };
    const sweep = createReplayRetentionSweep({
      analytics,
      storage: null,
      retention: { resolveForPurge: vi.fn(async () => POLICY) },
      log: (line) => logLines.push(line),
    });

    await expect(sweep({ dryRun: false })).resolves.toEqual({ items: 0, dryRun: false });
    expect(analytics.listReplayOrgIds).not.toHaveBeenCalled();
    expect(logLines.join("\n")).toContain("not configured");
  });
});

describe("rotateOrgs", () => {
  it("takes a bounded slice and returns the cursor for the next tick", () => {
    const { orgs, nextCursor } = rotateOrgs(["a", "b", "c", "d"], 0, 2);
    expect(orgs).toEqual(["a", "b"]);
    expect(nextCursor).toBe(2);
  });

  it("wraps around, so a large estate is covered across ticks instead of starving the tail", () => {
    const { orgs, nextCursor } = rotateOrgs(["a", "b", "c", "d"], 3, 3);
    expect(orgs).toEqual(["d", "a", "b"]);
    expect(nextCursor).toBe(2);
  });

  it("processes everything when the estate is smaller than the per-tick bound", () => {
    const { orgs, nextCursor } = rotateOrgs(["a", "b"], 0, REPLAY_SWEEP_ORG_LIMIT);
    expect(orgs).toEqual(["a", "b"]);
    expect(nextCursor).toBe(0);
  });

  it("handles an estate with no replay at all", () => {
    expect(rotateOrgs([], 5, 10)).toEqual({ orgs: [], nextCursor: 0 });
  });
});
