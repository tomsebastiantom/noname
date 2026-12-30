import {
  MAX_PAGE_CURSOR_LENGTH,
  OBSERVABILITY_SESSION_ID_RE,
  TRACE_ID_RE,
} from "@noname/contracts";
import { type AppLocation, appLocationHref } from "../../../platform/app-navigation";
import { appQueryValue, withAppQuery } from "../../../platform/app-url-state";

export type SessionRange = "1h" | "24h" | "7d" | "30d";
export type SessionTab = "timeline" | "replay" | "errors" | "requests" | "retention";
export type SessionOutcomeFilter = "" | "ok" | "error" | "rejected";

export const EMPTY_SESSION_RANGE: SessionRange = "24h";
export const SESSION_RANGES: readonly SessionRange[] = ["1h", "24h", "7d", "30d"];
export const SESSION_TABS: readonly SessionTab[] = [
  "timeline",
  "replay",
  "errors",
  "requests",
  "retention",
];
export const SESSION_OUTCOMES: readonly SessionOutcomeFilter[] = ["", "ok", "error", "rejected"];

export type SessionsView = {
  range: SessionRange;
  /** Concrete window in the URL; null until the page writes its anchor window. */
  from: string | null;
  to: string | null;
  q: string;
  session: string | null;
  tab: SessionTab;
  /** Replay seek timestamp (epoch ms) from a timeline jump. */
  at: number | null;
  cursor: string | null;
  timelineCursor: string | null;
  errorsCursor: string | null;
  requestsCursor: string | null;
  outcome: SessionOutcomeFilter;
  route: string;
  minDurationMs: string;
  maxDurationMs: string;
  traceId: string;
};

export const EMPTY_SESSIONS_VIEW: SessionsView = {
  range: EMPTY_SESSION_RANGE,
  from: null,
  to: null,
  q: "",
  session: null,
  tab: "timeline",
  at: null,
  cursor: null,
  timelineCursor: null,
  errorsCursor: null,
  requestsCursor: null,
  outcome: "",
  route: "",
  minDurationMs: "",
  maxDurationMs: "",
  traceId: "",
};

export function isSessionRange(value: string): value is SessionRange {
  return SESSION_RANGES.includes(value as SessionRange);
}

export function isSessionTab(value: string): value is SessionTab {
  return SESSION_TABS.includes(value as SessionTab);
}

export function isSessionOutcomeFilter(value: string): value is SessionOutcomeFilter {
  return SESSION_OUTCOMES.includes(value as SessionOutcomeFilter);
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

export function parseSessionsView(location: AppLocation): SessionsView {
  const rawRange = appQueryValue(location, "range") ?? "";
  const rawTab = appQueryValue(location, "tab") ?? "";
  const rawSession = appQueryValue(location, "session") ?? "";
  const session = OBSERVABILITY_SESSION_ID_RE.test(rawSession.trim())
    ? rawSession.trim().toLowerCase()
    : null;
  const rawAt = appQueryValue(location, "at") ?? "";
  const atValue = /^\d{1,16}$/.test(rawAt) ? Number(rawAt) : Number.NaN;
  const rawOutcome = appQueryValue(location, "outcome") ?? "";
  const rawTraceId = (appQueryValue(location, "traceId") ?? "").trim().toLowerCase();
  return {
    range: isSessionRange(rawRange) ? rawRange : EMPTY_SESSION_RANGE,
    from: canonicalInstant(appQueryValue(location, "from")),
    to: canonicalInstant(appQueryValue(location, "to")),
    q: text(appQueryValue(location, "q")),
    session,
    tab: isSessionTab(rawTab) ? rawTab : "timeline",
    at: Number.isFinite(atValue) && atValue >= 0 ? atValue : null,
    cursor: cursor(appQueryValue(location, "cursor")),
    timelineCursor: cursor(appQueryValue(location, "timelineCursor")),
    errorsCursor: cursor(appQueryValue(location, "errorsCursor")),
    requestsCursor: cursor(appQueryValue(location, "requestsCursor")),
    outcome: isSessionOutcomeFilter(rawOutcome) ? rawOutcome : "",
    route: text(appQueryValue(location, "route")),
    minDurationMs: duration(appQueryValue(location, "minDurationMs")),
    maxDurationMs: duration(appQueryValue(location, "maxDurationMs")),
    traceId: TRACE_ID_RE.test(rawTraceId) ? rawTraceId : "",
  };
}

/** Write the whole Sessions view while preserving unrelated query keys and the hash. */
export function sessionsViewHref(view: SessionsView, location: AppLocation): string {
  return appLocationHref(
    withAppQuery(location, {
      range: view.range === EMPTY_SESSION_RANGE ? null : view.range,
      from: view.from,
      to: view.to,
      q: view.q.trim() || null,
      session: view.session,
      tab: view.tab === "timeline" ? null : view.tab,
      at: view.at === null ? null : String(view.at),
      cursor: view.cursor,
      timelineCursor: view.timelineCursor,
      errorsCursor: view.errorsCursor,
      requestsCursor: view.requestsCursor,
      outcome: view.outcome || null,
      route: view.route.trim() || null,
      minDurationMs: view.minDurationMs.trim() || null,
      maxDurationMs: view.maxDurationMs.trim() || null,
      traceId: view.traceId.trim() || null,
    }),
  );
}

export function sessionRangeWindow(
  range: SessionRange,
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

/** Concrete window for the view: the URL's from/to, or the range anchored at `anchor`. */
export function sessionsViewWindow(
  view: Pick<SessionsView, "range" | "from" | "to">,
  anchor: Date,
): { from: string; to: string } {
  if (view.from && view.to) return { from: view.from, to: view.to };
  return sessionRangeWindow(view.range, anchor);
}

export function parseDurationInput(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^\d{1,9}$/.test(trimmed)) return undefined;
  return Number(trimmed);
}
