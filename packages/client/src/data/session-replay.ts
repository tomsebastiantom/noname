import { analyticsReplayRouteTable, type ReplaySessionSummary } from "@noname/contracts";
import { sessionReplayAdminLabels } from "@noname/layout-defaults";
import type { z } from "zod";
import { apiHeaders } from "../auth/session";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

export type { ReplaySessionSummary };

/**
 * The wire shapes derive from the contract's route table, so the console cannot drift from the server: the same zod object
 * parses the response and infers the type.
 */
export type ReplaySessionsPage = z.infer<typeof analyticsReplayRouteTable.sessions.response>;
export type ReplayRetentionPolicy = ReplaySessionsPage["retention"];
export type ReplayStorageStatus = ReplaySessionsPage["storage"];
export type ReplayRetentionUsage = z.infer<typeof analyticsReplayRouteTable.retention.response>;
export type ReplayRetentionApply = z.infer<
  typeof analyticsReplayRouteTable.retentionApply.response
>;

export interface ReplaySessionListFilter {
  userId?: string;
  userEmail?: string;
  q?: string;
  /** ISO instants bounding the chunk timestamps (the table's date filter). */
  from?: string;
  to?: string;
  /** Opaque keyset cursor returned as `nextCursor` by the previous page. */
  cursor?: string | null;
  /** Page size; omitted uses the endpoint default (50, capped at 100). */
  limit?: number;
}

/**
 * A chunk read has four outcomes, and the UI has to tell them apart: a stored-but-empty chunk is not a missing one, and a
 * missing one is not an outage. Collapsing them into `[]` is what made a 404 render as a blank card.
 */
export type ReplayChunkLoad =
  | { state: "loaded"; storageKey: string; events: unknown[] }
  | { state: "missing"; storageKey: string; reason: "not_found" | "forbidden" }
  | { state: "unavailable"; storageKey: string; message: string }
  | { state: "error"; storageKey: string; message: string };

/** The per-row badge's state: `checking` is only ever transient (one request in flight, per row). */
export type ReplayPlayback =
  | { status: "ready"; events: unknown[]; missingChunks: number; totalChunks: number }
  | { status: "empty"; events: []; missingChunks: number; totalChunks: number }
  | { status: "missing"; missingChunks: number; totalChunks: number }
  | { status: "unavailable"; message: string }
  | { status: "error"; message: string };

/** What the console holds while the chunks are being read — the fourth state the UI must render, not an empty list. */
export type ReplayPlaybackState = { status: "loading" } | ReplayPlayback;

/** Standard `limit`/`cursor` request URL with the replay domain filters preserved. */
export function replaySessionsPageUrl(filter: ReplaySessionListFilter = {}): string {
  return buildPageUrl(
    analyticsReplayRouteTable.sessions.path,
    { limit: filter.limit, cursor: filter.cursor },
    {
      userId: filter.userId?.trim() || undefined,
      userEmail: filter.userEmail?.trim() || undefined,
      q: filter.q?.trim() || undefined,
      from: filter.from?.trim() || undefined,
      to: filter.to?.trim() || undefined,
    },
  );
}

export async function fetchReplaySessions(
  filter?: ReplaySessionListFilter,
  options: { signal?: AbortSignal } = {},
): Promise<ReplaySessionsPage> {
  return apiFetchDataParsed(
    replaySessionsPageUrl(filter),
    analyticsReplayRouteTable.sessions.response,
    options.signal ? { signal: options.signal } : {},
  );
}

function chunkUrl(storageKey: string): string {
  const encodedKey = storageKey.split("/").map(encodeURIComponent).join("/");
  return analyticsReplayRouteTable.chunk.path.replace(":key", encodedKey);
}

/** One chunk, with the response classified instead of swallowed. A chunk is storage-shaped data, not an envelope. */
export async function fetchReplayChunk(storageKey: string): Promise<ReplayChunkLoad> {
  let response: Response;
  try {
    response = await fetch(chunkUrl(storageKey), {
      headers: apiHeaders() as Record<string, string>,
    });
  } catch (error) {
    return {
      state: "error",
      storageKey,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  if (response.status === 404) return { state: "missing", storageKey, reason: "not_found" };
  if (response.status === 403) return { state: "missing", storageKey, reason: "forbidden" };
  if (response.status === 503) {
    let message = sessionReplayAdminLabels.playerUnavailableLabel;
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body.error === "string" && body.error) message = body.error;
    } catch {
      // The status says enough.
    }
    return { state: "unavailable", storageKey, message };
  }
  if (!response.ok) {
    return { state: "error", storageKey, message: `HTTP ${response.status}` };
  }

  try {
    const body = (await response.json()) as unknown;
    return { state: "loaded", storageKey, events: Array.isArray(body) ? body : [] };
  } catch (error) {
    return {
      state: "error",
      storageKey,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Merge a session's chunks in the order the server published them (oldest first), and classify the outcome.
 *
 * A partial read is still playable — the chunks that answered are in order and each begins with Meta + FullSnapshot — but the
 * count of missing chunks travels with it so the player can say how much of the session is gone instead of silently showing a
 * shorter recording.
 */
export async function fetchReplaySessionPlayback(storageKeys: string[]): Promise<ReplayPlayback> {
  const totalChunks = storageKeys.length;
  if (totalChunks === 0) {
    return { status: "empty", events: [], missingChunks: 0, totalChunks: 0 };
  }

  const merged: unknown[] = [];
  let missingChunks = 0;
  for (const storageKey of storageKeys) {
    const chunk = await fetchReplayChunk(storageKey);
    if (chunk.state === "unavailable") return { status: "unavailable", message: chunk.message };
    if (chunk.state === "error") return { status: "error", message: chunk.message };
    if (chunk.state === "missing") {
      missingChunks += 1;
      continue;
    }
    merged.push(...chunk.events);
  }

  if (merged.length === 0) {
    return missingChunks === totalChunks
      ? { status: "missing", missingChunks, totalChunks }
      : { status: "empty", events: [], missingChunks, totalChunks };
  }
  return { status: "ready", events: merged, missingChunks, totalChunks };
}

export async function fetchReplayRetention(): Promise<ReplayRetentionUsage> {
  return apiFetchDataParsed(
    analyticsReplayRouteTable.retention.path,
    analyticsReplayRouteTable.retention.response,
  );
}

export async function saveReplayRetention(update: {
  retentionDays?: number;
  maxBytes?: number;
}): Promise<ReplayRetentionUsage> {
  return apiFetchDataParsed(
    analyticsReplayRouteTable.retentionUpdate.path,
    analyticsReplayRouteTable.retentionUpdate.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    },
  );
}

export async function applyReplayRetention(): Promise<ReplayRetentionApply> {
  return apiFetchDataParsed(
    analyticsReplayRouteTable.retentionApply.path,
    analyticsReplayRouteTable.retentionApply.response,
    { method: "POST" },
  );
}
