import {
  analyticsEventSchema,
  analyticsQueryRouteTable,
  type CursorPage,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl, parseCursorPage } from "../lib/pagination";

export type AnalyticsEventRow = import("@noname/contracts").AnalyticsEvent;

export type AnalyticsAggregationRow = import("@noname/contracts").AggregationResult;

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

export interface AnalyticsEventQueryFilters {
  eventType?: string;
  eventSource?: "server" | "frontend";
  from?: string;
  to?: string;
  sessionId?: string;
  schemaId?: string;
  variantId?: string;
  audienceKey?: string;
  audienceDefinitionVersion?: number;
  bindingId?: string;
  bindingVersion?: number;
  decisionId?: string;
  pageKey?: string;
  locale?: string;
}

export interface AnalyticsEventsQuery extends AnalyticsEventQueryFilters {
  limit?: number;
  cursor?: string | null;
}

export type AnalyticsEventsPage = CursorPage<AnalyticsEventRow>;

/** Shared `limit`/`cursor` URL builder with the event filters preserved. */
export function analyticsEventsPageUrl(query: AnalyticsEventsQuery = {}): string {
  return buildPageUrl(
    analyticsQueryRouteTable.events.path,
    { limit: query.limit, cursor: query.cursor },
    {
      eventType: query.eventType,
      eventSource: query.eventSource,
      from: query.from,
      to: query.to,
      sessionId: query.sessionId,
      schemaId: query.schemaId,
      variantId: query.variantId,
      audienceKey: query.audienceKey,
      audienceDefinitionVersion: query.audienceDefinitionVersion,
      bindingId: query.bindingId,
      bindingVersion: query.bindingVersion,
      decisionId: query.decisionId,
      pageKey: query.pageKey,
      locale: query.locale,
    },
  );
}

/** One events page, parsed by the shared strict cursor-page helper. */
export async function fetchAnalyticsEvents(
  query: AnalyticsEventsQuery = {},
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
): Promise<AnalyticsAggregationRow[]> {
  const params = new URLSearchParams({ groupBy, limit: String(limit) });
  return apiFetchDataParsed(
    `${analyticsQueryRouteTable.aggregations.path}?${params}`,
    analyticsQueryRouteTable.aggregations.response,
  );
}
