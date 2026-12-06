import {
  applyReplayRetention,
  fetchReplayChunk,
  fetchReplayRetention,
  fetchReplaySessionPlayback,
  fetchReplaySessions,
  probeReplayChunk,
  type ReplayBlobProbe,
  type ReplayChunkLoad,
  type ReplayPlaybackState,
  type ReplayRetentionApply,
  type ReplayRetentionUsage,
  type ReplaySessionListFilter,
  saveReplayRetention,
} from "../../data/session-replay";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * The replay actions.
 *
 * Every action writes an explicit outcome to state (`loading`, `missing`, `unavailable`, `empty`, `ready`) instead of "an empty
 * array means nothing happened": the parent rendered a blank card for a 404, a 403 and an empty recording alike.
 */

/**
 * The probe results, owned here rather than re-read from the state snapshot.
 *
 * Two probes started from the same render receive the same snapshot, so a read-modify-write in the handler dropped whichever
 * finished first. The action is the only writer, so it keeps the map and publishes a copy.
 */
const blobProbes = new Map<string, ReplayBlobProbe>();

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function loadSessions(
  filter: ReplaySessionListFilter | undefined,
  setState: (path: string, value: unknown) => void,
): Promise<void> {
  setState(ADMIN_STATE.replay.loading, true);
  setState(ADMIN_STATE.replay.error, null);
  setState(ADMIN_STATE.replay.filters, filter ?? {});
  try {
    const page = await fetchReplaySessions(filter);
    setState(ADMIN_STATE.replay.sessions, page.visitors);
    setState(ADMIN_STATE.replay.storage, page.storage);
    // A reload invalidates every on-demand probe: a blob that was present a moment ago may have been purged since.
    blobProbes.clear();
    setState(ADMIN_STATE.replay.blobProbes, {});
  } catch (error) {
    setState(ADMIN_STATE.replay.error, messageOf(error));
    setState(ADMIN_STATE.replay.sessions, []);
  } finally {
    setState(ADMIN_STATE.replay.loading, false);
  }
}

export const replayActions = {
  listReplaySessions: (async (params, setState) => {
    await loadSessions((params ?? {}) as ReplaySessionListFilter, setState);
  }) satisfies CatalogActionHandler,

  loadReplayChunk: (async (params, setState) => {
    const { storageKey, sessionId } = params as { storageKey: string; sessionId?: string };
    setState(ADMIN_STATE.replay.chunkLoading, true);
    setState(ADMIN_STATE.replay.error, null);
    if (sessionId) setState(ADMIN_STATE.replay.selectedSessionId, sessionId);
    try {
      const chunk: ReplayChunkLoad = await fetchReplayChunk(storageKey);
      setState(ADMIN_STATE.replay.chunkPreview, chunk);
      if (chunk.state === "missing" || chunk.state === "error" || chunk.state === "unavailable") {
        const explanation =
          chunk.state === "missing"
            ? `Chunk ${storageKey} is not stored (${chunk.reason === "forbidden" ? "access denied" : "404"}).`
            : chunk.message;
        setState(ADMIN_STATE.replay.error, explanation);
      }
    } catch (error) {
      setState(ADMIN_STATE.replay.error, messageOf(error));
      setState(ADMIN_STATE.replay.chunkPreview, null);
    } finally {
      setState(ADMIN_STATE.replay.chunkLoading, false);
    }
  }) satisfies CatalogActionHandler,

  playReplaySession: (async (params, setState) => {
    const { sessionId, storageKeys } = params as { sessionId: string; storageKeys: string[] };
    setState(ADMIN_STATE.replay.error, null);
    setState(ADMIN_STATE.replay.selectedSessionId, sessionId);
    // A chunk preview from another session would sit under the player and read as this session's: clear it.
    setState(ADMIN_STATE.replay.chunkPreview, null);
    setState(ADMIN_STATE.replay.playback, { status: "loading" } satisfies ReplayPlaybackState);
    try {
      const playback = await fetchReplaySessionPlayback(storageKeys ?? []);
      setState(ADMIN_STATE.replay.playback, playback);
    } catch (error) {
      setState(ADMIN_STATE.replay.playback, {
        status: "error",
        message: messageOf(error),
      } satisfies ReplayPlaybackState);
    }
  }) satisfies CatalogActionHandler,

  /** Check one row's first chunk on demand — never a HEAD per row on load. */
  probeReplayBlob: (async (params, setState) => {
    const { storageKey } = params as { storageKey: string };
    blobProbes.set(storageKey, "checking");
    setState(ADMIN_STATE.replay.blobProbes, Object.fromEntries(blobProbes));
    const result = await probeReplayChunk(storageKey);
    blobProbes.set(storageKey, result);
    setState(ADMIN_STATE.replay.blobProbes, Object.fromEntries(blobProbes));
  }) satisfies CatalogActionHandler,

  loadReplayRetention: (async (_params, setState) => {
    setState(ADMIN_STATE.replay.retentionLoading, true);
    setState(ADMIN_STATE.replay.retentionError, null);
    try {
      const view = await fetchReplayRetention();
      setState(ADMIN_STATE.replay.retention, view);
      setState(ADMIN_STATE.replay.storage, view.storage);
    } catch (error) {
      setState(ADMIN_STATE.replay.retentionError, messageOf(error));
    } finally {
      setState(ADMIN_STATE.replay.retentionLoading, false);
    }
  }) satisfies CatalogActionHandler,

  saveReplayRetention: (async (params, setState, state) => {
    const update = (params ?? {}) as { retentionDays?: number; maxBytes?: number };
    setState(ADMIN_STATE.replay.retentionSaving, true);
    setState(ADMIN_STATE.replay.retentionSaved, false);
    setState(ADMIN_STATE.replay.retentionError, null);
    try {
      const view: ReplayRetentionUsage = await saveReplayRetention(update);
      setState(ADMIN_STATE.replay.retention, view);
      setState(ADMIN_STATE.replay.storage, view.storage);
      setState(ADMIN_STATE.replay.retentionSaved, true);
      // The window changed, so the rows' expired badges did too: reload the table with the filters it was shown with.
      const filters = state[ADMIN_STATE.replay.filters] as ReplaySessionListFilter | undefined;
      await loadSessions(filters, setState);
    } catch (error) {
      setState(ADMIN_STATE.replay.retentionError, messageOf(error));
    } finally {
      setState(ADMIN_STATE.replay.retentionSaving, false);
    }
  }) satisfies CatalogActionHandler,

  applyReplayRetention: (async (_params, setState, state) => {
    setState(ADMIN_STATE.replay.retentionSaving, true);
    setState(ADMIN_STATE.replay.retentionError, null);
    try {
      const applied: ReplayRetentionApply = await applyReplayRetention();
      setState(ADMIN_STATE.replay.retentionApplied, applied);
      const view = await fetchReplayRetention();
      setState(ADMIN_STATE.replay.retention, view);
      const filters = state[ADMIN_STATE.replay.filters] as ReplaySessionListFilter | undefined;
      await loadSessions(filters, setState);
    } catch (error) {
      setState(ADMIN_STATE.replay.retentionError, messageOf(error));
    } finally {
      setState(ADMIN_STATE.replay.retentionSaving, false);
    }
  }) satisfies CatalogActionHandler,
};
