import { type ReplaySessionSummary, replaySessionsSchema } from "@noname/contracts";
import { analyticsReplayRouteTable } from "@noname/contracts";
import { apiFetchDataParsed, apiFetchOptional } from "../lib/api";

export type { ReplaySessionSummary };

export interface ReplayChunkPreview {
  storageKey: string;
  eventCount: number;
}

export interface ReplaySessionListFilter {
  userId?: string;
  userEmail?: string;
  q?: string;
}

function replaySessionsQuery(filter?: ReplaySessionListFilter): string {
  if (!filter) return "";
  const params = new URLSearchParams();
  if (filter.userId?.trim()) params.set("userId", filter.userId.trim());
  if (filter.userEmail?.trim()) params.set("userEmail", filter.userEmail.trim());
  if (filter.q?.trim()) params.set("q", filter.q.trim());
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export async function fetchReplaySessions(
  filter?: ReplaySessionListFilter,
): Promise<ReplaySessionSummary[]> {
  const parsed = await apiFetchDataParsed(
    `${analyticsReplayRouteTable.sessions.path}${replaySessionsQuery(filter)}`,
    replaySessionsSchema,
  );
  return parsed.sessions;
}

export async function fetchReplayChunk(storageKey: string): Promise<unknown[]> {
  const encodedKey = storageKey.split("/").map(encodeURIComponent).join("/");
  // A chunk is storage-shaped data, not a contract: the server publishes the key and the console forwards whatever it finds.
  const events = await apiFetchOptional<unknown>(
    analyticsReplayRouteTable.chunk.path.replace(":key", encodedKey),
  );
  return Array.isArray(events) ? events : [];
}

/** Load and merge all chunks for a session (in storage key order). */
export async function fetchReplaySessionEvents(storageKeys: string[]): Promise<unknown[]> {
  const merged: unknown[] = [];
  for (const key of storageKeys) {
    const chunk = await fetchReplayChunk(key);
    merged.push(...chunk);
  }
  return merged;
}
