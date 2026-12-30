import {
  MAX_PAGE_CURSOR_LENGTH,
  OBSERVABILITY_SESSION_ID_RE,
  TRACE_ID_RE,
} from "@noname/contracts";
import type { RequestListFilters } from "../../../data/requests";
import { type AppLocation, appLocationHref } from "../../../platform/app-navigation";
import { appQueryValue, withAppQuery } from "../../../platform/app-url-state";

export type RequestRange = "1h" | "24h" | "7d" | "30d";
export type RequestOutcomeFilter = "" | "ok" | "error" | "rejected";

export const EMPTY_REQUEST_RANGE: RequestRange = "24h";
export const REQUEST_RANGES: readonly RequestRange[] = ["1h", "24h", "7d", "30d"];
export const REQUEST_OUTCOMES: readonly RequestOutcomeFilter[] = ["", "ok", "error", "rejected"];

export type RequestsView = {
  range: RequestRange;
  /** Concrete window in the URL; null until the page writes its anchor window. */
  from: string | null;
  to: string | null;
  outcome: RequestOutcomeFilter;
  route: string;
  minDurationMs: string;
  maxDurationMs: string;
  traceId: string;
  sessionId: string | null;
  cursor: string | null;
  /** Selected trace id (the detail view), independent of the list cursor. */
  trace: string | null;
};

export const EMPTY_REQUESTS_VIEW: RequestsView = {
  range: EMPTY_REQUEST_RANGE,
  from: null,
  to: null,
  outcome: "",
  route: "",
  minDurationMs: "",
  maxDurationMs: "",
  traceId: "",
  sessionId: null,
  cursor: null,
  trace: null,
};

export function isRequestRange(value: string): value is RequestRange {
  return REQUEST_RANGES.includes(value as RequestRange);
}

export function isRequestOutcomeFilter(value: string): value is RequestOutcomeFilter {
  return REQUEST_OUTCOMES.includes(value as RequestOutcomeFilter);
}

function canonicalInstant(raw: string | null): string | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function cursor(raw: string | null): string | null {
  const value = raw?.trim() ?? "";
  return value && value.length <= MAX_PAGE_CURSOR_LENGTH ? value : null;
}

function text(raw: string | null, maxLength = 160): string {
  return (raw ?? "").trim().slice(0, maxLength);
}

function duration(raw: string | null): string {
  const value = (raw ?? "").trim();
  return /^\d{1,9}$/.test(value) ? value : "";
}

export function parseRequestsView(location: AppLocation): RequestsView {
  const rawRange = appQueryValue(location, "range") ?? "";
  const rawOutcome = appQueryValue(location, "outcome") ?? "";
  const rawTrace = (appQueryValue(location, "trace") ?? "").trim().toLowerCase();
  const rawTraceId = (appQueryValue(location, "traceId") ?? "").trim().toLowerCase();
  const rawSession = (appQueryValue(location, "sessionId") ?? "").trim();
  return {
    range: isRequestRange(rawRange) ? rawRange : EMPTY_REQUEST_RANGE,
    from: canonicalInstant(appQueryValue(location, "from")),
    to: canonicalInstant(appQueryValue(location, "to")),
    outcome: isRequestOutcomeFilter(rawOutcome) ? rawOutcome : "",
    route: text(appQueryValue(location, "route")),
    minDurationMs: duration(appQueryValue(location, "minDurationMs")),
    maxDurationMs: duration(appQueryValue(location, "maxDurationMs")),
    traceId: TRACE_ID_RE.test(rawTraceId) ? rawTraceId : "",
    sessionId: OBSERVABILITY_SESSION_ID_RE.test(rawSession) ? rawSession.toLowerCase() : null,
    cursor: cursor(appQueryValue(location, "cursor")),
    trace: TRACE_ID_RE.test(rawTrace) ? rawTrace : null,
  };
}

/** Write the whole Requests view while preserving unrelated query keys and the hash. */
export function requestsViewHref(view: RequestsView, location: AppLocation): string {
  return appLocationHref(
    withAppQuery(location, {
      range: view.range === EMPTY_REQUEST_RANGE ? null : view.range,
      from: view.from,
      to: view.to,
      outcome: view.outcome || null,
      route: view.route.trim() || null,
      minDurationMs: view.minDurationMs.trim() || null,
      maxDurationMs: view.maxDurationMs.trim() || null,
      traceId: view.traceId.trim() || null,
      sessionId: view.sessionId,
      cursor: view.cursor,
      trace: view.trace,
    }),
  );
}

export function requestRangeWindow(
  range: RequestRange,
  now: Date = new Date(),
): { from: string; to: string } {
  const spanMs =
    range === "1h"
      ? 60 * 60 * 1000
      : range === "24h"
        ? 24 * 60 * 60 * 1000
        : range === "7d"
          ? 7 * 24 * 60 * 60 * 1000
          : 30 * 24 * 60 * 60 * 1000;
  return {
    from: new Date(now.getTime() - spanMs).toISOString(),
    to: now.toISOString(),
  };
}

export function requestsViewWindow(
  view: Pick<RequestsView, "range" | "from" | "to">,
  anchor: Date,
): { from: string; to: string } {
  if (view.from && view.to) return { from: view.from, to: view.to };
  return requestRangeWindow(view.range, anchor);
}

export function parseDurationInput(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^\d{1,9}$/.test(trimmed)) return undefined;
  return Number(trimmed);
}

/** The typed list filters for a view; absent/blank fields are omitted. */
export function requestsListFilters(
  view: RequestsView,
  window: { from: string; to: string },
): RequestListFilters {
  const minDurationMs = parseDurationInput(view.minDurationMs);
  const maxDurationMs = parseDurationInput(view.maxDurationMs);
  return {
    from: window.from,
    to: window.to,
    ...(view.outcome ? { outcome: view.outcome } : {}),
    ...(view.route.trim() ? { route: view.route.trim() } : {}),
    ...(minDurationMs !== undefined ? { minDurationMs } : {}),
    ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
    ...(view.traceId ? { traceId: view.traceId } : {}),
    ...(view.sessionId ? { sessionId: view.sessionId } : {}),
  };
}
