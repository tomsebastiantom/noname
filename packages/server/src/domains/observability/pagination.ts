import { OBSERVABILITY_SESSION_ID_RE } from "@noname/contracts";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

export type ErrorIssueCursorPosition = readonly [lastSeen: string, issueId: string];

export const OBSERVABILITY_ERROR_ISSUES_CURSOR_KIND = "observability.errorIssues";
const ERROR_ISSUES_SORT = "lastSeen:desc,issueId:asc";

function isoOrNull(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** Fingerprint of every issue-list filter and the fixed total order; never limit/cursor. */
export function errorIssuesFingerprint(filters: {
  orgId?: string | null;
  from?: Date | null;
  to?: Date | null;
  q?: string | null;
  type?: string | null;
  route?: string | null;
  status?: string | null;
  release?: string | null;
  service?: string | null;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId ?? null,
      from: isoOrNull(filters.from ?? undefined),
      to: isoOrNull(filters.to ?? undefined),
      q: filters.q ?? null,
      type: filters.type ?? null,
      route: filters.route ?? null,
      status: filters.status ?? null,
      release: filters.release ?? null,
      service: filters.service ?? null,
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

export function observabilityCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

export function lazyObservabilityCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}

export const OBSERVABILITY_SESSIONS_CURSOR_KIND = "observability.sessions";
export const OBSERVABILITY_SESSION_TIMELINE_CURSOR_KIND = "observability.sessionTimeline";
export const OBSERVABILITY_SESSION_ERRORS_CURSOR_KIND = "observability.sessionErrors";
export const OBSERVABILITY_REQUESTS_CURSOR_KIND = "observability.requests";

function cursorTimestamp(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function sessionsFingerprint(filters: {
  orgId: string;
  from: Date;
  to: Date;
  q?: string | null;
  sessionId?: string | null;
  userIds?: readonly string[] | null;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId,
      from: cursorTimestamp(filters.from),
      to: cursorTimestamp(filters.to),
      q: filters.q ?? null,
      sessionId: filters.sessionId ?? null,
      userIds: filters.userIds ? [...filters.userIds] : null,
    },
    sort: "lastActivity:desc,sessionId:desc",
  });
}

export type SessionCursorKey = readonly [lastActivity: string, sessionId: string];

export function assertSessionCursorKey(raw: readonly unknown[]): SessionCursorKey {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    !OBSERVABILITY_SESSION_ID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function sessionTimelineFingerprint(filters: {
  orgId: string;
  sessionId: string;
  from: Date;
  to: Date;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId,
      sessionId: filters.sessionId,
      from: cursorTimestamp(filters.from),
      to: cursorTimestamp(filters.to),
    },
    sort: "timestamp:asc,kind:asc,id:asc",
  });
}

export type TimelineCursorKey = readonly [timestamp: string, kindRank: number, id: string];

export const TIMELINE_KIND_RANKS = { event: 0, error: 1, request: 2 } as const;
export type TimelineKind = keyof typeof TIMELINE_KIND_RANKS;

export function assertTimelineCursorKey(raw: readonly unknown[]): TimelineCursorKey {
  if (
    raw.length !== 3 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "number" ||
    !Number.isInteger(raw[1]) ||
    raw[1] < 0 ||
    raw[1] > 2 ||
    typeof raw[2] !== "string" ||
    raw[2].length === 0 ||
    raw[2].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1], raw[2]] as const;
}

export function sessionErrorsFingerprint(filters: {
  orgId: string;
  sessionId: string;
  from: Date;
  to: Date;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId,
      sessionId: filters.sessionId,
      from: cursorTimestamp(filters.from),
      to: cursorTimestamp(filters.to),
    },
    sort: "timestamp:desc,occurrenceId:desc",
  });
}

export type SessionErrorCursorKey = readonly [timestamp: string, occurrenceId: string];

export function assertSessionErrorCursorKey(raw: readonly unknown[]): SessionErrorCursorKey {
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

export type RequestCursorKey = readonly [startTime: string, traceId: string];

export function assertRequestCursorKey(raw: readonly unknown[]): RequestCursorKey {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    !/^[0-9a-f]{32}$/.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function requestsFingerprint(filters: {
  orgId: string;
  sessionId?: string | null;
  from: Date;
  to: Date;
  outcome?: string | null;
  route?: string | null;
  minDurationMs?: number | null;
  maxDurationMs?: number | null;
  traceId?: string | null;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId,
      sessionId: filters.sessionId ?? null,
      from: cursorTimestamp(filters.from),
      to: cursorTimestamp(filters.to),
      outcome: filters.outcome ?? null,
      route: filters.route ?? null,
      minDurationMs: filters.minDurationMs ?? null,
      maxDurationMs: filters.maxDurationMs ?? null,
      traceId: filters.traceId ?? null,
    },
    sort: "startTime:desc,traceId:desc",
  });
}
