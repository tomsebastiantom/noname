import type { ReplayChunkRow } from "./ports";
import { invalidateReplayAvailabilityCache } from "./replay-availability-cache";
import {
  applyReplayRetention,
  previewReplayRetention,
  ReplayRetentionError,
} from "./replay-retention";
import type { ReplayRetentionStore } from "./replay-retention-store";

/**
 * The scheduled form of the console's "Apply retention now" button (`POST /api/analytics/replay/retention/apply`).
 *
 * It runs the **same** service the route runs — the tenant's window and cap, plus the orphan path (`headChunk` probe,
 * grace window for in-flight uploads) — for every tenant that has recorded replay, so there is one retention
 * implementation and not a scheduled copy that can drift from the button.
 *
 * Two deliberate bounds:
 *
 * - **Tenants per tick.** The org list rotates with a cursor, so a large estate is covered across ticks instead of one
 *   tick holding a growing scan; nothing starves, because the cursor wraps.
 * - **Per-tenant work.** The read itself is already bounded in the adapter (oldest-first row scan cap, batched size
 *   resolution, sampled `HEAD`s per session, batched blob/row deletion). This handler reuses those limits rather than
 *   inventing parallel ones.
 *
 * A dry run probes the store (reads only) and reports the exact counts an apply would act on; it never deletes. One
 * tenant failing is logged and the sweep continues; a tick where nothing succeeded throws, so `schedule_runs` records a
 * honest failure instead of an "ok" with a zero count.
 */

/** The analytics slice the apply route uses (the analytics service satisfies it). */
export type ReplayRetentionSweepAnalytics = {
  /** Tenants with at least one stored replay chunk — the bounded work list the CLI uses too. */
  listReplayOrgIds(): Promise<string[]>;
  listReplayChunkRows(orgId: string): Promise<ReplayChunkRow[]>;
  deleteReplayChunkEvents(orgId: string, eventIds: string[]): Promise<number>;
};

/** The blob-store slice the apply route uses (the R2 adapter satisfies it). */
export type ReplayRetentionSweepStorage = {
  sizeOf(storageKey: string): Promise<number | null>;
  headChunk(storageKey: string): Promise<"present" | "missing" | "unavailable">;
  deleteChunks(storageKeys: string[]): Promise<{ removedKeys: string[]; failedKeys: string[] }>;
};

export type ReplayRetentionSweepDeps = {
  analytics: ReplayRetentionSweepAnalytics;
  /** Null when the object store is not configured; the sweep then reports and does nothing, like the route's `skipped`. */
  storage: ReplayRetentionSweepStorage | null;
  /** Fail-closed policy read: `resolveForPurge` refuses an unreadable/invalid policy instead of using the default window. */
  retention: Pick<ReplayRetentionStore, "resolveForPurge">;
  now?: () => Date;
  /** In-flight uploads newer than this are never treated as orphans (the apply route uses the same default). */
  orphanGraceMs?: number;
  /** One line per tenant, plus the overflow notice. The schedules worker logs to the server console. */
  log?: (line: string) => void;
};

export type ReplayRetentionSweepResult = { items: number; dryRun: boolean };
export type ReplayRetentionSweep = (ctx: {
  dryRun: boolean;
}) => Promise<ReplayRetentionSweepResult>;

/**
 * Tenants per tick. The cursor below rotates, so this bounds one tick's runtime without starving any tenant; it is a
 * constant rather than an env knob because a schedule's cadence is already the operator's control.
 */
export const REPLAY_SWEEP_ORG_LIMIT = 100;

/** Take at most `limit` orgs starting at `cursor`, wrapping around; returns the cursor for the next tick. */
export function rotateOrgs(
  orgIds: string[],
  cursor: number,
  limit: number,
): { orgs: string[]; nextCursor: number } {
  if (orgIds.length === 0) return { orgs: [], nextCursor: 0 };
  const start = ((cursor % orgIds.length) + orgIds.length) % orgIds.length;
  const count = Math.min(limit, orgIds.length);
  const orgs: string[] = [];
  for (let index = 0; index < count; index += 1) {
    orgs.push(orgIds[(start + index) % orgIds.length] as string);
  }
  return { orgs, nextCursor: (start + count) % orgIds.length };
}

/** Build the handler the `replay-retention-sweep` definition runs. Structurally a `ScheduleHandler`. */
export function createReplayRetentionSweep(deps: ReplayRetentionSweepDeps): ReplayRetentionSweep {
  const log = deps.log ?? ((line: string) => console.error(line));
  let cursor = 0;

  return async ({ dryRun }) => {
    const storage = deps.storage;
    if (!storage) {
      // The route answers `skipped: "storage_unavailable"` for the same reason: without the store the blobs cannot be
      // probed or deleted, and the per-tenant policy cannot be read, so an apply here would be a claim it cannot keep.
      log("[schedules] replay-retention-sweep skipped: replay storage is not configured");
      return { items: 0, dryRun };
    }

    const allOrgs = await deps.analytics.listReplayOrgIds();
    const { orgs, nextCursor } = rotateOrgs(allOrgs, cursor, REPLAY_SWEEP_ORG_LIMIT);
    cursor = nextCursor;
    if (orgs.length < allOrgs.length) {
      log(
        `[schedules] replay-retention-sweep: ${allOrgs.length - orgs.length} tenant(s) wait for a later tick (${REPLAY_SWEEP_ORG_LIMIT} per tick)`,
      );
    }

    const now = (deps.now ?? (() => new Date()))();
    let items = 0;
    let succeeded = 0;
    const failures: unknown[] = [];

    for (const orgId of orgs) {
      try {
        // Fail closed per tenant, exactly like the route: an unreadable policy is never replaced by the default window.
        const policy = await deps.retention.resolveForPurge(orgId);
        const rows = await deps.analytics.listReplayChunkRows(orgId);
        if (rows.length === 0) {
          succeeded += 1;
          continue;
        }

        if (dryRun) {
          const preview = await previewReplayRetention({
            policy,
            now,
            listRows: async () => rows,
            sizeOf: (key) => storage.sizeOf(key),
            headChunk: (key) => storage.headChunk(key),
            orphanGraceMs: deps.orphanGraceMs,
          });
          // A real run deletes the planned rows whose blob deletion succeeds, plus every orphan row; a dry run cannot
          // know a per-key delete failure in advance, so it reports the rows it would attempt.
          const wouldRemove = preview.rows.length + preview.orphanedRows;
          items += wouldRemove;
          log(
            `[schedules] replay-retention-sweep dry-run ${orgId}: would remove ${wouldRemove} chunk row(s) ` +
              `(${preview.expiredChunks} expired / ${preview.evictedSessions} evicted session(s) / ` +
              `${preview.orphanedSessions} orphaned session(s)), ${preview.storageKeys.length} blob(s), ` +
              `${preview.bytesToRemove} byte(s)`,
          );
        } else {
          const result = await applyReplayRetention({
            policy,
            now,
            listRows: async () => rows,
            sizeOf: (key) => storage.sizeOf(key),
            headChunk: (key) => storage.headChunk(key),
            deleteBlobs: (keys) => storage.deleteChunks(keys),
            deleteRows: (eventIds) => deps.analytics.deleteReplayChunkEvents(orgId, eventIds),
          });
          // The scheduled sweep deletes the same blobs as the manual apply; do not leave the list cache claiming
          // a removed first chunk is still present until its TTL expires.
          invalidateReplayAvailabilityCache();
          items += result.removedRows;
          log(
            `[schedules] replay-retention-sweep applied ${orgId}: expired ${result.expiredChunks} chunk(s)/` +
              `${result.expiredSessions} session(s), evicted ${result.evictedSessions} session(s), ` +
              `orphaned ${result.orphanedSessions} session(s)/${result.orphanedRows} row(s), removed ` +
              `${result.removedRows} row(s)/${result.removedBlobs} blob(s)/${result.removedBytes} byte(s), ` +
              `${result.failedBlobs} blob deletion(s) failed`,
          );
        }
        succeeded += 1;
      } catch (cause) {
        failures.push(cause);
        const reason =
          cause instanceof ReplayRetentionError
            ? `${cause.code}: ${cause.message}`
            : cause instanceof Error
              ? cause.message
              : String(cause);
        log(`[schedules] replay-retention-sweep ${orgId} failed: ${reason}`);
      }
    }

    if (failures.length > 0 && succeeded === 0) {
      // Nothing succeeded, so there is no successful result to report: throw the causes (an `AggregateError`, so the run
      // is recorded as failed with the real reasons instead of an "ok" with a zero count).
      throw new AggregateError(
        failures,
        `replay retention sweep failed for every tenant it attempted (${failures.length}); see the schedule log`,
      );
    }
    return { items, dryRun };
  };
}
