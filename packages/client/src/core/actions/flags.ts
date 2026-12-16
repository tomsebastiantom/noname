import { listFlags, setBooleanFlagValue } from "../../data/flags";
import { CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

type FlagRow = Awaited<ReturnType<typeof listFlags>>["items"][number];

let flagsPager: CursorPager<FlagRow, Record<string, never>> | null = null;
let flagsSink: ((path: string, value: unknown) => void) | null = null;
let flagsUnsubscribe: (() => void) | null = null;

function mirrorFlagsState(): void {
  if (!flagsPager || !flagsSink) return;
  const state = flagsPager.getState();
  flagsSink(ADMIN_STATE.flags.flags, [...state.items]);
  flagsSink(ADMIN_STATE.flags.nextCursor, state.nextCursor);
  flagsSink(
    ADMIN_STATE.flags.pageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [
          ...state.previousCursors,
          ...(state.currentCursor === null ? [] : [state.currentCursor]),
        ],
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
    flagsPager = new CursorPager<FlagRow, Record<string, never>>({
      query: {},
      fetchPage: async ({ cursor, limit }) =>
        listFlags({
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== null ? { cursor } : {}),
        }),
    });
  }
  if (!flagsUnsubscribe) {
    const pager = flagsPager;
    flagsUnsubscribe = pager.subscribe(() => mirrorFlagsState());
  }
  return flagsPager;
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetFlagsPagerForTests(): void {
  flagsPager?.dispose();
  flagsPager = null;
  flagsSink = null;
  flagsUnsubscribe = null;
}

export const flagActions = {
  listFlags: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.loadFirst();
  }) satisfies CatalogActionHandler,

  nextFlagsPage: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousFlagsPage: (async (_params, setState) => {
    const pager = attachFlagsPager(setState);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  toggleBooleanFlag: (async (params, setState) => {
    const { flagId, value } = params as { flagId: string; value: boolean };
    setState(ADMIN_STATE.flags.error, null);
    try {
      await setBooleanFlagValue(flagId, value);
      const pager = attachFlagsPager(setState);
      await pager.reload();
    } catch (err) {
      setState(ADMIN_STATE.flags.error, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }) satisfies CatalogActionHandler,
};
