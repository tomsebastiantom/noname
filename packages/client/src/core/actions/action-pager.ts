import { type CursorPageFetcher, CursorPager, type CursorPagerState } from "../../lib/pagination";
import type { CatalogSetState } from "./types";

/** Mirror one shared-pager snapshot into the json-render `$state` a catalog component renders. */
export type ActionPagerMirror<T, Q> = (
  state: CursorPagerState<T, Q>,
  setState: CatalogSetState,
) => void;

/**
 * Action-owned binding for the shared `CursorPager`.
 *
 * The catalogue components render state written by action handlers, so action modules keep the one pager instance and
 * this class owns the subscription that mirrors its state. It is deliberately only glue: cursor history, first-page
 * omissions, query resets and stale-response discard all live in `CursorPager` (RFC-API-PAGINATION §5.1).
 */
export class ActionPager<T, Q> {
  private pager: CursorPager<T, Q> | null = null;
  private sink: CatalogSetState | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly fetchPage: CursorPageFetcher<T, Q>,
    private readonly mirror: ActionPagerMirror<T, Q>,
  ) {}

  /**
   * Bind the pager to the current store and return it, creating it with `query` on first use. Re-attaching a new
   * store immediately seeds the snapshot so a remount does not stay blank while the next request is in flight.
   */
  attach(setState: CatalogSetState, query: Q): CursorPager<T, Q> {
    this.sink = setState;
    if (!this.pager) {
      const pager = new CursorPager<T, Q>({ query, fetchPage: this.fetchPage });
      this.pager = pager;
      this.unsubscribe = pager.subscribe(() => this.mirrorCurrent());
    }
    this.mirrorCurrent();
    return this.pager;
  }

  /** The live pager, when a screen has attached it. Never creates one. */
  get current(): CursorPager<T, Q> | null {
    return this.pager;
  }

  /** Dispose the pager, abort any in-flight request and drop the store subscription (tests/unmount). */
  reset(): void {
    this.pager?.dispose();
    this.pager = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.sink = null;
  }

  private mirrorCurrent(): void {
    if (this.pager && this.sink) this.mirror(this.pager.getState(), this.sink);
  }
}

/** Page-local cursor history as the state array the Previous button counts (`[null]` is page one). */
export function pageCursors(state: {
  readonly currentCursor: string | null;
  readonly previousCursors: readonly (string | null)[];
}): Array<string | null> {
  return state.currentCursor === null && state.previousCursors.length === 0
    ? [null]
    : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])];
}

/** Query equality for the flat filter/sort/limit objects these actions build. */
export function samePagerQuery(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Apply a filter/search/sort/limit query: a different query resets to page one through `setQuery`, the same query
 * restarts through `loadFirst` (or reloads the current page when the caller asks to preserve position).
 */
export function applyPagerQuery<T, Q>(
  pager: CursorPager<T, Q>,
  query: Q,
  same: "restart" | "reload" = "restart",
): Promise<boolean> {
  if (!samePagerQuery(pager.getState().query, query)) return pager.setQuery(query);
  return same === "reload" ? pager.reload() : pager.loadFirst();
}

/** Reload the current page; when the screen has not attached a pager yet, load the first page of `query`. */
export async function reloadOrFirst<T, Q>(
  actionPager: ActionPager<T, Q>,
  setState: CatalogSetState,
  query: Q,
): Promise<void> {
  const current = actionPager.current;
  if (current) {
    actionPager.attach(setState, current.getState().query);
    await current.reload();
    return;
  }
  const pager = actionPager.attach(setState, query);
  await applyPagerQuery(pager, query, "restart");
}

/** Request the page after the pager's current `nextCursor`; a failure keeps the current page and history. */
export async function nextPagerPage<T, Q>(
  actionPager: ActionPager<T, Q>,
  setState: CatalogSetState,
): Promise<void> {
  const pager = actionPager.current;
  if (!pager) return;
  actionPager.attach(setState, pager.getState().query);
  await pager.next();
}

/** Replay the cursor saved by the last successful Next; a failure keeps the current page and history. */
export async function previousPagerPage<T, Q>(
  actionPager: ActionPager<T, Q>,
  setState: CatalogSetState,
): Promise<void> {
  const pager = actionPager.current;
  if (!pager) return;
  actionPager.attach(setState, pager.getState().query);
  await pager.previous();
}

/** Build the page-local state object the paginated surfaces render. */
export function pageState<T, Q>(
  state: CursorPagerState<T, Q>,
): {
  items: T[];
  nextCursor: string | null;
} {
  return { items: [...state.items], nextCursor: state.nextCursor };
}
