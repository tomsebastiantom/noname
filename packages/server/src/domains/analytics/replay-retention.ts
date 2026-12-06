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
    updatedAt: null,
  };
}

/**
 * Turn whatever is stored into an effective policy.
 *
 * A corrupt or out-of-date stored object is not an error the console can fix — it is replaced by the default, once, and the
 * parse failure is recorded. Refusing to list sessions because a settings blob is malformed would make one bad write hide the
 * whole surface.
 */
export function effectiveRetentionPolicy(stored: unknown): ReplayRetentionPolicy {
  if (!stored) return defaultRetentionPolicy();
  const parsed = storedPolicySchema.safeParse(stored);
  if (!parsed.success) {
    noteSwallowed("analytics.replay-retention-policy", parsed.error);
    return defaultRetentionPolicy();
  }
  return {
    retentionDays: parsed.data.retentionDays,
    maxBytes: parsed.data.maxBytes,
    source: "tenant",
    updatedAt: parsed.data.updatedAt ?? null,
  };
}

/** Validate a write against the current policy, refusing an unbounded window with a name of its own. */
export function resolveRetentionUpdate(
  current: ReplayRetentionPolicy,
  update: unknown,
): ReplayRetentionPolicy {
  if (update && typeof update === "object") {
    const candidate = update as { retentionDays?: unknown; keepIndefinitely?: unknown };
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
  deleteBlobs(keys: string[]): Promise<number>;
  deleteRows(eventIds: string[]): Promise<number>;
}

export interface ReplayRetentionResult {
  expiredChunks: number;
  expiredSessions: number;
  evictedSessions: number;
  removedBlobs: number;
  removedRows: number;
  removedBytes: number;
  overCap: boolean;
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

  const removedBlobs = plan.storageKeys.length > 0 ? await deps.deleteBlobs(plan.storageKeys) : 0;
  const removedRows = plan.eventIds.length > 0 ? await deps.deleteRows(plan.eventIds) : 0;

  return {
    expiredChunks: plan.expiredChunks,
    expiredSessions: plan.expiredSessions,
    evictedSessions: plan.evictedSessions,
    removedBlobs,
    removedRows,
    removedBytes: plan.bytesToRemove,
    overCap: plan.overCap,
  };
}
