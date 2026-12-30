import { z } from "zod";
import type { RouteDescriptor } from "./flags";

/**
 * A stored replay chunk key. The console fetches chunks by key and the chunk route re-validates
 * the key against the reader's org (`assertReplayStorageKey`), so a key is an address, not a
 * credential. Chunk references are ordered **oldest first** — the order the recorder wrote them —
 * because a player that starts mid-timeline paints nothing (rrweb needs the meta +
 * full-snapshot pair first).
 */
export const REPLAY_CHUNK_KEY_RE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*\.json(?:\.gz)?$/;

/**
 * The retention policy wire shape. The bounds are here, on the fields, and the server derives its request validator from
 * them (`replay-retention.ts`) — so a console that offers 3,650 days and a server that accepts 365 cannot disagree.
 *
 * The **defaults** are a product decision and live in the server domain, not in the wire contract.
 */
export const replayRetentionPolicySchema = z.object({
  retentionDays: z.number().int().min(1).max(3650),
  /** 1 TiB hard ceiling: "keep indefinitely" cannot be enforced, so the setting is bounded instead of pretending. */
  maxBytes: z.number().int().min(52_428_800).max(1_099_511_627_776),
  /** `default` until the tenant saves one; `tenant` afterwards. */
  source: z.enum(["default", "tenant"]),
  /**
   * Health of the **stored** object. `ok` includes "nothing stored yet".
   *
   * `invalid` (an out-of-bounds/corrupt object) and `unreadable` (the bucket refused the read) are reported instead of being
   * flattened into the default, because a purge that silently ran with the 30-day default would delete recordings a tenant
   * asked to keep. Destructive paths refuse on either state.
   */
  state: z.enum(["ok", "invalid", "unreadable"]),
  updatedAt: z.string().nullable(),
});

export const replayStorageStatusSchema = z.object({
  configured: z.boolean(),
  endpoint: z.string().nullable(),
});

export const replayRetentionUsageSchema = z.object({
  policy: replayRetentionPolicySchema,
  usage: z.object({
    sessions: z.number().int().nonnegative(),
    chunks: z.number().int().nonnegative(),
    /** Stored chunk bytes where a size is known; unknown sizes are excluded and counted separately. */
    bytes: z.number().int().nonnegative(),
    unknownSizeChunks: z.number().int().nonnegative(),
    expiredSessions: z.number().int().nonnegative(),
    /** `true` when a purge would delete something on its next run. */
    overCap: z.boolean(),
    oldestTimestamp: z.string().nullable(),
  }),
  storage: replayStorageStatusSchema,
});

export const replayRetentionApplySchema = z.object({
  retentionDays: z.number().int().positive(),
  maxBytes: z.number().int().positive(),
  expiredChunks: z.number().int().nonnegative(),
  expiredSessions: z.number().int().nonnegative(),
  evictedSessions: z.number().int().nonnegative(),
  removedBlobs: z.number().int().nonnegative(),
  /** Blobs the store refused on this run; their rows are kept so the next run retries them. */
  failedBlobs: z.number().int().nonnegative(),
  removedRows: z.number().int().nonnegative(),
  removedBytes: z.number().int().nonnegative(),
  /** Rows whose blobs were all gone (orphaned) and were removed by this run. */
  orphanedSessions: z.number().int().nonnegative().default(0),
  orphanedRows: z.number().int().nonnegative().default(0),
  overCap: z.boolean(),
  /** Set when the purge could not run to completion, so a caller sees why instead of a silent no-op. */
  skipped: z.enum(["storage_unavailable", "no_replays"]).nullable(),
});

/**
 * The replay surface, as a descriptor. The session list lives under `/api/observability` with the
 * rest of the investigation workbench (L165); replay chunks and retention stay here.
 */
export const analyticsReplayRouteTable = {
  /** A stored chunk by storage key. The body is recorder-shaped data, so this descriptor carries no response schema. */
  chunk: {
    method: "GET",
    path: "/api/analytics/replay/chunks/:key",
    response: z.array(z.unknown()),
  },
  retention: {
    method: "GET",
    path: "/api/analytics/replay/retention",
    response: replayRetentionUsageSchema,
  },
  retentionUpdate: {
    method: "PUT",
    path: "/api/analytics/replay/retention",
    response: replayRetentionUsageSchema,
  },
  retentionApply: {
    method: "POST",
    path: "/api/analytics/replay/retention/apply",
    response: replayRetentionApplySchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;
