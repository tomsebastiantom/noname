import {
  type ErrorOccurrence,
  REQUEST_TRACE_SPAN_CAP,
  type RequestOutcome,
  type RequestSpan,
  type RequestTraceDetail,
  type RequestTraceSummary,
  type SessionDetail,
  type SessionReplay,
  type SessionSummary,
  type SessionTimelineEntry,
  OBSERVABILITY_SESSION_ID_RE,
} from "@noname/contracts";
import type { UserIdentityResolver } from "../../kernel/auth/user-identity";
import {
  type CursorCodec,
  type CursorPosition,
  type CursorValue,
  type DirectedCursorPosition,
  fetchCursorPageWithPrevious,
  type PageWithPrevious,
  splitDirectedCursorPosition,
} from "../../kernel/http/pagination";
import { defaultRetentionPolicy, type ReplayRetentionPolicy } from "../analytics/replay-retention";
import {
  OBSERVABILITY_REQUESTS_CURSOR_KIND,
  OBSERVABILITY_SESSIONS_CURSOR_KIND,
  OBSERVABILITY_SESSION_ERRORS_CURSOR_KIND,
  OBSERVABILITY_SESSION_TIMELINE_CURSOR_KIND,
  TIMELINE_KIND_RANKS,
  assertRequestCursorKey,
  assertSessionCursorKey,
  assertSessionErrorCursorKey,
  assertTimelineCursorKey,
  lazyObservabilityCursorCodec,
  requestsFingerprint,
  sessionErrorsFingerprint,
  sessionTimelineFingerprint,
  sessionsFingerprint,
  type RequestCursorKey,
  type SessionCursorKey,
  type SessionErrorCursorKey,
  type TimelineCursorKey,
} from "./pagination";
import {
  type RequestSummaryRow,
  type SessionAggregateRow,
  type ObservabilityAccess,
  type ObservabilityReadStore,
  type ObservabilityWindow,
  type StoredSpanRow,
  type TimelineStoreRow,
} from "./read-ports";
import { layoutSpanTree, safeSpanAttributes, summarizeTraceSpans } from "./request-trace";
import { occurrenceDto } from "./service";
import type { ErrorOccurrenceRecord } from "./ports";

const USER_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const DAY_MS = 86_400_000;

export type SessionSearchFilters = {
  from: Date;
  to: Date;
  q?: string;
};

export type SessionListPage = {
  limit: number;
  position: CursorPosition | null;
};

export type RequestSearchFilters = {
  from: Date;
  to: Date;
  outcome?: RequestOutcome;
  route?: string;
  minDurationMs?: number;
  maxDurationMs?: number;
  traceId?: string;
  sessionId?: string;
};

export type SessionRequestFilters = Omit<RequestSearchFilters, "sessionId">;

export interface ObservabilityReadService {
  listSessions(
    orgId: string,
    filters: SessionSearchFilters,
    page: SessionListPage,
    access: ObservabilityAccess,
  ): Promise<PageWithPrevious<SessionSummary>>;
  getSession(
    orgId: string,
    sessionId: string,
    window: ObservabilityWindow,
    access: ObservabilityAccess,
  ): Promise<SessionDetail | null>;
  getSessionTimeline(
    orgId: string,
    sessionId: string,
    window: ObservabilityWindow,
    page: { limit: number; position: CursorPosition | null },
    access: ObservabilityAccess,
  ): Promise<PageWithPrevious<SessionTimelineEntry> | null>;
  getSessionErrors(
    orgId: string,
    sessionId: string,
    window: ObservabilityWindow,
    page: { limit: number; position: CursorPosition | null },
    access: ObservabilityAccess,
  ): Promise<PageWithPrevious<ErrorOccurrence> | null>;
  listRequests(
    orgId: string,
    filters: RequestSearchFilters,
    page: { limit: number; position: CursorPosition | null },
    access: ObservabilityAccess,
  ): Promise<PageWithPrevious<RequestTraceSummary> | null>;
  getRequestTrace(
    orgId: string,
    traceId: string,
    window: { from?: Date; to?: Date } | undefined,
    access: ObservabilityAccess,
  ): Promise<RequestTraceDetail | null>;
}

function directedPosition<TKey extends readonly CursorValue[]>(
  raw: CursorPosition | null,
  validate: (rest: readonly unknown[]) => TKey,
): DirectedCursorPosition<TKey> | null {
  if (raw === null) return null;
  const { direction, key } = splitDirectedCursorPosition(raw);
  return [direction, ...validate(key)] as DirectedCursorPosition<TKey>;
}

function sessionPosition(raw: CursorPosition | null) {
  return directedPosition<SessionCursorKey>(raw, assertSessionCursorKey);
}
function timelinePosition(raw: CursorPosition | null) {
  return directedPosition<TimelineCursorKey>(raw, assertTimelineCursorKey);
}
function sessionErrorPosition(raw: CursorPosition | null) {
  return directedPosition<SessionErrorCursorKey>(raw, assertSessionErrorCursorKey);
}
function requestPosition(raw: CursorPosition | null) {
  return directedPosition<RequestCursorKey>(raw, assertRequestCursorKey);
}

function normalizeSessionId(sessionId: string): string {
  return sessionId.toLowerCase();
}

type ResolvedSessionSearch =
  { empty: true } | { empty: false; sessionId: string | null; userIds: string[] | null };

async function resolveSessionSearch(
  identity: Pick<UserIdentityResolver, "findIdByEmail">,
  orgId: string,
  q: string | undefined,
): Promise<ResolvedSessionSearch> {
  const trimmed = q?.trim() ?? "";
  if (!trimmed) return { empty: false, sessionId: null, userIds: null };
  if (OBSERVABILITY_SESSION_ID_RE.test(trimmed)) {
    return { empty: false, sessionId: normalizeSessionId(trimmed), userIds: null };
  }
  if (trimmed.includes("@")) {
    const resolved = await identity.findIdByEmail(orgId, trimmed.toLowerCase());
    if (!resolved) return { empty: true };
    return { empty: false, sessionId: null, userIds: [resolved] };
  }
  if (USER_ID_RE.test(trimmed)) {
    return { empty: false, sessionId: null, userIds: [trimmed] };
  }
  return { empty: true };
}

function sessionSummaryDto(
  row: SessionAggregateRow,
  profile: { email: string | null; displayName: string | null } | null,
  access: ObservabilityAccess,
  hasRecording: boolean | undefined,
): SessionSummary {
  const durationMs = Math.max(0, row.lastTimestamp.getTime() - row.firstTimestamp.getTime());
  return {
    sessionId: row.sessionId,
    userId: row.userId,
    userEmail: row.userId ? (profile?.email ?? null) : null,
    userDisplayName: row.userId ? (profile?.displayName ?? null) : null,
    firstTimestamp: row.firstTimestamp.toISOString(),
    lastTimestamp: row.lastTimestamp.toISOString(),
    durationMs,
    ...(access.analytics
      ? { eventCount: row.eventCount, pageCount: row.pageCount, errorCount: row.errorCount }
      : {}),
    ...(access.traces ? { requestCount: row.requestCount } : {}),
    ...(access.replay ? { hasRecording: hasRecording ?? false } : {}),
  };
}

function timelineDto(row: TimelineStoreRow, includeTraceIds: boolean): SessionTimelineEntry {
  switch (row.kind) {
    case "event":
      return {
        kind: "event",
        id: row.id,
        timestamp: row.timestamp.toISOString(),
        eventType: row.eventType,
        pageKey: row.pageKey,
      };
    case "error":
      return {
        kind: "error",
        id: row.id,
        timestamp: row.timestamp.toISOString(),
        issueId: row.issueId,
        type: row.type,
        message: row.message,
        service: row.service,
        route: row.route,
        httpStatus: row.httpStatus,
        traceId: includeTraceIds ? row.traceId : null,
      };
    case "request":
      return {
        kind: "request",
        id: row.id,
        timestamp: row.timestamp.toISOString(),
        traceId: row.traceId,
        rootName: row.rootName,
        rootService: row.rootService,
        route: row.route,
        outcome: row.outcome,
        durationMs: row.durationMs,
        spanCount: row.spanCount,
      };
  }
}

function requestSummaryDto(row: RequestSummaryRow, allowCorrelation: boolean): RequestTraceSummary {
  return {
    traceId: row.traceId,
    rootSpanId: row.rootSpanId,
    rootName: row.rootName,
    rootService: row.rootService,
    route: row.route,
    outcome: row.outcome,
    status: row.status,
    startTime: row.startTime.toISOString(),
    durationMs: Math.max(0, row.durationMs),
    spanCount: row.spanCount,
    sessionId: allowCorrelation ? row.sessionId : null,
    userId: allowCorrelation ? row.userId : null,
    requestId: row.requestId,
  };
}

function spanDto(
  span: StoredSpanRow,
  layout: { parentSpanId: string | null; depth: number; startOffsetMs: number },
  allowCorrelation: boolean,
): RequestSpan {
  const attributes = safeSpanAttributes(span.attributes);
  if (!allowCorrelation) {
    delete attributes["session.id"];
    delete attributes["user.id"];
  }
  return {
    spanId: span.spanId,
    parentSpanId: layout.parentSpanId,
    depth: layout.depth,
    startOffsetMs: layout.startOffsetMs,
    durationMs: Math.max(0, span.durationMs),
    service: span.service,
    kind: span.kind,
    name: span.name,
    status: span.status,
    outcome: span.outcome,
    route: span.route,
    requestId: span.requestId,
    sessionId: allowCorrelation ? span.sessionId : null,
    attributes,
  };
}

function replayDto(
  chunks: Array<{
    eventId: string;
    timestamp: Date;
    storageKey: string | null;
    bytes: number | null;
  }>,
  retention: ReplayRetentionPolicy,
  now: Date,
): SessionReplay {
  const cutoff = now.getTime() - retention.retentionDays * DAY_MS;
  const mapped = chunks
    .map((chunk) => ({
      eventId: chunk.eventId,
      timestamp: chunk.timestamp.toISOString(),
      storageKey: chunk.storageKey,
      bytes: chunk.bytes,
      expired: chunk.timestamp.getTime() < cutoff,
    }))
    .sort((left, right) =>
      left.timestamp === right.timestamp
        ? left.eventId.localeCompare(right.eventId)
        : left.timestamp.localeCompare(right.timestamp),
    );
  return {
    retention,
    chunkCount: mapped.length,
    expiredChunkCount: mapped.filter((chunk) => chunk.expired).length,
    chunks: mapped,
  };
}

export function createObservabilityReadService(options: {
  store: ObservabilityReadStore;
  identity: UserIdentityResolver;
  retention?: (orgId: string) => Promise<ReplayRetentionPolicy>;
  cursorCodec?: CursorCodec;
  now?: () => Date;
}): ObservabilityReadService {
  const { store, identity } = options;
  const cursorCodec = options.cursorCodec ?? lazyObservabilityCursorCodec();
  const now = options.now ?? (() => new Date());
  const retention = options.retention ?? (async () => defaultRetentionPolicy());

  async function resolveProfiles(orgId: string, rows: SessionAggregateRow[]) {
    const userIds = [
      ...new Set(
        rows
          .map((row) => row.userId)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ];
    const resolved = await identity.resolveMany(orgId, userIds);
    const profiles: Record<string, { email: string | null; displayName: string | null } | null> =
      {};
    for (const [userId, value] of Object.entries(resolved)) {
      profiles[userId] = value ? { email: value.email, displayName: value.displayName } : null;
    }
    return profiles;
  }

  async function sessionPage(
    orgId: string,
    rows: SessionAggregateRow[],
    access: ObservabilityAccess,
    recordings: Record<string, boolean>,
  ): Promise<SessionSummary[]> {
    const profiles = await resolveProfiles(orgId, rows);
    return rows.map((row) =>
      sessionSummaryDto(
        row,
        row.userId ? (profiles[row.userId] ?? null) : null,
        access,
        access.replay ? (recordings[row.sessionId] ?? false) : undefined,
      ),
    );
  }

  return {
    async listSessions(orgId, filters, page, access) {
      const position = sessionPosition(page.position);
      const search = await resolveSessionSearch(identity, orgId, filters.q);
      if (search.empty) return { items: [], nextCursor: null, previousCursor: null };
      const window = { from: filters.from, to: filters.to };
      const result = await fetchCursorPageWithPrevious<SessionAggregateRow, SessionCursorKey>({
        limit: page.limit,
        position,
        fetchRows: ({ direction, key, limit }) =>
          store.listSessions({
            orgId,
            window,
            sessionId: search.sessionId,
            userIds: search.userIds,
            direction,
            key,
            limit,
          }),
        positionOf: (row) => [row.lastTimestamp.toISOString(), row.sessionId] as const,
        codec: cursorCodec,
        kind: OBSERVABILITY_SESSIONS_CURSOR_KIND,
        fingerprint: sessionsFingerprint({ ...window, orgId, q: filters.q ?? null }),
      });
      if (result.items.length === 0) {
        return { items: [], nextCursor: null, previousCursor: null };
      }
      const recordings = access.replay
        ? await store.sessionRecordings(
            orgId,
            result.items.map((row) => row.sessionId),
          )
        : {};
      return {
        ...result,
        items: await sessionPage(orgId, result.items, access, recordings),
      };
    },

    async getSession(orgId, sessionId, window, access) {
      const normalized = normalizeSessionId(sessionId);
      const row = await store.getSession({ orgId, sessionId: normalized, window });
      if (!row) return null;
      const profiles = await resolveProfiles(orgId, [row]);
      const chunks = access.replay ? await store.sessionReplayChunks(orgId, normalized) : [];
      const policy = access.replay ? await retention(orgId) : undefined;
      const replay = policy ? replayDto(chunks, policy, now()) : undefined;
      return {
        session: sessionSummaryDto(
          row,
          row.userId ? (profiles[row.userId] ?? null) : null,
          access,
          access.replay ? chunks.length > 0 : undefined,
        ),
        window: { from: window.from.toISOString(), to: window.to.toISOString() },
        sections: {
          timeline: access.analytics,
          errors: access.analytics,
          requests: access.traces,
          replay: access.replay,
        },
        ...(replay ? { replay } : {}),
      };
    },

    async getSessionTimeline(orgId, sessionId, window, page, access) {
      const normalized = normalizeSessionId(sessionId);
      const session = await store.getSession({ orgId, sessionId: normalized, window });
      if (!session) return null;
      const position = timelinePosition(page.position);
      const result = await fetchCursorPageWithPrevious<TimelineStoreRow, TimelineCursorKey>({
        limit: page.limit,
        position,
        fetchRows: ({ direction, key, limit }) =>
          store.sessionTimeline({
            orgId,
            sessionId: normalized,
            window,
            includeRequests: access.traces,
            direction,
            key,
            limit,
          }),
        positionOf: (row) =>
          [row.timestamp.toISOString(), TIMELINE_KIND_RANKS[row.kind], row.id] as const,
        codec: cursorCodec,
        kind: OBSERVABILITY_SESSION_TIMELINE_CURSOR_KIND,
        fingerprint: sessionTimelineFingerprint({
          orgId,
          sessionId: normalized,
          from: window.from,
          to: window.to,
        }),
      });
      return {
        ...result,
        items: result.items
          .filter((row) => access.traces || row.kind !== "request")
          .map((row) => timelineDto(row, access.traces)),
      };
    },

    async getSessionErrors(orgId, sessionId, window, page, access) {
      const normalized = normalizeSessionId(sessionId);
      const session = await store.getSession({ orgId, sessionId: normalized, window });
      if (!session) return null;
      const position = sessionErrorPosition(page.position);
      const result = await fetchCursorPageWithPrevious<
        ErrorOccurrenceRecord,
        SessionErrorCursorKey
      >({
        limit: page.limit,
        position,
        fetchRows: ({ direction, key, limit }) =>
          store.sessionOccurrences({
            orgId,
            sessionId: normalized,
            window,
            direction,
            key,
            limit,
          }),
        positionOf: (row) => [row.timestamp.toISOString(), row.occurrenceId] as const,
        codec: cursorCodec,
        kind: OBSERVABILITY_SESSION_ERRORS_CURSOR_KIND,
        fingerprint: sessionErrorsFingerprint({
          orgId,
          sessionId: normalized,
          from: window.from,
          to: window.to,
        }),
      });
      return {
        ...result,
        items: result.items.map((occurrence) => {
          const dto = occurrenceDto(occurrence);
          return access.traces ? dto : { ...dto, traceId: null, spanId: null, requestId: null };
        }),
      };
    },

    async listRequests(orgId, filters, page, access) {
      const position = requestPosition(page.position);
      const window = { from: filters.from, to: filters.to };
      const sessionId = filters.sessionId ? normalizeSessionId(filters.sessionId) : null;
      if (sessionId) {
        const session = await store.getSession({ orgId, sessionId, window });
        if (!session) return null;
      }
      const result = await fetchCursorPageWithPrevious<RequestSummaryRow, RequestCursorKey>({
        limit: page.limit,
        position,
        fetchRows: ({ direction, key, limit }) =>
          store.listRequestSummaries({
            orgId,
            window,
            sessionId,
            traceId: filters.traceId ?? null,
            outcome: filters.outcome ?? null,
            route: filters.route ?? null,
            minDurationMs: filters.minDurationMs ?? null,
            maxDurationMs: filters.maxDurationMs ?? null,
            direction,
            key,
            limit,
          }),
        positionOf: (row) => [row.startTime.toISOString(), row.traceId] as const,
        codec: cursorCodec,
        kind: OBSERVABILITY_REQUESTS_CURSOR_KIND,
        fingerprint: requestsFingerprint({
          orgId,
          from: window.from,
          to: window.to,
          sessionId,
          outcome: filters.outcome ?? null,
          route: filters.route ?? null,
          minDurationMs: filters.minDurationMs ?? null,
          maxDurationMs: filters.maxDurationMs ?? null,
          traceId: filters.traceId ?? null,
        }),
      });
      const allowCorrelation = access.analytics || access.replay;
      return {
        ...result,
        items: result.items.map((row) => requestSummaryDto(row, allowCorrelation)),
      };
    },

    async getRequestTrace(orgId, traceId, window, access) {
      const stored = await store.getRequestTrace({ orgId, traceId, window });
      if (!stored) return null;
      const allowCorrelation = access.analytics || access.replay;
      const ordered = [...stored.spans].sort((left, right) => {
        const start = left.startTime.getTime() - right.startTime.getTime();
        return start !== 0 ? start : left.spanId.localeCompare(right.spanId);
      });
      const truncated =
        stored.totalSpanCount > REQUEST_TRACE_SPAN_CAP || ordered.length > REQUEST_TRACE_SPAN_CAP;
      const limited = ordered.slice(0, REQUEST_TRACE_SPAN_CAP);
      const layout = layoutSpanTree(limited);
      return {
        summary: requestSummaryDto(stored.summary, allowCorrelation),
        spans: layout.map((entry) =>
          spanDto(
            entry.span,
            {
              parentSpanId: entry.parentSpanId,
              depth: entry.depth,
              startOffsetMs: entry.startOffsetMs,
            },
            allowCorrelation,
          ),
        ),
        truncated,
        spanCount: stored.totalSpanCount,
      };
    },
  };
}

/** Summarize spans into a request summary shape; used by store adapters and pure tests. */
export { summarizeTraceSpans };
