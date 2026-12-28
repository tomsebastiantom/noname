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
  type ReplayStorageStatus,
  saveReplayRetention,
} from "../../data/session-replay";
import { getDeploymentReplayPolicy } from "../../platform/browser-replay-policy";
import { CursorPager } from "../../lib/pagination";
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

/**
 * Shared CursorPager (RFC-API-PAGINATION §5.1) for the replay table.
 *
 * The pager owns first-page omission, Next-from-`nextCursor`, Previous-from-saved-cursor-history,
 * filter resets and stale-response discard. Domain extras (storage) stay outside the page fields.
 */
type ReplayFilters = Omit<ReplaySessionListFilter, "cursor" | "limit">;

let replayPager: CursorPager<ReplaySessionSummary, ReplayFilters> | null = null;
let replaySink: ((path: string, value: unknown) => void) | null = null;
let replayUnsubscribe: (() => void) | null = null;
let replayExtras: { storage: ReplayStorageStatus } | null = null;
let replayQueryKey: string | null = null;

function filtersOf(filter: ReplaySessionListFilter | undefined): ReplayFilters {
  const { cursor: _cursor, limit: _limit, ...rest } = filter ?? {};
  const out: ReplayFilters = {};
  if (rest.userId?.trim()) out.userId = rest.userId.trim();
  if (rest.userEmail?.trim()) out.userEmail = rest.userEmail.trim();
  if (rest.q?.trim()) out.q = rest.q.trim();
  if (rest.from?.trim()) out.from = rest.from.trim();
  if (rest.to?.trim()) out.to = rest.to.trim();
  return out;
}

function mirrorReplayState(): void {
  if (!replayPager || !replaySink) return;
  const state = replayPager.getState();
  replaySink(ADMIN_STATE.replay.sessions, [...state.items]);
  replaySink(ADMIN_STATE.replay.nextCursor, state.nextCursor);
  replaySink(
    ADMIN_STATE.replay.pageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])],
  );
  replaySink(ADMIN_STATE.replay.loading, state.loading);
  replaySink(ADMIN_STATE.replay.error, state.error ? messageOf(state.error) : null);
  replaySink(ADMIN_STATE.replay.filters, state.query);
  if (replayExtras) replaySink(ADMIN_STATE.replay.storage, replayExtras.storage);
}

function attachReplayPager(setState: (path: string, value: unknown) => void) {
  replaySink = setState;
  if (!replayPager) {
    replayPager = new CursorPager<ReplaySessionSummary, ReplayFilters>({
      query: {},
      fetchPage: async ({ query, cursor, limit, signal }) => {
        const page = await fetchReplaySessions(
          {
            ...query,
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        );
        replayExtras = { storage: page.storage };
        return { items: page.items, nextCursor: page.nextCursor };
      },
    });
  }
  if (!replayUnsubscribe) {
    const pager = replayPager;
    replayUnsubscribe = pager.subscribe(() => mirrorReplayState());
  }
  return replayPager;
}

async function loadSessions(
  filter: ReplaySessionListFilter | undefined,
  setState: (path: string, value: unknown) => void,
  reset = true,
): Promise<void> {
  const pager = attachReplayPager(setState);
  const query = filtersOf(filter);
  if (!reset) {
    await pager.reload();
    return;
  }
  const key = JSON.stringify(query);
  if (key !== replayQueryKey) {
    replayQueryKey = key;
    await pager.setQuery(query);
  } else {
    // The same filter submitted again is a refresh: reload the current page and keep its history.
    // A failed reload leaves the rows the operator was looking at in place with the error.
    replayQueryKey = key;
    await pager.reload();
  }
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetReplayPagerForTests(): void {
  replayPager?.dispose();
  replayPager = null;
  replaySink = null;
  replayUnsubscribe = null;
  replayExtras = null;
  replayQueryKey = null;
}

export const replayActions = {
  loadReplayPrivacy: (async (_params, setState) => {
    // A host read: the same sample predicate and SDK defaults the browser observability init uses.
    setState(ADMIN_STATE.replay.privacy, getDeploymentReplayPolicy());
  }) satisfies CatalogActionHandler,

  listReplaySessions: (async (params, setState) => {
    await loadSessions((params ?? {}) as ReplaySessionListFilter, setState);
  }) satisfies CatalogActionHandler,

  nextReplayPage: (async (_params, setState, state) => {
    void state;
    const pager = attachReplayPager(setState);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousReplayPage: (async (_params, setState, state) => {
    void state;
    const pager = attachReplayPager(setState);
    await pager.previous();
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
      void state;
      await loadSessions(replayPager?.getState().query, setState);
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
      void state;
      await loadSessions(replayPager?.getState().query, setState);
    } catch (error) {
      setState(ADMIN_STATE.replay.retentionError, messageOf(error));
    } finally {
      setState(ADMIN_STATE.replay.retentionSaving, false);
    }
  }) satisfies CatalogActionHandler,
};
