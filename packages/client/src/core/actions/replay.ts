import {
  applyReplayRetention,
  fetchReplayRetention,
  fetchReplaySessionPlayback,
  fetchReplaySessions,
  type ReplayPlaybackState,
  type ReplayRetentionApply,
  type ReplayRetentionUsage,
  type ReplaySessionListFilter,
  type ReplaySessionSummary,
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
  options: { append?: boolean; state?: Record<string, unknown> } = {},
): Promise<void> {
  const append = options.append === true;
  setState(ADMIN_STATE.replay.loading, true);
  setState(ADMIN_STATE.replay.error, null);
  if (!append) setState(ADMIN_STATE.replay.filters, filter ?? {});
  try {
    const page = await fetchReplaySessions(filter);
    if (append) {
      const previous =
        stateAt<ReplaySessionSummary[]>(options.state, ADMIN_STATE.replay.sessions) ?? [];
      const seen = new Set(previous.map((session) => session.sessionId));
      setState(ADMIN_STATE.replay.sessions, [
        ...previous,
        ...page.sessions.filter((session) => !seen.has(session.sessionId)),
      ]);
    } else {
      setState(ADMIN_STATE.replay.sessions, page.sessions);
    }
    setState(ADMIN_STATE.replay.nextCursor, page.nextCursor ?? null);
    setState(ADMIN_STATE.replay.storage, page.storage);
  } catch (error) {
    setState(ADMIN_STATE.replay.error, messageOf(error));
    if (!append) {
      setState(ADMIN_STATE.replay.sessions, []);
      setState(ADMIN_STATE.replay.nextCursor, null);
    }
  } finally {
    setState(ADMIN_STATE.replay.loading, false);
  }
}

export const replayActions = {
  listReplaySessions: (async (params, setState, state) => {
    const { append, ...filter } = (params ?? {}) as ReplaySessionListFilter & {
      append?: boolean;
    };
    await loadSessions(filter, setState, { append: append === true, state });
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
