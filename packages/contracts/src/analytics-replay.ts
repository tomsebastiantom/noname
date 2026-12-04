import { z } from "zod";
import type { RouteDescriptor } from "./flags";

/**
 * Replay session summaries, as the console lists them.
 *
 * `storageKeys` is deliberately published: the console fetches chunks by key, and the chunk route re-validates the key against the
 * reader's org (`assertReplayStorageKey`), so a key is an address, not a credential.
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
    identifiedMidSession: z.boolean(),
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

export const replaySessionsSchema = z.object({ sessions: z.array(replaySessionSummarySchema) });

export type ReplaySessionSummary = z.infer<typeof replaySessionSummarySchema>;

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
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;
