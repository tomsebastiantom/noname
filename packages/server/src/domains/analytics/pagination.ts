import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";
import type { EventQueryFilters, ReplayUserFilter } from "./ports";

/**
 * Cursor bindings and decoded-position validation for the analytics collections.
 *
 * The shared kernel owns the encrypted codec, kind/fingerprint binding and page builder. This
 * module owns only the meaning of a position for each endpoint's ordered query:
 * - events: `timestamp DESC, event_id DESC` (ClickHouse DateTime64(3), UUID tie-breaker);
 * - replay sessions: `max(timestamp) DESC, sessionId DESC` over replay chunk events.
 */
export type AnalyticsEventCursorPosition = readonly [lastTimestamp: string, eventId: string];
export type ReplaySessionCursorPosition = readonly [lastTimestamp: string, sessionId: string];
export type AnalyticsSessionCursorPosition = readonly [lastTimestamp: string, sessionId: string];
export type ErrorIssueCursorPosition = readonly [lastSeen: string, issueId: string];

export const ANALYTICS_EVENTS_CURSOR_KIND = "analytics.events";
export const ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND = "analytics.replay.sessions";
export const ANALYTICS_SESSIONS_CURSOR_KIND = "analytics.people.sessions";
export const ANALYTICS_ERROR_ISSUES_CURSOR_KIND = "analytics.errorIssues";

const EVENTS_SORT_DESC = "timestamp:desc,eventId:desc";
const EVENTS_SORT_ASC = "timestamp:asc,eventId:asc";
const REPLAY_SESSIONS_SORT = "lastTimestamp:desc,sessionId:desc";
const ANALYTICS_SESSIONS_SORT = "lastTimestamp:desc,sessionId:desc";
const ERROR_ISSUES_SORT = "lastSeen:desc,issueId:asc";

function isoOrNull(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** Fingerprint of every event filter (and the fixed total order); never includes limit/cursor. */
export function analyticsEventsFingerprint(
  filters: Omit<EventQueryFilters, "limit" | "cursor">,
): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId ?? null,
      eventType: filters.eventType ?? null,
      eventSource: filters.eventSource ?? null,
      excludeEventTypes: filters.excludeEventTypes ?? null,
      from: isoOrNull(filters.from),
      to: isoOrNull(filters.to),
      sessionId: filters.sessionId ?? null,
      sessionIds: filters.sessionIds ?? null,
      traceId: filters.traceId ?? null,
      issueFingerprint: filters.issueFingerprint ?? null,
      schemaId: filters.schemaId ?? null,
      variantId: filters.variantId ?? null,
      audienceKey: filters.audienceKey ?? null,
      audienceDefinitionVersion: filters.audienceDefinitionVersion ?? null,
      bindingId: filters.bindingId ?? null,
      bindingVersion: filters.bindingVersion ?? null,
      decisionId: filters.decisionId ?? null,
      pageKey: filters.pageKey ?? null,
      locale: filters.locale ?? null,
    },
    sort: filters.order === "asc" ? EVENTS_SORT_ASC : EVENTS_SORT_DESC,
  });
}

/** Fingerprint of the replay page's user/date filters and its last-activity ordering. */
export function replaySessionsFingerprint(filters: {
  userFilter?: ReplayUserFilter | null;
  from?: Date | null;
  to?: Date | null;
}): string {
  const user = filters.userFilter ?? null;
  return pageCursorFingerprint({
    filters: {
      userId: user?.userId ?? null,
      userEmail: user?.userEmail ?? null,
      from: isoOrNull(filters.from ?? undefined),
      to: isoOrNull(filters.to ?? undefined),
    },
    sort: REPLAY_SESSIONS_SORT,
  });
}

/** Fingerprint of the people session page: identity/session scope, dates, and last-activity ordering. */
export function analyticsSessionsFingerprint(filters: {
  userId?: string | null;
  /** The raw person search, so an email keeps the same binding before and after directory resolution. */
  user?: string | null;
  sessionId?: string | null;
  from?: Date | null;
  to?: Date | null;
}): string {
  return pageCursorFingerprint({
    filters: {
      userId: filters.userId ?? null,
      user: filters.user ?? null,
      sessionId: filters.sessionId ?? null,
      from: isoOrNull(filters.from ?? undefined),
      to: isoOrNull(filters.to ?? undefined),
    },
    sort: ANALYTICS_SESSIONS_SORT,
  });
}

/** Fingerprint of the grouped-error filters; cursor position is lastSeen/issueId, not limit. */
export function errorIssuesFingerprint(filters: {
  orgId?: string | null;
  from?: Date | null;
  to?: Date | null;
  q?: string | null;
  type?: string | null;
  route?: string | null;
  issueFingerprint?: string | null;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId ?? null,
      from: isoOrNull(filters.from ?? undefined),
      to: isoOrNull(filters.to ?? undefined),
      q: filters.q ?? null,
      type: filters.type ?? null,
      route: filters.route ?? null,
      issueFingerprint: filters.issueFingerprint ?? null,
    },
    sort: ERROR_ISSUES_SORT,
  });
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function isCursorTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" && TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value))
  );
}

export function assertAnalyticsEventCursorPosition(
  raw: readonly unknown[],
): AnalyticsEventCursorPosition {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertReplaySessionCursorPosition(
  raw: readonly unknown[],
): ReplaySessionCursorPosition {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertAnalyticsSessionCursorPosition(
  raw: readonly unknown[],
): AnalyticsSessionCursorPosition {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertErrorIssueCursorPosition(raw: readonly unknown[]): ErrorIssueCursorPosition {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/**
 * Fresh env-configured deployment codec for analytics cursors. Missing/invalid
 * `PAGINATION_CURSOR_KEYS` throws when a cursor is actually encoded or decoded.
 */
export function analyticsCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

/**
 * Per-consumer lazy codec: resolve the deployment codec only when a token is present (decode) or
 * a continuation exists (encode), so a first/final page without cursors needs no key material.
 */
export function lazyAnalyticsCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
