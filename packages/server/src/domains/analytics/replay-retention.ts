import { analyticsReplayRouteTable } from "@noname/contracts";
import { z } from "zod";
import { DomainError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import type { ReplayChunkRow } from "./ports";

/**
 * Replay retention: the tenant's window and storage cap, and the plan that enforces both.
 *
 * The policy is a product decision with two numbers and a reason:
 *
 * - **30 days by default.** Replay is the most sensitive analytics surface (it is a full DOM recording), so a tenant that never
 *   opens this page must not keep recordings forever. Sentry's and PostHog's replay products both default to a bounded window
 *   (PostHog 30 days) rather than to "forever".
 * - **5 GiB by default, 1 TiB hard ceiling.** Storage is billed per byte and the recorder is lossy about size; a cap makes the
 *   promise enforceable. "Keep indefinitely" is refused (not silently clamped) because it cannot be enforced: ClickHouse rows
 *   would age out at the table's 90-day TTL while the blobs would not, which is exactly the split-brain this feature removes.
 *
 * Bounds are **not** restated here: they are the contract's own `.min()/.max()` on `replayRetentionPolicySchema`, and the
 * request validator below is derived from those fields, so the console copy, the server validator and the tests cannot drift.
 */

const DAY_MS = 86_400_000;

export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_MAX_BYTES = 5 * 1024 ** 3;

export type ReplayRetentionPolicy = z.infer<
  typeof analyticsReplayRouteTable.retention.response
>["policy"];

type NumberBounds = { min: number; max: number };

/** Read a field's bounds from the contract schema (the single source), falling back to a safe range if zod changes shape. */
function boundsOf(schema: unknown): NumberBounds {
  const candidate = schema as { minValue?: unknown; maxValue?: unknown };
  const min = typeof candidate.minValue === "number" ? candidate.minValue : 0;
  const max = typeof candidate.maxValue === "number" ? candidate.maxValue : Number.MAX_SAFE_INTEGER;
  return { min, max };
}

const retentionDaysField =
  analyticsReplayRouteTable.retention.response.shape.policy.shape.retentionDays;
const maxBytesField = analyticsReplayRouteTable.retention.response.shape.policy.shape.maxBytes;

export const REPLAY_RETENTION_DAYS_BOUNDS = boundsOf(retentionDaysField);
export const REPLAY_RETENTION_BYTES_BOUNDS = boundsOf(maxBytesField);

const storedPolicySchema = z.object({
  retentionDays: retentionDaysField,
  maxBytes: maxBytesField,
  updatedAt: z.string().optional(),
});

export type ReplayStoredPolicy = z.infer<typeof storedPolicySchema>;

/** The write body: both fields optional, at least one present, each bounded by the contract's own field schema. */
export const replayRetentionUpdateSchema = z
  .object({
    retentionDays: retentionDaysField.optional(),
    maxBytes: maxBytesField.optional(),
  })
  .strict()
  .refine((value) => value.retentionDays !== undefined || value.maxBytes !== undefined, {
    message: "set retentionDays, maxBytes, or both",
  });

export type ReplayRetentionUpdate = z.infer<typeof replayRetentionUpdateSchema>;

/** Named refusals: a caller must be able to branch on *why* a retention request was rejected. */
export type ReplayRetentionErrorCode =
  | "REPLAY_RETENTION_OUT_OF_RANGE"
  | "REPLAY_RETENTION_UNENFORCEABLE"
  | "REPLAY_RETENTION_STORAGE_UNAVAILABLE";

export class ReplayRetentionError extends DomainError {
  constructor(
    code: ReplayRetentionErrorCode,
    message: string,
    details?: Record<string, unknown>,
    httpStatus: 400 | 503 = code === "REPLAY_RETENTION_STORAGE_UNAVAILABLE" ? 503 : 400,
  ) {
    super(message, code, httpStatus, details);
    this.name = "ReplayRetentionError";
  }
}

export function defaultRetentionPolicy(): ReplayRetentionPolicy {
  return {
    retentionDays: DEFAULT_RETENTION_DAYS,
    maxBytes: DEFAULT_MAX_BYTES,
    source: "default",
    state: "ok",
    updatedAt: null,
  };
}

/** `ok` includes "nothing stored"; the other two are reported, never flattened into the default for a destructive path. */
export type ReplayPolicyState = "ok" | "invalid" | "unreadable";

export interface ResolvedRetentionPolicy {
  policy: ReplayRetentionPolicy;
  state: ReplayPolicyState;
}

/**
 * Turn whatever is stored into the displayed policy **and** the health of that object.
 *
 * The distinction is the P0: a missing object is normal and the default applies; an unreadable or out-of-bounds object is not,
 * because a purge running with the 30-day default would silently delete recordings a tenant asked to keep. Display may fall
 * back to the default; destructive paths may not.
 */
export function resolveRetentionPolicy(stored: unknown): ResolvedRetentionPolicy {
  if (stored === null || stored === undefined) {
    return { policy: defaultRetentionPolicy(), state: "ok" };
  }
  const parsed = storedPolicySchema.safeParse(stored);
  if (!parsed.success) {
    noteSwallowed("analytics.replay-retention-policy", parsed.error);
    return { policy: { ...defaultRetentionPolicy(), state: "invalid" }, state: "invalid" };
  }
  return {
    policy: {
      retentionDays: parsed.data.retentionDays,
      maxBytes: parsed.data.maxBytes,
      source: "tenant",
      state: "ok",
      updatedAt: parsed.data.updatedAt ?? null,
    },
    state: "ok",
  };
}

/** A stored policy the purge cannot trust. Thrown by every destructive path, mapped to 503 by the routes and exit 2 by the CLI. */
export function unreadablePolicyError(
  state: ReplayPolicyState,
  orgId?: string,
): ReplayRetentionError {
  return new ReplayRetentionError(
    "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
    `Replay retention cannot run: the stored policy for ${orgId ?? "this org"} is ${state}. Refusing to purge with the default window, because that would delete recordings the tenant asked to keep. Fix or re-save the policy first.`,
    { policyState: state, orgId: orgId ?? null },
  );
}

/** The displayed policy for an unreadable object: the default numbers, marked so the console can say the purge is blocked. */
export function displayRetentionPolicy(stored: unknown): ReplayRetentionPolicy {
  return resolveRetentionPolicy(stored).policy;
}

/** Validate a write against the current policy, refusing an unbounded window with a name of its own. */
export function resolveRetentionUpdate(
  current: ReplayRetentionPolicy,
  update: unknown,
  currentState: ReplayPolicyState = "ok",
): ReplayRetentionPolicy {
  if (update && typeof update === "object") {
    const candidate = update as {
      retentionDays?: unknown;
      maxBytes?: unknown;
      keepIndefinitely?: unknown;
    };
    const days = candidate.retentionDays;
    if (
      candidate.keepIndefinitely === true ||
      days === null ||
      days === "forever" ||
      days === "indefinite"
    ) {
      throw new ReplayRetentionError(
        "REPLAY_RETENTION_UNENFORCEABLE",
        "Replay retention cannot be indefinite: recordings must have an expiry and a storage cap so the purge can enforce both. Set a number of days (1–3,650) instead.",
        { field: "retentionDays", bounds: REPLAY_RETENTION_DAYS_BOUNDS },
      );
    }

    // An unreadable/invalid stored object cannot be the base of a partial update: merging with the default numbers would write
    // a shorter window than the tenant may have chosen. A full replacement (both fields) is the explicit repair.
    const partial = candidate.retentionDays === undefined || candidate.maxBytes === undefined;
    if (currentState !== "ok" && partial) {
      throw unreadablePolicyError(currentState);
    }
  }

  const parsed = replayRetentionUpdateSchema.safeParse(update);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0] ?? "body");
    throw new ReplayRetentionError(
      "REPLAY_RETENTION_OUT_OF_RANGE",
      `Invalid replay retention value for ${field}: ${issue?.message ?? "rejected"}`,
      {
        field,
        bounds: field === "maxBytes" ? REPLAY_RETENTION_BYTES_BOUNDS : REPLAY_RETENTION_DAYS_BOUNDS,
      },
    );
  }

  return {
    retentionDays: parsed.data.retentionDays ?? current.retentionDays,
    maxBytes: parsed.data.maxBytes ?? current.maxBytes,
    source: "tenant",
    state: "ok",
    updatedAt: new Date().toISOString(),
  };
}

/** The retention sweep's row shape is the storage port's (one declaration of a chunk row). */
export type { ReplayChunkRow } from "./ports";

export interface ReplayRetentionPlan {
  /** Chunks past the window. */
  expiredChunks: number;
  expiredSessions: number;
  /** Whole sessions removed to get under the cap — the unit of eviction, because half a session cannot be played. */
  evictedSessions: number;
  eventIds: string[];
  storageKeys: string[];
  /** The rows behind `eventIds`, so the apply step can decide per row whether its blob was actually removed. */
  rows: ReplayChunkRow[];
  bytesToRemove: number;
  /** `true` when the surviving bytes exceeded the cap before eviction. */
  overCap: boolean;
}

function sessionTotals(
  rows: ReplayChunkRow[],
): Map<string, { rows: ReplayChunkRow[]; last: number; bytes: number }> {
  const sessions = new Map<string, { rows: ReplayChunkRow[]; last: number; bytes: number }>();
  for (const row of rows) {
    const entry = sessions.get(row.sessionId) ?? { rows: [], last: 0, bytes: 0 };
    entry.rows.push(row);
    entry.last = Math.max(entry.last, row.timestamp.getTime());
    // An unknown size counts as 0 for the cap: the apply step resolves real sizes before planning, and inventing a number
    // here would evict the wrong sessions.
    entry.bytes += row.bytes ?? 0;
    sessions.set(row.sessionId, entry);
  }
  return sessions;
}

/**
 * Decide what a purge run deletes. Pure, so the two promises are pinned by tests rather than by a live ClickHouse:
 * expiry removes exactly the rows past the window, and the cap evicts **whole, oldest** sessions until the total fits.
 */
export function planReplayRetention(
  rows: ReplayChunkRow[],
  policy: Pick<ReplayRetentionPolicy, "retentionDays" | "maxBytes">,
  now: Date,
): ReplayRetentionPlan {
  const cutoff = now.getTime() - policy.retentionDays * DAY_MS;
  const expired = rows.filter((row) => row.timestamp.getTime() < cutoff);
  const surviving = rows.filter((row) => row.timestamp.getTime() >= cutoff);

  const sessions = sessionTotals(surviving);
  let totalBytes = 0;
  for (const session of sessions.values()) totalBytes += session.bytes;
  const overCap = totalBytes > policy.maxBytes;

  const evicted = new Set<string>();
  const oldestFirst = [...sessions.entries()].sort((a, b) =>
    a[1].last === b[1].last ? (a[0] < b[0] ? -1 : 1) : a[1].last - b[1].last,
  );
  let remaining = totalBytes;
  for (const [sessionId, session] of oldestFirst) {
    if (remaining <= policy.maxBytes) break;
    evicted.add(sessionId);
    remaining -= session.bytes;
  }

  const deletedRows = [...expired, ...surviving.filter((row) => evicted.has(row.sessionId))];
  const storageKeys = [
    ...new Set(
      deletedRows
        .map((row) => row.storageKey)
        .filter((key): key is string => typeof key === "string" && key.length > 0),
    ),
  ];

  return {
    expiredChunks: expired.length,
    expiredSessions: new Set(expired.map((row) => row.sessionId)).size,
    evictedSessions: evicted.size,
    eventIds: deletedRows.map((row) => row.eventId),
    storageKeys,
    rows: deletedRows,
    bytesToRemove: deletedRows.reduce((sum, row) => sum + (row.bytes ?? 0), 0),
    overCap,
  };
}

export interface ReplayRetentionUsageSummary {
  sessions: number;
  chunks: number;
  bytes: number;
  unknownSizeChunks: number;
  expiredSessions: number;
  overCap: boolean;
  oldestTimestamp: string | null;
}

/**
 * What the console shows next to the two settings: how much is stored, how much is already past the window, and whether the cap
 * would evict something on the next purge.
 *
 * Sizes recorded before this change are unknown, so they are **counted**, not estimated — an estimate here would tell a tenant
 * they are over a cap the purge cannot prove.
 */
export function summarizeReplayUsage(
  rows: ReplayChunkRow[],
  policy: Pick<ReplayRetentionPolicy, "retentionDays" | "maxBytes">,
  now: Date,
): ReplayRetentionUsageSummary {
  const cutoff = now.getTime() - policy.retentionDays * DAY_MS;
  const sessions = sessionTotals(rows);

  let bytes = 0;
  let unknownSizeChunks = 0;
  let oldest: number | null = null;
  for (const row of rows) {
    if (row.bytes === null) unknownSizeChunks += 1;
    else bytes += row.bytes;
    const at = row.timestamp.getTime();
    oldest = oldest === null ? at : Math.min(oldest, at);
  }

  let expiredSessions = 0;
  for (const session of sessions.values()) {
    if (session.last < cutoff) expiredSessions += 1;
  }

  return {
    sessions: sessions.size,
    chunks: rows.length,
    bytes,
    unknownSizeChunks,
    expiredSessions,
    overCap: bytes > policy.maxBytes,
    oldestTimestamp: oldest === null ? null : new Date(oldest).toISOString(),
  };
}

export interface ReplayRetentionDeps {
  policy: Pick<ReplayRetentionPolicy, "retentionDays" | "maxBytes">;
  now: Date;
  listRows(): Promise<ReplayChunkRow[]>;
  /** Resolve a blob's stored size for a row that has none. Never guessed: a guessed size evicts the wrong session. */
  sizeOf?(storageKey: string): Promise<number | null>;
  deleteBlobs(keys: string[]): Promise<{ removedKeys: string[]; failedKeys: string[] }>;
  deleteRows(eventIds: string[]): Promise<number>;
  /**
   * Optional availability probe. With it, the sweep also removes **orphaned** sessions: rows older than a grace window
   * whose sampled chunks are all missing from the store. One owner for lifecycle (this sweep), not a second reconciler.
   */
  headChunk?(storageKey: string): Promise<"present" | "missing" | "unavailable">;
  /** Sessions newer than this are never treated as orphaned, so an in-flight upload cannot race the sweep. */
  orphanGraceMs?: number;
}

export interface ReplayRetentionResult {
  expiredChunks: number;
  expiredSessions: number;
  evictedSessions: number;
  removedBlobs: number;
  /** Blobs the store refused; their rows are kept so the next run can retry them. */
  failedBlobs: number;
  removedRows: number;
  removedBytes: number;
  overCap: boolean;
  /** Orphaned sessions (rows whose blobs are all gone) removed by this run. */
  orphanedSessions: number;
  orphanedRows: number;
}

const SIZE_RESOLUTION_BATCH = 8;

/** Fill in sizes the recorder never stored, in bounded batches (the cap needs real bytes, and a purge is not a hot path). */
async function resolveSizes(
  rows: ReplayChunkRow[],
  sizeOf: ReplayRetentionDeps["sizeOf"],
): Promise<ReplayChunkRow[]> {
  if (!sizeOf) return rows;
  const resolved = [...rows];
  const missing = resolved
    .map((row, index) => ({ row, index }))
    .filter((entry) => entry.row.bytes === null && entry.row.storageKey);

  for (let start = 0; start < missing.length; start += SIZE_RESOLUTION_BATCH) {
    const batch = missing.slice(start, start + SIZE_RESOLUTION_BATCH);
    await Promise.all(
      batch.map(async ({ row, index }) => {
        try {
          const bytes = await sizeOf(row.storageKey as string);
          if (bytes !== null) resolved[index] = { ...row, bytes };
        } catch (cause) {
          noteSwallowed("analytics.replay-retention-size", cause);
        }
      }),
    );
  }
  return resolved;
}

/** The rows and sessions a sweep judged orphaned (chunks whose stored blob is gone). */
export interface ReplayOrphanCandidates {
  rows: ReplayChunkRow[];
  sessionIds: string[];
}

export interface ReplayOrphanOptions {
  now: Date;
  headChunk: (storageKey: string) => Promise<"present" | "missing" | "unavailable">;
  /** Sessions newer than this are never treated as orphaned, so an in-flight upload cannot race the sweep. */
  orphanGraceMs?: number;
  /** Rows already planned for expiry/eviction: they are deletable for another reason and must not be counted twice. */
  excludeEventIds?: ReadonlySet<string>;
}

/** Three samples per session is enough to tell "the blobs are gone" from "one object is missing". */
const ORPHAN_HEAD_SAMPLES = 3;
const DEFAULT_ORPHAN_GRACE_MS = 24 * 3_600_000;

/**
 * Judge which surviving sessions are orphans, without deleting anything.
 *
 * The rule is three-valued on purpose: a session past the grace window is orphaned only when every sampled chunk is
 * `missing`. One `present` chunk keeps it (the recording is playable), and one `unavailable` answer keeps it too — a
 * store outage is not evidence that the recording is gone. Shared by the apply path and the dry-run preview so the
 * number an operator sees before enabling a sweep is the number the sweep acts on.
 */
export async function findOrphanedReplaySessions(
  rows: ReplayChunkRow[],
  options: ReplayOrphanOptions,
): Promise<ReplayOrphanCandidates> {
  const grace = options.orphanGraceMs ?? DEFAULT_ORPHAN_GRACE_MS;
  const bySession = new Map<string, ReplayChunkRow[]>();
  for (const row of rows) {
    if (options.excludeEventIds?.has(row.eventId)) continue;
    const group = bySession.get(row.sessionId) ?? [];
    group.push(row);
    bySession.set(row.sessionId, group);
  }

  const orphanRows: ReplayChunkRow[] = [];
  const sessionIds: string[] = [];
  for (const [sessionId, sessionRows] of bySession) {
    const last = Math.max(...sessionRows.map((row) => row.timestamp.getTime()));
    if (options.now.getTime() - last < grace) continue;
    const keys = sessionRows
      .map((row) => row.storageKey)
      .filter((key): key is string => typeof key === "string" && key.length > 0);
    let present = false;
    let unknown = false;
    for (const key of keys.slice(0, ORPHAN_HEAD_SAMPLES)) {
      const state = await options.headChunk(key);
      if (state === "present") {
        present = true;
        break;
      }
      if (state === "unavailable") unknown = true;
    }
    if (!present && !unknown) {
      orphanRows.push(...sessionRows);
      sessionIds.push(sessionId);
    }
  }
  return { rows: orphanRows, sessionIds };
}

/** A dry run's answer: the same plan the purge would execute, with sizes resolved (a dry run that skipped them lied). */
export interface ReplayRetentionPreview extends ReplayRetentionPlan {
  sessions: number;
  chunks: number;
  unknownSizeChunks: number;
  /** Orphaned sessions the same run would remove — 0 when no `headChunk` probe was supplied. */
  orphanedSessions: number;
  orphanedRows: number;
}

/**
 * Resolve sizes and plan, without deleting. Used by the CLI's `--dry-run` and by the scheduled sweep's dry-run (the apply
 * route runs the real plan, which resolves sizes itself), so an operator can see evictions that only appear once blob
 * sizes are measured — and, when a `headChunk` probe is supplied, the orphans the sweep would remove.
 */
export async function previewReplayRetention(
  deps: Omit<ReplayRetentionDeps, "deleteBlobs" | "deleteRows">,
): Promise<ReplayRetentionPreview> {
  const rows = await resolveSizes(await deps.listRows(), deps.sizeOf);
  const plan = planReplayRetention(rows, deps.policy, deps.now);
  const orphans = deps.headChunk
    ? await findOrphanedReplaySessions(rows, {
        now: deps.now,
        headChunk: deps.headChunk,
        orphanGraceMs: deps.orphanGraceMs,
        excludeEventIds: new Set(plan.eventIds),
      })
    : { rows: [], sessionIds: [] };
  return {
    ...plan,
    sessions: new Set(rows.map((row) => row.sessionId)).size,
    chunks: rows.length,
    unknownSizeChunks: rows.filter((row) => row.bytes === null).length,
    orphanedSessions: orphans.sessionIds.length,
    orphanedRows: orphans.rows.length,
  };
}

/**
 * Enforce the policy for one org: delete blobs first, then their rows.
 *
 * The order is the recovery story. A crash between the two leaves rows whose blobs are gone — visible, and exactly what the
 * "missing blob" badge reports. Row-first would leave blobs nobody references: invisible, unbilled to any session, and
 * impossible to find again without a bucket listing.
 */
export async function applyReplayRetention(
  deps: ReplayRetentionDeps,
): Promise<ReplayRetentionResult> {
  const rows = await resolveSizes(await deps.listRows(), deps.sizeOf);
  const plan = planReplayRetention(rows, deps.policy, deps.now);

  const deletion =
    plan.storageKeys.length > 0
      ? await deps.deleteBlobs(plan.storageKeys)
      : { removedKeys: [] as string[], failedKeys: [] as string[] };
  const deleted = new Set(deletion.removedKeys);

  // Orphans: rows that survive with no blob anywhere. Judged here (not in a second script) so lifecycle has one owner;
  // the grace window keeps an upload that is between "row written" and "blob stored" out of the sweep. The same judge
  // backs the dry-run preview, so what an operator is shown is what an apply acts on.
  const planned = new Set(plan.eventIds);
  const orphans = deps.headChunk
    ? await findOrphanedReplaySessions(rows, {
        now: deps.now,
        headChunk: deps.headChunk,
        orphanGraceMs: deps.orphanGraceMs,
        excludeEventIds: planned,
      })
    : { rows: [] as ReplayChunkRow[], sessionIds: [] as string[] };
  const orphanRows = orphans.rows;

  // Rows are deleted only for blobs the store confirmed. A per-key `DeleteObjects` error leaves the blob in place; deleting its
  // row anyway would orphan the blob — invisible, unbilled, and impossible to find again without a bucket listing. A row with
  // no key has no blob, so it is always deletable. Orphan rows are deletable by definition (their blobs are gone).
  const deletable = [
    ...plan.rows.filter((row) => !row.storageKey || deleted.has(row.storageKey)),
    ...orphanRows,
  ];
  const removedRows =
    deletable.length > 0 ? await deps.deleteRows(deletable.map((row) => row.eventId)) : 0;
  const removedBytes = deletable.reduce((sum, row) => sum + (row.bytes ?? 0), 0);

  return {
    expiredChunks: plan.expiredChunks,
    expiredSessions: plan.expiredSessions,
    evictedSessions: plan.evictedSessions,
    removedBlobs: deletion.removedKeys.length,
    failedBlobs: deletion.failedKeys.length,
    removedRows,
    removedBytes,
    overCap: plan.overCap,
    orphanedSessions: orphans.sessionIds.length,
    orphanedRows: orphanRows.length,
  };
}
