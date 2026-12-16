import {
  type AnalyticsEventRow,
  type AnalyticsEventsQuery,
  fetchAnalyticsAggregations,
  fetchAnalyticsEvents,
} from "../../data/analytics";
import { CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import { actionError } from "./action-error";
import { applyPagerQuery } from "./action-pager";
import type { CatalogActionHandler } from "./types";

/** Stable code for a failure without a server message; `AnalyticsEventsAdmin` maps it to its label prop. */
export const ANALYTICS_ERROR_CODES = {
  load: "analytics.loadFailed",
} as const;

type AnalyticsEventFilters = Omit<AnalyticsEventsQuery, "limit" | "cursor">;

let eventsPager: CursorPager<AnalyticsEventRow, AnalyticsEventFilters> | null = null;
let analyticsSink: ((path: string, value: unknown) => void) | null = null;
let analyticsUnsubscribe: (() => void) | null = null;
let aggregationsLoading = false;

/**
 * Mirror the shared CursorPager state into the admin state the catalog component renders.
 *
 * The pager owns the page cursor history, loading/error state and stale-response discard; only
 * the domain's aggregation rows are fetched separately (they are a bounded top-N, not a page).
 */
function mirrorAnalyticsState(): void {
  if (!eventsPager || !analyticsSink) return;
  const state = eventsPager.getState();
  analyticsSink(ADMIN_STATE.analytics.events, [...state.items]);
  analyticsSink(ADMIN_STATE.analytics.nextCursor, state.nextCursor);
  analyticsSink(
    ADMIN_STATE.analytics.pageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])],
  );
  analyticsSink(ADMIN_STATE.analytics.loading, state.loading || aggregationsLoading);
  analyticsSink(
    ADMIN_STATE.analytics.error,
    state.error ? actionError(state.error, ANALYTICS_ERROR_CODES.load) : null,
  );
}

function attachEventsPager(setState: (path: string, value: unknown) => void) {
  analyticsSink = setState;
  if (!eventsPager) {
    eventsPager = new CursorPager<AnalyticsEventRow, AnalyticsEventFilters>({
      query: {},
      fetchPage: async ({ query, cursor, limit, signal }) =>
        fetchAnalyticsEvents(
          {
            ...query,
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
    });
  }
  if (!analyticsUnsubscribe) {
    const pager = eventsPager;
    analyticsUnsubscribe = pager.subscribe(() => mirrorAnalyticsState());
  }
  return eventsPager;
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetAnalyticsPagerForTests(): void {
  eventsPager?.dispose();
  eventsPager = null;
  analyticsSink = null;
  analyticsUnsubscribe = null;
  aggregationsLoading = false;
}

export const analyticsActions = {
  loadAnalyticsAdmin: (async (_params, setState) => {
    const pager = attachEventsPager(setState);
    setState(ADMIN_STATE.analytics.loading, true);
    setState(ADMIN_STATE.analytics.error, null);
    aggregationsLoading = true;
    try {
      const [aggregations] = await Promise.all([
        fetchAnalyticsAggregations("eventType", 50),
        // First call starts at page one; a refresh reloads the page the operator is on, so a failed
        // refresh preserves its rows and cursor history.
        applyPagerQuery(pager, {}, "reload"),
      ]);
      setState(ADMIN_STATE.analytics.aggregations, aggregations);
    } catch (err) {
      setState(ADMIN_STATE.analytics.error, actionError(err, ANALYTICS_ERROR_CODES.load));
      setState(ADMIN_STATE.analytics.aggregations, []);
    } finally {
      aggregationsLoading = false;
      mirrorAnalyticsState();
      setState(ADMIN_STATE.analytics.loading, pager.getState().loading);
    }
  }) satisfies CatalogActionHandler,

  nextAnalyticsEventsPage: (async (_params, setState) => {
    const pager = attachEventsPager(setState);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousAnalyticsEventsPage: (async (_params, setState) => {
    const pager = attachEventsPager(setState);
    await pager.previous();
  }) satisfies CatalogActionHandler,
};
