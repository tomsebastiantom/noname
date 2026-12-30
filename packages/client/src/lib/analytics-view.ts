/**
 * The Analytics workspace's URL contract.
 *
 * Tabs, filters, the shared date window, person/session selection and page size live in one object so the
 * Events and People views share them, Back/Forward work, and a copied URL opens the same inspection.
 */
export type AnalyticsTab = "events" | "people";
export type AnalyticsRange = "all" | "24h" | "7d" | "30d";
export type AnalyticsSource = "" | "frontend" | "server";

export interface AnalyticsViewState {
  tab: AnalyticsTab;
  range: AnalyticsRange;
  eventType: string;
  eventSource: AnalyticsSource;
  query: string;
  session: string;
  pageSize: number;
  includeReplayChunks: boolean;
}

export const ANALYTICS_PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_ANALYTICS_VIEW: AnalyticsViewState = {
  tab: "events",
  range: "7d",
  eventType: "",
  eventSource: "",
  query: "",
  session: "",
  pageSize: 50,
  includeReplayChunks: false,
};

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{1,253}$/;
const USER_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

export type AnalyticsSearchKind = "empty" | "session" | "email" | "user" | "invalid";

export function classifyAnalyticsSearch(value: string): AnalyticsSearchKind {
  const trimmed = value.trim();
  if (!trimmed) return "empty";
  if (SESSION_ID_RE.test(trimmed)) return "session";
  if (trimmed.includes("@")) return EMAIL_RE.test(trimmed) ? "email" : "invalid";
  return USER_ID_RE.test(trimmed) ? "user" : "invalid";
}

function rangeFromParam(value: string | null): AnalyticsRange {
  return value === "all" || value === "24h" || value === "7d" || value === "30d"
    ? value
    : DEFAULT_ANALYTICS_VIEW.range;
}

export function parseAnalyticsView(search: string): AnalyticsViewState {
  const params = new URLSearchParams(search);
  const tab = params.get("tab") === "people" ? "people" : "events";
  const source = params.get("source");
  const pageSizeCandidate = Number(params.get("pageSize"));
  const session = params.get("session")?.trim() ?? "";
  return {
    tab,
    range: rangeFromParam(params.get("range")),
    eventType: params.get("type")?.trim() ?? "",
    eventSource: source === "frontend" || source === "server" ? source : "",
    query: params.get("q")?.trim() ?? "",
    session: SESSION_ID_RE.test(session) ? session : "",
    pageSize: (ANALYTICS_PAGE_SIZES as readonly number[]).includes(pageSizeCandidate)
      ? pageSizeCandidate
      : DEFAULT_ANALYTICS_VIEW.pageSize,
    includeReplayChunks: params.get("chunks") === "1",
  };
}

export function analyticsViewSearch(view: AnalyticsViewState): string {
  const params = new URLSearchParams();
  if (view.tab !== DEFAULT_ANALYTICS_VIEW.tab) params.set("tab", view.tab);
  if (view.range !== DEFAULT_ANALYTICS_VIEW.range) params.set("range", view.range);
  if (view.eventType) params.set("type", view.eventType);
  if (view.eventSource) params.set("source", view.eventSource);
  if (view.query) params.set("q", view.query);
  if (view.session) params.set("session", view.session);
  if (view.pageSize !== DEFAULT_ANALYTICS_VIEW.pageSize)
    params.set("pageSize", String(view.pageSize));
  if (view.includeReplayChunks) params.set("chunks", "1");
  const search = params.toString();
  return search ? `?${search}` : "";
}

/** Presets become concrete instants at load time; the API compares with a concrete previous window. */
export function analyticsRangeWindow(
  range: AnalyticsRange,
  now: Date = new Date(),
): { from?: string; to?: string } {
  if (range === "all") return {};
  const ms = range === "24h" ? 24 * 3_600_000 : range === "7d" ? 7 * 86_400_000 : 30 * 86_400_000;
  return { from: new Date(now.getTime() - ms).toISOString(), to: now.toISOString() };
}

export interface AnalyticsLoadParams {
  tab: AnalyticsTab;
  range?: AnalyticsRange;
  from?: string;
  to?: string;
  eventType?: string;
  eventSource?: "frontend" | "server";
  query?: string;
  session?: string;
  pageSize?: number;
  includeInternal?: boolean;
}

export function analyticsLoadParams(
  view: AnalyticsViewState,
  bounds: { from?: string; to?: string } = analyticsRangeWindow(view.range),
): AnalyticsLoadParams {
  return {
    tab: view.tab,
    range: view.range,
    ...(bounds.from ? { from: bounds.from } : {}),
    ...(bounds.to ? { to: bounds.to } : {}),
    ...(view.eventType ? { eventType: view.eventType } : {}),
    ...(view.eventSource ? { eventSource: view.eventSource } : {}),
    ...(view.query ? { query: view.query } : {}),
    ...(view.session ? { session: view.session } : {}),
    pageSize: view.pageSize,
    includeInternal: view.includeReplayChunks,
  };
}

/**
 * Stable identity of the Events analysis scope. Preset ranges derive their concrete window from the
 * current time, so the scope is keyed by the user-visible controls instead of those timestamps.
 */
export function analyticsEventsScopeKey(
  scope: Pick<
    AnalyticsLoadParams,
    "range" | "eventType" | "eventSource" | "pageSize" | "includeInternal"
  >,
): string {
  return JSON.stringify({
    range: scope.range ?? "7d",
    eventType: scope.eventType ?? "",
    eventSource: scope.eventSource ?? "",
    pageSize: scope.pageSize ?? 50,
    includeInternal: scope.includeInternal === true,
  });
}
