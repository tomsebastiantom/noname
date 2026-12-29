import type { EvaluationRecord, EvaluationResult } from "@noname/contracts";
import { getByPath } from "@json-render/core";
import {
  archiveFlag as archiveFlagApi,
  countFlags,
  evaluateFlagKey,
  getFlag,
  listFlagEvaluations,
  listFlags,
  type FlagListFilters,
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
  clearHistoryPager();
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
    const token = detailRequestToken;
    setState(ADMIN_STATE.flags.selectedId, flagId);
    setState(ADMIN_STATE.flags.selected, null);
    setState(ADMIN_STATE.flags.selectedLoading, true);
    setState(ADMIN_STATE.flags.selectedError, null);
    setState(ADMIN_STATE.flags.evaluation, null);
    setState(ADMIN_STATE.flags.evaluationLoading, false);
    setState(ADMIN_STATE.flags.evaluationError, null);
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
    clearHistoryPager();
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

  evaluateFlag: (async (params, setState) => {
    const { flagKey } = params as { flagKey: string };
    evaluationRequestToken += 1;
    const token = evaluationRequestToken;
    setState(ADMIN_STATE.flags.evaluation, null);
    setState(ADMIN_STATE.flags.evaluationLoading, true);
    setState(ADMIN_STATE.flags.evaluationError, null);
    try {
      const evaluations: EvaluationResult[] = await evaluateFlagKey(flagKey);
      if (token !== evaluationRequestToken) return;
      setState(ADMIN_STATE.flags.evaluation, evaluations);
    } catch (err) {
      if (token !== evaluationRequestToken) return;
      setState(ADMIN_STATE.flags.evaluationError, err instanceof Error ? err.message : String(err));
    } finally {
      if (token === evaluationRequestToken) {
        setState(ADMIN_STATE.flags.evaluationLoading, false);
      }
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
