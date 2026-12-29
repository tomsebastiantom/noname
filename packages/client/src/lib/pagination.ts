import { type CursorPage, cursorPageSchema, MAX_PAGE_CURSOR_LENGTH } from "@noname/contracts";
import type { z } from "zod";

/**
 * Shared browser-side cursor pagination helpers (RFC-API-PAGINATION §5.1).
 *
 * This module has no fetches and no Node imports: callers pass their existing API adapter as
 * `fetchPage`, and the helper owns only URL building, contract parsing, cursor history and stale
 * response protection.
 */

export type PageFilterValue = string | number | boolean | null | undefined;

export interface PageRequestParams {
  /** Omitted to use the endpoint's default; a positive integer is encoded as-is (server caps it). */
  limit?: number;
  /** Null/undefined for the first page. */
  cursor?: string | null;
}

/**
 * Append standard `limit`/`cursor` and domain filters to an API path (or absolute URL).
 *
 * Existing base query parameters are preserved, `limit`/`cursor` in the base or filters cannot
 * override the explicit page request, and `cursor` is omitted on the first page. `null`/undefined
 * filter values are omitted; empty strings, `false` and `0` are preserved.
 */
export function buildPageUrl(
  baseUrl: string,
  request: PageRequestParams = {},
  filters: Readonly<Record<string, PageFilterValue>> = {},
): string {
  const absolute = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(baseUrl);
  const url = new URL(baseUrl, "http://noname.invalid");
  url.searchParams.delete("limit");
  url.searchParams.delete("cursor");
  for (const [key, value] of Object.entries(filters)) {
    if (key === "limit" || key === "cursor") continue;
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
  if (request.limit !== undefined) {
    if (!Number.isSafeInteger(request.limit) || request.limit <= 0) {
      throw new RangeError("page limit must be a positive integer");
    }
    url.searchParams.set("limit", String(request.limit));
  }
  if (request.cursor !== undefined && request.cursor !== null) {
    if (
      typeof request.cursor !== "string" ||
      request.cursor.length === 0 ||
      request.cursor.length > MAX_PAGE_CURSOR_LENGTH
    ) {
      throw new RangeError("page cursor must be a non-empty string within the cursor bound");
    }
    url.searchParams.set("cursor", request.cursor);
  }
  return absolute ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Parse the unwrapped `data` of a standard page response using the shared strict page contract.
 * Domain extras are not accepted here; an endpoint with extras extends `cursorPageSchema`.
 */
export function parseCursorPage<T>(itemSchema: z.ZodType<T>, value: unknown): CursorPage<T> {
  return cursorPageSchema(itemSchema).parse(value);
}

export interface CursorPageFetch<Q> {
  query: Q;
  cursor: string | null;
  limit?: number;
  signal: AbortSignal;
}

export type CursorPageFetcher<T, Q> = (request: CursorPageFetch<Q>) => Promise<CursorPage<T>>;

export type CursorTotalFetcher<Q> = (request: {
  query: Q;
  signal: AbortSignal;
}) => Promise<number>;

export interface CursorPagerOptions<T, Q> {
  query: Q;
  /** Existing client API call; it receives the query and cursor and must parse the page. */
  fetchPage: CursorPageFetcher<T, Q>;
  /** Optional separate count read, loaded in the same request generation as the page. */
  fetchTotal?: CursorTotalFetcher<Q>;
  /** Omit to use the endpoint default. */
  limit?: number;
  /** Override query equality when the query contains non-plain values. */
  queryKey?: (query: Q) => string;
}

export interface CursorPagerState<T, Q = unknown> {
  readonly query: Q;
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  /** The filter-scoped total when the endpoint exposes a separate count read; otherwise null. */
  readonly total: number | null;
  readonly currentCursor: string | null;
  /** Cursors of earlier pages, oldest first; includes `null` for the first page. */
  readonly previousCursors: readonly (string | null)[];
  /** Zero-based page position from cursor history, for page-local labels only. */
  readonly pageIndex: number;
  /** A page request is in flight. */
  readonly loading: boolean;
  /** The in-flight request is reloading the current page rather than navigating/resetting. */
  readonly refreshing: boolean;
  readonly error: unknown | null;
}

function defaultQueryKey(value: unknown, seen: Set<object> = new Set()): string {
  if (value === null) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? String(value);
  if (seen.has(value)) throw new TypeError("page query must not be circular");
  seen.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `[${value.map((item) => defaultQueryKey(item, seen)).join(",")}]`;
  } else {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    result = `{${keys
      .map((key) => `${JSON.stringify(key)}:${defaultQueryKey(record[key], seen)}`)
      .join(",")}}`;
  }
  seen.delete(value);
  return result;
}

type RequestPlan =
  | { kind: "reset" }
  | { kind: "reload" }
  | { kind: "next"; target: string }
  | { kind: "previous"; target: string | null };

/**
 * Framework-neutral pager state machine.
 *
 * - First page cursor is `null`; Next uses `nextCursor`; Previous replays a cursor saved when a
 *   Next succeeded (never offset arithmetic, never a synthesised cursor).
 * - Changing query via `setQuery` clears items/nextCursor/history, starts a new first-page request
 *   and aborts/ignores every earlier response (generation + AbortSignal). A late response can never
 *   paint into a newer query.
 * - Failed navigation keeps the current items/history and exposes the error; it never silently
 *   restarts from page one. A failed reload likewise keeps the current page.
 * - `getState`/`subscribe` work with React `useSyncExternalStore`; the methods return whether a
 *   response was applied, while a failure is also stored in `state.error`.
 */
export class CursorPager<T, Q = unknown> {
  private readonly fetchPage: CursorPageFetcher<T, Q>;
  private readonly fetchTotal: CursorTotalFetcher<Q> | undefined;
  private readonly limit: number | undefined;
  private readonly customQueryKey: ((query: Q) => string) | undefined;
  private state: CursorPagerState<T, Q>;
  private queryKey: string;
  private readonly listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private generation = 0;
  private started = false;
  private disposed = false;

  constructor(options: CursorPagerOptions<T, Q>) {
    this.fetchPage = options.fetchPage;
    this.fetchTotal = options.fetchTotal;
    this.limit = options.limit;
    this.customQueryKey = options.queryKey;
    this.queryKey = this.keyFor(options.query);
    this.state = {
      query: options.query,
      items: [],
      nextCursor: null,
      total: null,
      currentCursor: null,
      previousCursors: [],
      pageIndex: 0,
      loading: false,
      refreshing: false,
      error: null,
    };
  }

  /** Current immutable snapshot. */
  getState(): CursorPagerState<T, Q> {
    return this.state;
  }

  /** Subscribe to state replacements. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Change filters/search/sort. A different query resets to the first page and issues only that
   * request. Calling it again with an equal query (by canonical value) is a no-op; the first call
   * also triggers the initial load.
   */
  setQuery(query: Q): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    const nextKey = this.keyFor(query);
    if (nextKey === this.queryKey && this.started) return Promise.resolve(false);
    this.queryKey = nextKey;
    this.started = true;
    return this.runReset(query);
  }

  /** Explicitly reload the first page and clear history (initial load, restart-from-first action). */
  loadFirst(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    this.started = true;
    return this.runReset(this.state.query);
  }

  /** Refetch the current page, preserving cursor history. */
  reload(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (!this.started) return this.loadFirst();
    return this.run({ kind: "reload" }, this.state.query, this.state.currentCursor);
  }

  /** Request the page after `nextCursor`. No-op when this is the final page. */
  next(): Promise<boolean> {
    const target = this.state.nextCursor;
    if (this.disposed || target === null) return Promise.resolve(false);
    this.started = true;
    return this.run({ kind: "next", target }, this.state.query, target);
  }

  /** Request the saved previous cursor. No-op on the first page. */
  previous(): Promise<boolean> {
    const history = this.state.previousCursors;
    if (this.disposed || history.length === 0) return Promise.resolve(false);
    const target = history[history.length - 1];
    if (target === undefined) return Promise.resolve(false);
    this.started = true;
    return this.run({ kind: "previous", target }, this.state.query, target);
  }

  /** Abort the in-flight request and stop all future notifications. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
    this.listeners.clear();
  }

  private keyFor(query: Q): string {
    return this.customQueryKey ? this.customQueryKey(query) : defaultQueryKey(query);
  }

  private setState(next: CursorPagerState<T, Q>): void {
    if (this.disposed) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  private runReset(query: Q): Promise<boolean> {
    return this.run({ kind: "reset" }, query, null);
  }

  private async run(plan: RequestPlan, query: Q, cursor: string | null): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const generation = ++this.generation;

    if (plan.kind === "reset") {
      this.setState({
        query,
        items: [],
        nextCursor: null,
        total: null,
        currentCursor: null,
        previousCursors: [],
        pageIndex: 0,
        loading: true,
        refreshing: false,
        error: null,
      });
    } else {
      this.setState({
        ...this.state,
        loading: true,
        refreshing: plan.kind === "reload",
        error: null,
      });
    }

    try {
      const [page, total] = await Promise.all([
        this.fetchPage({
          query,
          cursor,
          signal: controller.signal,
          ...(this.limit !== undefined ? { limit: this.limit } : {}),
        }),
        this.fetchTotal
          ? this.fetchTotal({ query, signal: controller.signal })
          : Promise.resolve(null),
      ]);
      if (this.disposed || generation !== this.generation) return false;

      if (plan.kind === "reset") {
        this.setState({
          query,
          items: page.items,
          nextCursor: page.nextCursor,
          total: total ?? null,
          currentCursor: null,
          previousCursors: [],
          pageIndex: 0,
          loading: false,
          refreshing: false,
          error: null,
        });
      } else if (plan.kind === "reload") {
        this.setState({
          ...this.state,
          items: page.items,
          nextCursor: page.nextCursor,
          total: total ?? this.state.total,
          loading: false,
          refreshing: false,
          error: null,
        });
      } else if (plan.kind === "next") {
        const previousCursors = [...this.state.previousCursors, this.state.currentCursor];
        this.setState({
          ...this.state,
          items: page.items,
          nextCursor: page.nextCursor,
          total: total ?? this.state.total,
          currentCursor: plan.target,
          previousCursors,
          pageIndex: previousCursors.length,
          loading: false,
          refreshing: false,
          error: null,
        });
      } else {
        const previousCursors = this.state.previousCursors.slice(0, -1);
        this.setState({
          ...this.state,
          items: page.items,
          nextCursor: page.nextCursor,
          total: total ?? this.state.total,
          currentCursor: plan.target,
          previousCursors,
          pageIndex: previousCursors.length,
          loading: false,
          refreshing: false,
          error: null,
        });
      }
      return true;
    } catch (error) {
      if (this.disposed || generation !== this.generation) return false;
      this.setState({
        ...this.state,
        loading: false,
        refreshing: false,
        error,
      });
      return false;
    } finally {
      if (generation === this.generation) this.controller = null;
    }
  }
}
