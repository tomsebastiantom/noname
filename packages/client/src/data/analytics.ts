import {
  type AnalyticsEventsQuery,
  type AnalyticsPerson,
  type AnalyticsRecentPeopleQuery,
  type AnalyticsSession,
  type AnalyticsSessionsQuery,
  type AnalyticsSummary,
  type AnalyticsSummaryQuery,
  analyticsEventSchema,
  analyticsQueryRouteTable,
  type CursorPage,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl, parseCursorPage } from "../lib/pagination";

export type { AnalyticsEventsQuery } from "@noname/contracts";

/** Client-side request input: every contract field is optional before the server applies defaults. */
export type AnalyticsEventsQueryInput = Partial<AnalyticsEventsQuery>;

export type AnalyticsEventRow = import("@noname/contracts").AnalyticsEvent;

export type AnalyticsAggregationRow = import("@noname/contracts").AggregationResult;
export type { AnalyticsPerson };

export type AnalyticsGroupBy =
  | "eventType"
  | "sessionId"
  | "schemaId"
  | "variantId"
  | "audienceKey"
  | "audienceDefinitionVersion"
  | "bindingId"
  | "bindingVersion"
  | "decisionId"
  | "pageKey"
  | "locale";

export type AnalyticsEventsPage = CursorPage<AnalyticsEventRow>;
export type AnalyticsSessionsPage = {
  items: AnalyticsSession[];
  nextCursor: string | null;
  person: AnalyticsPerson | null;
};

const EVENT_FILTER_KEYS = [
  "eventType",
  "eventSource",
  "from",
  "to",
  "sessionId",
  "schemaId",
  "variantId",
  "audienceKey",
  "audienceDefinitionVersion",
  "bindingId",
  "bindingVersion",
  "decisionId",
  "pageKey",
  "locale",
  "includeInternal",
] as const;

function eventFilterParams(
  query: AnalyticsEventsQueryInput,
): Record<string, string | boolean | undefined> {
  return Object.fromEntries(EVENT_FILTER_KEYS.map((key) => [key, query[key]])) as Record<
    string,
    string | boolean | undefined
  >;
}

/** Shared `limit`/`cursor` URL builder with the event filters preserved. */
export function analyticsEventsPageUrl(query: AnalyticsEventsQueryInput = {}): string {
  return buildPageUrl(
    analyticsQueryRouteTable.events.path,
    { limit: query.limit, cursor: query.cursor },
    {
      ...eventFilterParams(query),
      order: query.order,
    },
  );
}

/** One events page, parsed by the shared strict cursor-page helper. */
export async function fetchAnalyticsEvents(
  query: AnalyticsEventsQueryInput = {},
  options: { signal?: AbortSignal } = {},
): Promise<AnalyticsEventsPage> {
  return apiFetchDataParsed(
    analyticsEventsPageUrl(query),
    { parse: (value) => parseCursorPage(analyticsEventSchema, value) },
    options.signal ? { signal: options.signal } : {},
  );
}

export async function fetchAnalyticsAggregations(
  groupBy: AnalyticsGroupBy = "eventType",
  limit = 50,
  query: AnalyticsEventsQueryInput = {},
): Promise<AnalyticsAggregationRow[]> {
  return apiFetchDataParsed(
    buildPageUrl(
      analyticsQueryRouteTable.aggregations.path,
      { limit },
      { ...eventFilterParams(query), groupBy },
    ),
    analyticsQueryRouteTable.aggregations.response,
  );
}

/** The filtered overview: totals, time buckets and the previous-period comparison. */
export async function fetchAnalyticsSummary(
  query: AnalyticsSummaryQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<AnalyticsSummary> {
  const filterQuery = query as AnalyticsEventsQueryInput;
  return apiFetchDataParsed(
    buildPageUrl(analyticsQueryRouteTable.summary.path, {}, eventFilterParams(filterQuery)),
    analyticsQueryRouteTable.summary.response,
    options.signal ? { signal: options.signal } : {},
  );
}

export type AnalyticsSessionsQueryInput = Partial<AnalyticsSessionsQuery>;

export function analyticsSessionsPageUrl(query: AnalyticsSessionsQueryInput = {}): string {
  return buildPageUrl(
    analyticsQueryRouteTable.sessions.path,
    { limit: query.limit, cursor: query.cursor },
    {
      user: query.user,
      sessionId: query.sessionId,
      from: query.from,
      to: query.to,
    },
  );
}

export async function fetchAnalyticsSessions(
  query: AnalyticsSessionsQueryInput = {},
  options: { signal?: AbortSignal } = {},
): Promise<AnalyticsSessionsPage> {
  return apiFetchDataParsed(
    analyticsSessionsPageUrl(query),
    analyticsQueryRouteTable.sessions.response,
    options.signal ? { signal: options.signal } : {},
  );
}

export async function fetchRecentAnalyticsPeople(
  query: AnalyticsRecentPeopleQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<AnalyticsPerson[]> {
  const response = await apiFetchDataParsed(
    buildPageUrl(
      analyticsQueryRouteTable.recentPeople.path,
      {},
      { from: query.from, to: query.to },
    ),
    analyticsQueryRouteTable.recentPeople.response,
    options.signal ? { signal: options.signal } : {},
  );
  return response.items;
}
