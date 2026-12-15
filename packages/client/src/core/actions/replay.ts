import {
  applyReplayRetention,
  fetchReplayRetention,
  fetchReplaySessionPlayback,
  fetchReplaySessions,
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Handler state is the nested renderer snapshot; read a slash-path without assuming the top-level key shape. */
function stateAt<T>(state: Record<string, unknown> | undefined, path: string): T | undefined {
  let value: unknown = state;
  for (const segment of path.split("/").filter(Boolean)) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value as T | undefined;
}

async function loadSessions(
  filter: ReplaySessionListFilter | undefined,
  setState: (path: string, value: unknown) => void,
  options: {
    pageCursors?: Array<string | null>;
  } = {},
): Promise<void> {
  setState(ADMIN_STATE.replay.loading, true);
  setState(ADMIN_STATE.replay.error, null);
  const storedFilter = { ...(filter ?? {}) };
  delete storedFilter.cursor;
  setState(ADMIN_STATE.replay.filters, storedFilter);
  try {
    const page = await fetchReplaySessions(filter);
    setState(ADMIN_STATE.replay.sessions, page.sessions);
    setState(ADMIN_STATE.replay.nextCursor, page.nextCursor ?? null);
    setState(ADMIN_STATE.replay.storage, page.storage);
    setState(ADMIN_STATE.replay.pageCursors, options.pageCursors ?? [null]);
  } catch (error) {
    setState(ADMIN_STATE.replay.error, messageOf(error));
    // A failed reset clears the list; a failed Next/Previous keeps the page the operator was already looking at.
    if (!options.pageCursors) {
      setState(ADMIN_STATE.replay.sessions, []);
      setState(ADMIN_STATE.replay.nextCursor, null);
      setState(ADMIN_STATE.replay.pageCursors, [null]);
    }
  } finally {
    setState(ADMIN_STATE.replay.loading, false);
  }
}

export const replayActions = {
  listReplaySessions: (async (params, setState) => {
    await loadSessions((params ?? {}) as ReplaySessionListFilter, setState);
  }) satisfies CatalogActionHandler,

  nextReplayPage: (async (_params, setState, state) => {
    const nextCursor = stateAt<string>(state, ADMIN_STATE.replay.nextCursor);
    if (!nextCursor) return;
    const history = stateAt<Array<string | null>>(state, ADMIN_STATE.replay.pageCursors) ?? [null];
    const filters = stateAt<ReplaySessionListFilter>(state, ADMIN_STATE.replay.filters) ?? {};
    await loadSessions({ ...filters, cursor: nextCursor }, setState, {
      pageCursors: [...history, nextCursor],
    });
  }) satisfies CatalogActionHandler,

  previousReplayPage: (async (_params, setState, state) => {
    const history = stateAt<Array<string | null>>(state, ADMIN_STATE.replay.pageCursors) ?? [null];
    if (history.length <= 1) return;
    const previousHistory = history.slice(0, -1);
    const previousCursor = previousHistory[previousHistory.length - 1] ?? null;
    const filters = stateAt<ReplaySessionListFilter>(state, ADMIN_STATE.replay.filters) ?? {};
    await loadSessions(
      previousCursor ? { ...filters, cursor: previousCursor } : filters,
      setState,
      { pageCursors: previousHistory },
    );
  }) satisfies CatalogActionHandler,

  playReplaySession: (async (params, setState) => {
    const { sessionId, storageKeys } = params as { sessionId: string; storageKeys: string[] };
    setState(ADMIN_STATE.replay.error, null);
    setState(ADMIN_STATE.replay.selectedSessionId, sessionId);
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

  clearReplayPlayback: (async (_params, setState) => {
    setState(ADMIN_STATE.replay.selectedSessionId, null);
    setState(ADMIN_STATE.replay.playback, null);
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
      const filters = stateAt<ReplaySessionListFilter>(state, ADMIN_STATE.replay.filters);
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
      const filters = stateAt<ReplaySessionListFilter>(state, ADMIN_STATE.replay.filters);
      await loadSessions(filters, setState);
    } catch (error) {
      setState(ADMIN_STATE.replay.retentionError, messageOf(error));
    } finally {
      setState(ADMIN_STATE.replay.retentionSaving, false);
    }
  }) satisfies CatalogActionHandler,
};
