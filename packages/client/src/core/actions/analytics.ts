import type { AnalyticsSession } from "@noname/contracts";
import {
  type AnalyticsEventRow,
  type AnalyticsPerson,
  fetchAnalyticsAggregations,
  fetchAnalyticsEvents,
  fetchAnalyticsSessions,
  fetchAnalyticsSummary,
  fetchRecentAnalyticsPeople,
} from "../../data/analytics";
import { type AnalyticsLoadParams, analyticsEventsScopeKey } from "../../lib/analytics-view";
import { CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import { actionError } from "./action-error";
import { applyPagerQuery, pageCursors, samePagerQuery } from "./action-pager";
import type { CatalogActionHandler } from "./types";

/** Stable codes for failures without a server message; the Analytics component maps them to label props. */
export const ANALYTICS_ERROR_CODES = {
  load: "analytics.loadFailed",
  sessions: "analytics.sessionsFailed",
  timeline: "analytics.timelineFailed",
  people: "analytics.peopleFailed",
} as const;

type AnalyticsEventFilters = {
  eventType?: string;
  eventSource?: "frontend" | "server";
  from?: string;
  to?: string;
  includeInternal?: boolean;
  order?: "asc" | "desc";
  limit?: number;
};
type AnalyticsSessionQuery = {
  user?: string;
  sessionId?: string;
  from?: string;
  to?: string;
};
type AnalyticsTimelineQuery = {
  sessionId: string;
  order: "asc";
  limit: number;
  includeInternal: false;
};

export const ANALYTICS_SESSIONS_PAGE_SIZE = 20;
export const ANALYTICS_TIMELINE_PAGE_SIZE = 100;

let eventsPager: CursorPager<AnalyticsEventRow, AnalyticsEventFilters> | null = null;
let sessionsPager: CursorPager<AnalyticsSession, AnalyticsSessionQuery> | null = null;
let timelinePager: CursorPager<AnalyticsEventRow, AnalyticsTimelineQuery | null> | null = null;
let analyticsSink: ((path: string, value: unknown) => void) | null = null;
let eventsUnsubscribe: (() => void) | null = null;
let sessionsUnsubscribe: (() => void) | null = null;
let timelineUnsubscribe: (() => void) | null = null;
let summaryLoading = false;
let aggregationsLoading = false;
let eventsExtraError: string | null = null;
let eventsGeneration = 0;
let recentPeopleGeneration = 0;
let selectedSessionGeneration = 0;
let sessionsPerson: AnalyticsPerson | null = null;
let sessionsRequestGeneration = 0;

function mirrorEventsState(): void {
  if (!eventsPager || !analyticsSink) return;
  const state = eventsPager.getState();
  analyticsSink(ADMIN_STATE.analytics.events, [...state.items]);
  analyticsSink(ADMIN_STATE.analytics.nextCursor, state.nextCursor);
  analyticsSink(ADMIN_STATE.analytics.pageCursors, pageCursors(state));
  analyticsSink(ADMIN_STATE.analytics.eventsPageIndex, state.pageIndex);
  analyticsSink(
    ADMIN_STATE.analytics.loading,
    state.loading || summaryLoading || aggregationsLoading,
  );
  analyticsSink(
    ADMIN_STATE.analytics.error,
    state.error ? actionError(state.error, ANALYTICS_ERROR_CODES.load) : eventsExtraError,
  );
}

function mirrorSessionsState(): void {
  if (!sessionsPager || !analyticsSink) return;
  const state = sessionsPager.getState();
  analyticsSink(ADMIN_STATE.analytics.sessions, [...state.items]);
  analyticsSink(ADMIN_STATE.analytics.sessionsNextCursor, state.nextCursor);
  analyticsSink(ADMIN_STATE.analytics.sessionsPageCursors, pageCursors(state));
  analyticsSink(ADMIN_STATE.analytics.sessionsPageIndex, state.pageIndex);
  analyticsSink(ADMIN_STATE.analytics.sessionsLoading, state.loading);
  analyticsSink(
    ADMIN_STATE.analytics.sessionsError,
    state.error ? actionError(state.error, ANALYTICS_ERROR_CODES.sessions) : null,
  );
  analyticsSink(ADMIN_STATE.analytics.person, sessionsPerson);
}

function mirrorTimelineState(): void {
  if (!timelinePager || !analyticsSink) return;
  const state = timelinePager.getState();
  analyticsSink(ADMIN_STATE.analytics.timelineEvents, [...state.items]);
  analyticsSink(ADMIN_STATE.analytics.timelineNextCursor, state.nextCursor);
  analyticsSink(ADMIN_STATE.analytics.timelinePageIndex, state.pageIndex);
  analyticsSink(ADMIN_STATE.analytics.timelineLoading, state.loading);
  analyticsSink(
    ADMIN_STATE.analytics.timelineError,
    state.error ? actionError(state.error, ANALYTICS_ERROR_CODES.timeline) : null,
  );
}

function attachEventsPager(setState: (path: string, value: unknown) => void) {
  analyticsSink = setState;
  if (!eventsPager) {
    eventsPager = new CursorPager<AnalyticsEventRow, AnalyticsEventFilters>({
      query: {},
      fetchPage: async ({ query, cursor, signal }) =>
        fetchAnalyticsEvents({ ...query, ...(cursor !== null ? { cursor } : {}) }, { signal }),
    });
  }
  if (!eventsUnsubscribe) {
    const pager = eventsPager;
    eventsUnsubscribe = pager.subscribe(() => mirrorEventsState());
  }
  return eventsPager;
}

function attachSessionsPager(setState: (path: string, value: unknown) => void) {
  analyticsSink = setState;
  if (!sessionsPager) {
    sessionsPager = new CursorPager<AnalyticsSession, AnalyticsSessionQuery>({
      query: {},
      fetchPage: async ({ query, cursor, signal }) => {
        const requestGeneration = ++sessionsRequestGeneration;
        const page = await fetchAnalyticsSessions(
          { ...query, ...(cursor !== null ? { cursor } : {}) },
          { signal },
        );
        if (requestGeneration === sessionsRequestGeneration) sessionsPerson = page.person;
        return { items: page.items, nextCursor: page.nextCursor };
      },
    });
  }
  if (!sessionsUnsubscribe) {
    const pager = sessionsPager;
    sessionsUnsubscribe = pager.subscribe(() => mirrorSessionsState());
  }
  return sessionsPager;
}

function attachTimelinePager(setState: (path: string, value: unknown) => void) {
  analyticsSink = setState;
  if (!timelinePager) {
    timelinePager = new CursorPager<AnalyticsEventRow, AnalyticsTimelineQuery | null>({
      query: null,
      fetchPage: async ({ query, cursor, signal }) =>
        query
          ? fetchAnalyticsEvents({ ...query, ...(cursor !== null ? { cursor } : {}) }, { signal })
          : { items: [], nextCursor: null },
    });
  }
  if (!timelineUnsubscribe) {
    const pager = timelinePager;
    timelineUnsubscribe = pager.subscribe(() => mirrorTimelineState());
  }
  return timelinePager;
}

function clearSessionsState(setState: (path: string, value: unknown) => void): void {
  setState(ADMIN_STATE.analytics.sessions, []);
  setState(ADMIN_STATE.analytics.sessionsNextCursor, null);
  setState(ADMIN_STATE.analytics.sessionsPageCursors, [null]);
  setState(ADMIN_STATE.analytics.sessionsPageIndex, 0);
  setState(ADMIN_STATE.analytics.sessionsLoading, false);
  setState(ADMIN_STATE.analytics.sessionsError, null);
  setState(ADMIN_STATE.analytics.person, null);
  setState(ADMIN_STATE.analytics.selectedSession, null);
  setState(ADMIN_STATE.analytics.selectedSessionError, null);
  sessionsPerson = null;
}

function clearTimelineState(setState: (path: string, value: unknown) => void): void {
  setState(ADMIN_STATE.analytics.timelineEvents, []);
  setState(ADMIN_STATE.analytics.timelineNextCursor, null);
  setState(ADMIN_STATE.analytics.timelinePageIndex, 0);
  setState(ADMIN_STATE.analytics.timelineLoading, false);
  setState(ADMIN_STATE.analytics.timelineError, null);
}

function normalizeLoadParams(input: unknown): AnalyticsLoadParams {
  const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const text = (key: string) =>
    typeof record[key] === "string" && (record[key] as string).trim()
      ? (record[key] as string).trim()
      : undefined;
  const pageSize =
    record.pageSize === 25 || record.pageSize === 50 || record.pageSize === 100
      ? record.pageSize
      : 50;
  const eventSource =
    record.eventSource === "server" || record.eventSource === "frontend"
      ? record.eventSource
      : undefined;
  const range =
    record.range === "all" ||
    record.range === "24h" ||
    record.range === "7d" ||
    record.range === "30d"
      ? record.range
      : undefined;
  return {
    tab: record.tab === "people" ? "people" : "events",
    ...(range ? { range } : {}),
    ...(text("from") ? { from: text("from") } : {}),
    ...(text("to") ? { to: text("to") } : {}),
    ...(text("eventType") ? { eventType: text("eventType") } : {}),
    ...(eventSource ? { eventSource } : {}),
    ...(text("query") ? { query: text("query") } : {}),
    ...(text("session") ? { session: text("session") } : {}),
    pageSize,
    includeInternal: record.includeInternal === true,
  };
}

async function loadEvents(
  params: AnalyticsLoadParams,
  setState: (path: string, value: unknown) => void,
) {
  const generation = ++eventsGeneration;
  const pager = attachEventsPager(setState);
  const filters: AnalyticsEventFilters = {
    ...(params.from ? { from: params.from } : {}),
    ...(params.to ? { to: params.to } : {}),
    ...(params.eventType ? { eventType: params.eventType } : {}),
    ...(params.eventSource ? { eventSource: params.eventSource } : {}),
    includeInternal: params.includeInternal === true,
    limit: params.pageSize ?? 50,
  };
  const summaryFilters = {
    ...(params.from ? { from: params.from } : {}),
    ...(params.to ? { to: params.to } : {}),
    ...(params.eventType ? { eventType: params.eventType } : {}),
    ...(params.eventSource ? { eventSource: params.eventSource } : {}),
    includeInternal: params.includeInternal === true,
  };
  // A refresh of the same scope keeps the overview on screen; a new scope starts empty.
  const sameScope = samePagerQuery(pager.getState().query, filters);
  const scopeKey = analyticsEventsScopeKey(params);

  summaryLoading = true;
  aggregationsLoading = true;
  eventsExtraError = null;
  if (!sameScope) {
    setState(ADMIN_STATE.analytics.summary, null);
    setState(ADMIN_STATE.analytics.aggregations, []);
  }
  mirrorEventsState();

  const [summaryResult, aggregationResult] = await Promise.allSettled([
    fetchAnalyticsSummary(summaryFilters),
    fetchAnalyticsAggregations("eventType", 10, filters),
    applyPagerQuery(pager, filters, "reload"),
  ]);

  if (generation !== eventsGeneration) return;
  summaryLoading = false;
  aggregationsLoading = false;
  if (summaryResult.status === "fulfilled") {
    setState(ADMIN_STATE.analytics.summary, summaryResult.value);
  } else {
    eventsExtraError ??= actionError(summaryResult.reason, ANALYTICS_ERROR_CODES.load);
  }
  if (aggregationResult.status === "fulfilled") {
    setState(ADMIN_STATE.analytics.aggregations, aggregationResult.value);
  } else {
    eventsExtraError ??= actionError(aggregationResult.reason, ANALYTICS_ERROR_CODES.load);
  }
  setState(ADMIN_STATE.analytics.eventsScope, scopeKey);
  mirrorEventsState();
}

async function loadPeople(
  params: AnalyticsLoadParams,
  setState: (path: string, value: unknown) => void,
) {
  eventsGeneration += 1;
  summaryLoading = false;
  aggregationsLoading = false;
  const query = params.query?.trim() ?? "";
  const session = params.session?.trim() ?? "";

  if (!query && !session) {
    const generation = ++recentPeopleGeneration;
    clearSessionsState(setState);
    clearTimelineState(setState);
    setState(ADMIN_STATE.analytics.recentPeople, []);
    setState(ADMIN_STATE.analytics.recentPeopleLoading, true);
    setState(ADMIN_STATE.analytics.recentPeopleError, null);
    try {
      const items = await fetchRecentAnalyticsPeople({
        ...(params.from ? { from: params.from } : {}),
        ...(params.to ? { to: params.to } : {}),
      });
      if (generation !== recentPeopleGeneration) return;
      setState(ADMIN_STATE.analytics.recentPeople, items);
    } catch (error) {
      if (generation !== recentPeopleGeneration) return;
      setState(ADMIN_STATE.analytics.recentPeople, []);
      setState(
        ADMIN_STATE.analytics.recentPeopleError,
        actionError(error, ANALYTICS_ERROR_CODES.people),
      );
    } finally {
      if (generation === recentPeopleGeneration) {
        setState(ADMIN_STATE.analytics.recentPeopleLoading, false);
      }
    }
    return;
  }

  recentPeopleGeneration += 1;
  sessionsPerson = null;
  const selectedGeneration = ++selectedSessionGeneration;
  setState(ADMIN_STATE.analytics.recentPeople, []);
  setState(ADMIN_STATE.analytics.recentPeopleLoading, false);
  setState(ADMIN_STATE.analytics.recentPeopleError, null);
  setState(ADMIN_STATE.analytics.selectedSession, null);
  setState(ADMIN_STATE.analytics.selectedSessionError, null);

  const sessions = attachSessionsPager(setState);
  const timeline = attachTimelinePager(setState);
  const sessionQuery: AnalyticsSessionQuery = query
    ? {
        user: query,
        ...(params.from ? { from: params.from } : {}),
        ...(params.to ? { to: params.to } : {}),
      }
    : { sessionId: session };

  if (!session) clearTimelineState(setState);
  const selectedSessionRequest = session
    ? fetchAnalyticsSessions({ sessionId: session })
        .then((page) => {
          if (selectedGeneration !== selectedSessionGeneration) return;
          setState(ADMIN_STATE.analytics.selectedSession, page.items[0] ?? null);
        })
        .catch((error) => {
          if (selectedGeneration !== selectedSessionGeneration) return;
          setState(ADMIN_STATE.analytics.selectedSession, null);
          setState(
            ADMIN_STATE.analytics.selectedSessionError,
            actionError(error, ANALYTICS_ERROR_CODES.sessions),
          );
        })
    : Promise.resolve();
  const timelineQuery: AnalyticsTimelineQuery = {
    sessionId: session,
    order: "asc",
    limit: ANALYTICS_TIMELINE_PAGE_SIZE,
    includeInternal: false,
  };
  await Promise.all([
    applyPagerQuery(sessions, sessionQuery, "reload"),
    session ? applyPagerQuery(timeline, timelineQuery, "reload") : Promise.resolve(),
    selectedSessionRequest,
  ]);
}

/** Test-only reset of the module-scoped pagers between action tests. */
export function resetAnalyticsPagerForTests(): void {
  for (const pager of [eventsPager, sessionsPager, timelinePager]) pager?.dispose();
  eventsPager = null;
  sessionsPager = null;
  timelinePager = null;
  analyticsSink = null;
  eventsUnsubscribe = null;
  sessionsUnsubscribe = null;
  timelineUnsubscribe = null;
  summaryLoading = false;
  aggregationsLoading = false;
  eventsExtraError = null;
  eventsGeneration = 0;
  recentPeopleGeneration = 0;
  selectedSessionGeneration = 0;
  sessionsPerson = null;
  sessionsRequestGeneration = 0;
}

export const analyticsActions = {
  loadAnalyticsAdmin: (async (rawParams, setState) => {
    const params = normalizeLoadParams(rawParams);
    if (params.tab === "people") {
      await loadPeople(params, setState);
    } else {
      await loadEvents(params, setState);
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

  nextAnalyticsSessionsPage: (async (_params, setState) => {
    const pager = attachSessionsPager(setState);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousAnalyticsSessionsPage: (async (_params, setState) => {
    const pager = attachSessionsPager(setState);
    await pager.previous();
  }) satisfies CatalogActionHandler,

  nextAnalyticsTimelinePage: (async (_params, setState) => {
    const pager = attachTimelinePager(setState);
    await pager.next();
  }) satisfies CatalogActionHandler,

  previousAnalyticsTimelinePage: (async (_params, setState) => {
    const pager = attachTimelinePager(setState);
    await pager.previous();
  }) satisfies CatalogActionHandler,
};
