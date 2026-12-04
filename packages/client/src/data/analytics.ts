import { analyticsQueryRouteTable } from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";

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

export async function fetchAnalyticsEvents(
  limit = 50,
  filters: AnalyticsEventQueryFilters = {},
): Promise<AnalyticsEventRow[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  // The table owns the path; the schema owns the payload (CON-01).
  return apiFetchDataParsed(
    `${analyticsQueryRouteTable.events.path}?${params}`,
    analyticsQueryRouteTable.events.response,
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
