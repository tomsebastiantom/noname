import type {
  EvaluationRecord,
  FlagPreviewDto,
  FlagRevision,
  ResourceLifecycle,
} from "@noname/contracts";
import { getByPath } from "@json-render/core";
import {
  archiveFlag as archiveFlagApi,
  countFlags,
  getFlagLifecycle,
  getFlag,
  listFlagEvaluations,
  listFlagRevisions,
  listFlags,
  previewFlag as previewFlagApi,
  setFlagOwner,
  unarchiveFlag as unarchiveFlagApi,
  type FlagListFilters,
  type FlagRevisionFilters,
  normalizeFlagListFilters,
  updateFlag as updateFlagApi,
  type FlagRow,
  type FlagUpdateInput,
} from "../../data/flags";
import { CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler, CatalogSetState } from "./types";

let flagsPager: CursorPager<FlagRow, FlagListFilters> | null = null;
let flagsSink: ((path: string, value: unknown) => void) | null = null;
let flagsUnsubscribe: (() => void) | null = null;
let detailRequestToken = 0;
let evaluationRequestToken = 0;
let historyPager: CursorPager<EvaluationRecord, Record<string, never>> | null = null;
let historyFlagId: string | null = null;
let historySink: ((path: string, value: unknown) => void) | null = null;
let historyUnsubscribe: (() => void) | null = null;
let lifecycleRequestToken = 0;
let revisionPager: CursorPager<FlagRevision, FlagRevisionFilters> | null = null;
let revisionFlagId: string | null = null;
let revisionSink: ((path: string, value: unknown) => void) | null = null;
let revisionUnsubscribe: (() => void) | null = null;

function mirrorFlagsState(): void {
  if (!flagsPager || !flagsSink) return;
  const state = flagsPager.getState();
  flagsSink(ADMIN_STATE.flags.flags, [...state.items]);
  flagsSink(ADMIN_STATE.flags.nextCursor, state.nextCursor);
  flagsSink(ADMIN_STATE.flags.total, state.total);
  flagsSink(
    ADMIN_STATE.flags.pageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])],
  );
  flagsSink(ADMIN_STATE.flags.loading, state.loading);
  flagsSink(
    ADMIN_STATE.flags.error,
    state.error ? (state.error instanceof Error ? state.error.message : String(state.error)) : null,
  );
}

function attachFlagsPager(setState: (path: string, value: unknown) => void) {
  flagsSink = setState;
  if (!flagsPager) {
    flagsPager = new CursorPager<FlagRow, FlagListFilters>({
      query: {},
      fetchPage: async ({ query, cursor, limit, signal }) =>
        listFlags(
          {
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
            signal,
          },
          query,
        ),
      fetchTotal: async ({ query, signal }) => countFlags(query, signal),
    });
  }
  if (!flagsUnsubscribe) {
    const pager = flagsPager;
    flagsUnsubscribe = pager.subscribe(() => mirrorFlagsState());
  }
  return flagsPager;
}

function mirrorHistoryState(): void {
  if (!historyPager || !historySink) return;
  const state = historyPager.getState();
  historySink(ADMIN_STATE.flags.history, [...state.items]);
  historySink(ADMIN_STATE.flags.historyNextCursor, state.nextCursor);
  historySink(
    ADMIN_STATE.flags.historyPageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])],
  );
  historySink(ADMIN_STATE.flags.historyLoading, state.loading);
  historySink(
    ADMIN_STATE.flags.historyError,
    state.error ? (state.error instanceof Error ? state.error.message : String(state.error)) : null,
  );
}

function attachHistoryPager(
  setState: (path: string, value: unknown) => void,
  flagId: string,
): CursorPager<EvaluationRecord, Record<string, never>> {
  historySink = setState;
  if (historyPager && historyFlagId !== flagId) {
    historyPager.dispose();
    historyPager = null;
    historyUnsubscribe = null;
  }
  if (!historyPager) {
    historyPager = new CursorPager<EvaluationRecord, Record<string, never>>({
      query: {},
      fetchPage: async ({ cursor, limit }) =>
        listFlagEvaluations(flagId, {
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== null ? { cursor } : {}),
        }),
    });
    historyFlagId = flagId;
  }
  if (!historyUnsubscribe) {
    const pager = historyPager;
    historyUnsubscribe = pager.subscribe(() => mirrorHistoryState());
  }
  return historyPager;
}

function clearHistoryPager(): void {
  historyPager?.dispose();
  historyPager = null;
  historyFlagId = null;
  historySink = null;
  historyUnsubscribe = null;
}

function mirrorRevisionState(): void {
  if (!revisionPager || !revisionSink) return;
  const state = revisionPager.getState();
  revisionSink(ADMIN_STATE.flags.revisions, [...state.items]);
  revisionSink(ADMIN_STATE.flags.revisionsNextCursor, state.nextCursor);
  revisionSink(
    ADMIN_STATE.flags.revisionsPageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])],
  );
  revisionSink(ADMIN_STATE.flags.revisionsLoading, state.loading);
  revisionSink(
    ADMIN_STATE.flags.revisionsError,
    state.error ? (state.error instanceof Error ? state.error.message : String(state.error)) : null,
  );
  revisionSink(ADMIN_STATE.flags.revisionFilters, state.query);
}

function attachRevisionPager(
  setState: (path: string, value: unknown) => void,
  flagId: string,
): CursorPager<FlagRevision, FlagRevisionFilters> {
  revisionSink = setState;
  if (revisionPager && revisionFlagId !== flagId) {
    revisionPager.dispose();
    revisionPager = null;
    revisionUnsubscribe = null;
  }
  if (!revisionPager) {
    revisionPager = new CursorPager<FlagRevision, FlagRevisionFilters>({
      query: {},
      fetchPage: async ({ query, cursor, limit }) =>
        listFlagRevisions(
          flagId,
          {
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          query,
        ),
    });
    revisionFlagId = flagId;
  }
  if (!revisionUnsubscribe) {
    const pager = revisionPager;
    revisionUnsubscribe = pager.subscribe(() => mirrorRevisionState());
  }
  return revisionPager;
}

function clearRevisionPager(): void {
  revisionPager?.dispose();
  revisionPager = null;
  revisionFlagId = null;
  revisionSink = null;
  revisionUnsubscribe = null;
}

function revisionFiltersFrom(params: Record<string, unknown> | undefined): FlagRevisionFilters {
  const pick = (key: keyof FlagRevisionFilters): string | undefined => {
    const value = params?.[key];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  return {
    ...(pick("from") ? { from: pick("from") } : {}),
    ...(pick("to") ? { to: pick("to") } : {}),
    ...(pick("actor") ? { actor: pick("actor") } : {}),
    ...(pick("action") ? { action: pick("action") } : {}),
    ...(pick("changedField") ? { changedField: pick("changedField") } : {}),
  };
}

/** Apply a successful write to the open detail only when it is the flag that was selected. */
function applySelectedFlagUpdate(
  setState: CatalogSetState,
  state: Record<string, unknown>,
  updated: FlagRow,
  expectedDetailToken: number,
): void {
  // The handler snapshot is nested (`{ admin: { flags: { selectedId } } }`), so read the same
  // JSON-pointer path the renderer uses. A detail load/close started during the write also wins.
  if (detailRequestToken !== expectedDetailToken) return;
  if (getByPath(state, ADMIN_STATE.flags.selectedId) !== updated.id) return;
  detailRequestToken += 1;
  evaluationRequestToken += 1;
  setState(ADMIN_STATE.flags.selectedId, updated.id);
  setState(ADMIN_STATE.flags.selected, updated);
  setState(ADMIN_STATE.flags.selectedError, null);
  setState(ADMIN_STATE.flags.selectedLoading, false);
  setState(ADMIN_STATE.flags.evaluation, null);
  setState(ADMIN_STATE.flags.evaluationLoading, false);
  setState(ADMIN_STATE.flags.evaluationError, null);
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetFlagsPagerForTests(): void {
  flagsPager?.dispose();
  flagsPager = null;
  flagsSink = null;
  flagsUnsubscribe = null;
}

/** Test-only reset of the detail request guard and the history pager between action tests. */
export function resetFlagDetailForTests(): void {
  detailRequestToken += 1;
  evaluationRequestToken += 1;
  lifecycleRequestToken += 1;
  clearHistoryPager();
  clearRevisionPager();
}

export const flagActions = {
  listFlags: (async (params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.setQuery(normalizeFlagListFilters((params ?? {}) as FlagListFilters));
  }) satisfies CatalogActionHandler,

  firstFlagsPage: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.loadFirst();
  }) satisfies CatalogActionHandler,

  retryFlags: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.reload();
  }) satisfies CatalogActionHandler,

  nextFlagsPage: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousFlagsPage: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  loadFlagDetail: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    detailRequestToken += 1;
    evaluationRequestToken += 1;
    lifecycleRequestToken += 1;
    const token = detailRequestToken;
    setState(ADMIN_STATE.flags.selectedId, flagId);
    setState(ADMIN_STATE.flags.selected, null);
    setState(ADMIN_STATE.flags.selectedLoading, true);
    setState(ADMIN_STATE.flags.selectedError, null);
    setState(ADMIN_STATE.flags.evaluation, null);
    setState(ADMIN_STATE.flags.evaluationLoading, false);
    setState(ADMIN_STATE.flags.evaluationError, null);
    setState(ADMIN_STATE.flags.revisions, []);
    setState(ADMIN_STATE.flags.revisionsNextCursor, null);
    setState(ADMIN_STATE.flags.revisionsPageCursors, [null]);
    setState(ADMIN_STATE.flags.revisionsLoading, false);
    setState(ADMIN_STATE.flags.revisionsError, null);
    setState(ADMIN_STATE.flags.revisionFilters, {});
    setState(ADMIN_STATE.flags.lifecycle, null);
    setState(ADMIN_STATE.flags.lifecycleLoading, false);
    setState(ADMIN_STATE.flags.lifecycleError, null);
    setState(ADMIN_STATE.flags.lifecycleSaving, false);
    try {
      const flag = await getFlag(flagId);
      if (token !== detailRequestToken) return;
      setState(ADMIN_STATE.flags.selected, flag);
    } catch (err) {
      if (token !== detailRequestToken) return;
      setState(ADMIN_STATE.flags.selectedError, err instanceof Error ? err.message : String(err));
    } finally {
      if (token === detailRequestToken) {
        setState(ADMIN_STATE.flags.selectedLoading, false);
      }
    }
  }) satisfies CatalogActionHandler,

  clearFlagDetail: (async (_params, setState) => {
    detailRequestToken += 1;
    evaluationRequestToken += 1;
    lifecycleRequestToken += 1;
    clearHistoryPager();
    clearRevisionPager();
    setState(ADMIN_STATE.flags.selectedId, null);
    setState(ADMIN_STATE.flags.selected, null);
    setState(ADMIN_STATE.flags.selectedLoading, false);
    setState(ADMIN_STATE.flags.selectedError, null);
    setState(ADMIN_STATE.flags.history, []);
    setState(ADMIN_STATE.flags.historyNextCursor, null);
    setState(ADMIN_STATE.flags.historyPageCursors, [null]);
    setState(ADMIN_STATE.flags.historyLoading, false);
    setState(ADMIN_STATE.flags.historyError, null);
    setState(ADMIN_STATE.flags.evaluation, null);
    setState(ADMIN_STATE.flags.evaluationLoading, false);
    setState(ADMIN_STATE.flags.evaluationError, null);
    setState(ADMIN_STATE.flags.revisions, []);
    setState(ADMIN_STATE.flags.revisionsNextCursor, null);
    setState(ADMIN_STATE.flags.revisionsPageCursors, [null]);
    setState(ADMIN_STATE.flags.revisionsLoading, false);
    setState(ADMIN_STATE.flags.revisionsError, null);
    setState(ADMIN_STATE.flags.revisionFilters, {});
    setState(ADMIN_STATE.flags.lifecycle, null);
    setState(ADMIN_STATE.flags.lifecycleLoading, false);
    setState(ADMIN_STATE.flags.lifecycleError, null);
    setState(ADMIN_STATE.flags.lifecycleSaving, false);
  }) satisfies CatalogActionHandler,

  loadFlagHistory: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    const pager = attachHistoryPager(setState, flagId);
    await pager.loadFirst();
  }) satisfies CatalogActionHandler,

  nextFlagHistoryPage: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    const pager = attachHistoryPager(setState, flagId);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousFlagHistoryPage: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    const pager = attachHistoryPager(setState, flagId);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  loadFlagRevisions: (async (params, setState) => {
    const { flagId, ...raw } = params as { flagId: string } & Record<string, unknown>;
    const pager = attachRevisionPager(setState, flagId);
    await pager.setQuery(revisionFiltersFrom(raw));
  }) satisfies CatalogActionHandler,

  /**
   * Refresh the current edit-history view after a mutation. `loadFlagRevisions` is a filter
   * setter, so re-invoking it with the same query is correctly a no-op; a save must reload the
   * first page while keeping the active filters.
   */
  refreshFlagRevisions: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    const pager = attachRevisionPager(setState, flagId);
    await pager.loadFirst();
  }) satisfies CatalogActionHandler,

  nextFlagRevisionsPage: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    const pager = attachRevisionPager(setState, flagId);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousFlagRevisionsPage: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    const pager = attachRevisionPager(setState, flagId);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  loadFlagLifecycle: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    lifecycleRequestToken += 1;
    const token = lifecycleRequestToken;
    setState(ADMIN_STATE.flags.lifecycleLoading, true);
    setState(ADMIN_STATE.flags.lifecycleError, null);
    try {
      const lifecycle = await getFlagLifecycle(flagId);
      if (token !== lifecycleRequestToken) return;
      setState(ADMIN_STATE.flags.lifecycle, lifecycle);
    } catch (err) {
      if (token !== lifecycleRequestToken) return;
      setState(ADMIN_STATE.flags.lifecycleError, err instanceof Error ? err.message : String(err));
    } finally {
      if (token === lifecycleRequestToken) setState(ADMIN_STATE.flags.lifecycleLoading, false);
    }
  }) satisfies CatalogActionHandler,

  previewFlag: (async (params, setState) => {
    const { flagId, subjectKind, subjectKey } = params as {
      flagId: string;
      subjectKind: "account" | "session" | "global";
      subjectKey: string;
    };
    evaluationRequestToken += 1;
    const token = evaluationRequestToken;
    setState(ADMIN_STATE.flags.evaluation, null);
    setState(ADMIN_STATE.flags.evaluationLoading, true);
    setState(ADMIN_STATE.flags.evaluationError, null);
    try {
      const preview = await previewFlagApi(flagId, {
        subject: { kind: subjectKind, key: subjectKey },
      });
      if (token !== evaluationRequestToken) return;
      setState(ADMIN_STATE.flags.evaluation, preview satisfies FlagPreviewDto);
    } catch (err) {
      if (token !== evaluationRequestToken) return;
      setState(ADMIN_STATE.flags.evaluationError, err instanceof Error ? err.message : String(err));
    } finally {
      if (token === evaluationRequestToken) {
        setState(ADMIN_STATE.flags.evaluationLoading, false);
      }
    }
  }) satisfies CatalogActionHandler,

  claimFlagOwner: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    setState(ADMIN_STATE.flags.lifecycleSaving, true);
    setState(ADMIN_STATE.flags.lifecycleError, null);
    try {
      const lifecycle: ResourceLifecycle = await setFlagOwner(flagId);
      setState(ADMIN_STATE.flags.lifecycle, lifecycle);
      await attachRevisionPager(setState, flagId).loadFirst();
    } catch (err) {
      setState(ADMIN_STATE.flags.lifecycleError, err instanceof Error ? err.message : String(err));
    } finally {
      setState(ADMIN_STATE.flags.lifecycleSaving, false);
    }
  }) satisfies CatalogActionHandler,

  clearFlagOwner: (async (params, setState) => {
    const { flagId } = params as { flagId: string };
    setState(ADMIN_STATE.flags.lifecycleSaving, true);
    setState(ADMIN_STATE.flags.lifecycleError, null);
    try {
      const lifecycle: ResourceLifecycle = await setFlagOwner(flagId, null);
      setState(ADMIN_STATE.flags.lifecycle, lifecycle);
      await attachRevisionPager(setState, flagId).loadFirst();
    } catch (err) {
      setState(ADMIN_STATE.flags.lifecycleError, err instanceof Error ? err.message : String(err));
    } finally {
      setState(ADMIN_STATE.flags.lifecycleSaving, false);
    }
  }) satisfies CatalogActionHandler,

  unarchiveFlag: (async (params, setState, state) => {
    const { flagId } = params as { flagId: string };
    setState(ADMIN_STATE.flags.error, null);
    const detailToken = detailRequestToken;
    try {
      const unarchived = await unarchiveFlagApi(flagId);
      applySelectedFlagUpdate(setState, state, unarchived, detailToken);
      const pager = attachFlagsPager(setState);
      await pager.reload();
    } catch (err) {
      setState(ADMIN_STATE.flags.error, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }) satisfies CatalogActionHandler,

  updateFlag: (async (params, setState, state) => {
    const { flagId, ...input } = params as { flagId: string } & FlagUpdateInput;
    setState(ADMIN_STATE.flags.error, null);
    const detailToken = detailRequestToken;
    try {
      const updated = await updateFlagApi(flagId, input);
      applySelectedFlagUpdate(setState, state, updated, detailToken);
      const pager = attachFlagsPager(setState);
      await pager.reload();
    } catch (err) {
      setState(ADMIN_STATE.flags.error, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }) satisfies CatalogActionHandler,

  archiveFlag: (async (params, setState, state) => {
    const { flagId } = params as { flagId: string };
    setState(ADMIN_STATE.flags.error, null);
    const detailToken = detailRequestToken;
    try {
      const archived = await archiveFlagApi(flagId);
      applySelectedFlagUpdate(setState, state, archived, detailToken);
      const pager = attachFlagsPager(setState);
      await pager.reload();
    } catch (err) {
      setState(ADMIN_STATE.flags.error, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }) satisfies CatalogActionHandler,
};
