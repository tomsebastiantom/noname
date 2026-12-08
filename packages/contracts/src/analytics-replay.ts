import { z } from "zod";
import type { RouteDescriptor } from "./flags";

/**
 * Replay session summaries, as the console lists them.
 *
 * `storageKeys` is deliberately published: the console fetches chunks by key, and the chunk route re-validates the key against the
 * reader's org (`assertReplayStorageKey`), so a key is an address, not a credential. The keys are ordered **oldest first** —
 * the order the recorder wrote them — because a player that starts mid-timeline paints nothing (rrweb needs the meta +
 * full-snapshot pair first).
 */
const REPLAY_CHUNK_KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*\.json(?:\.gz)?$/;

export const replaySessionSummarySchema = z
  .object({
    sessionId: z.string(),
    chunkCount: z.number().int().nonnegative(),
    lastTimestamp: z.string(),
    storageKeys: z.array(z.string().regex(REPLAY_CHUNK_KEY, "not a replay chunk key")),
    userId: z.string().nullable(),
    userEmail: z.string().nullable(),
    /** Resolved server-side from ZITADEL; never a client-supplied value. */
    userDisplayName: z.string().nullable(),
    identifiedMidSession: z.boolean(),
    /** `true` when every chunk is past the tenant's replay retention window (purge pending or already run). */
    retentionExpired: z.boolean(),
    /**
     * Whether the first stored chunk still exists in the blob store. `false` means the rows survived a store loss:
     * the console hides these by default instead of offering a recording that cannot play.
     */
    available: z.boolean().default(true),
  })
  .superRefine((session, ctx) => {
    // The server counts a chunk even when its key is null, so a row may report fewer keys than chunks — never more.
    if (session.storageKeys.length > session.chunkCount) {
      ctx.addIssue({
        code: "custom",
        path: ["storageKeys"],
        message: "a session cannot have more chunk keys than chunks",
      });
    }
  });

export type ReplaySessionSummary = z.infer<typeof replaySessionSummarySchema>;

/**
 * One visitor row: a person (identified by `userId`) or one anonymous browser session.
 *
 * The table used to be one row per session, so one person appeared N times and "unique visitors" could not be read off it.
 * Grouping is a server rule because identity resolution and the retention window are server-side facts.
 */
export const replayVisitorSummarySchema = z.object({
  /** `u:<userId>` for an identified visitor, `s:<sessionId>` for an anonymous one — stable across re-lists. */
  visitorKey: z.string(),
  identified: z.boolean(),
  userId: z.string().nullable(),
  userEmail: z.string().nullable(),
  userDisplayName: z.string().nullable(),
  sessionCount: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  lastTimestamp: z.string(),
  /** `true` only when every session in the row is past retention; one live session keeps the row live. */
  retentionExpired: z.boolean(),
  sessions: z.array(replaySessionSummarySchema),
});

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

export const replaySessionsSchema = z.object({
  visitors: z.array(replayVisitorSummarySchema),
  retention: replayRetentionPolicySchema,
  storage: replayStorageStatusSchema,
});

/** The replay surface, as a descriptor. */
export const analyticsReplayRouteTable = {
  /** A stored chunk by storage key. The body is recorder-shaped data, so this descriptor carries no response schema. */
  chunk: {
    method: "GET",
    path: "/api/analytics/replay/chunks/:key",
    response: z.array(z.unknown()),
  },
  sessions: {
    method: "GET",
    path: "/api/analytics/replay/sessions",
    response: replaySessionsSchema,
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
