import { isObservabilitySessionId } from "@noname/contracts";
import type {
  ObservabilitySpanKind,
  ObservabilitySpanOutcome,
  ObservabilitySpanStatus,
} from "../../../platform/tracing/observability-spans";
import type { ErrorOccurrenceRecord } from "../ports";
import type {
  ObservabilityReadStore,
  ReplayChunkRecord,
  RequestSummaryRow,
  SessionAggregateRow,
  StoredSpanRow,
  TimelineStoreRow,
} from "../read-ports";
import { summarizeTraceSpans } from "../request-trace";

export type MemoryEvent = {
  eventId: string;
  sessionId: string;
  timestamp: Date;
  eventType?: string;
  pageKey?: string | null;
  meta?: Record<string, unknown>;
};

export type MemoryChunk = {
  sessionId: string;
  eventId: string;
  timestamp: Date;
  storageKey?: string | null;
  bytes?: number | null;
};

export type MemoryObservabilitySeed = {
  events?: MemoryEvent[];
  occurrences?: ErrorOccurrenceRecord[];
  spans?: StoredSpanRow[];
  chunks?: MemoryChunk[];
};

const TIMELINE_RANK = { event: 0, error: 1, request: 2 } as const;

function compareTimeline(
  left: { timestamp: Date; kind: keyof typeof TIMELINE_RANK; id: string },
  right: { timestamp: Date; kind: keyof typeof TIMELINE_RANK; id: string },
): number {
  const time = left.timestamp.getTime() - right.timestamp.getTime();
  if (time !== 0) return time;
  const rank = TIMELINE_RANK[left.kind] - TIMELINE_RANK[right.kind];
  if (rank !== 0) return rank;
  return left.id.localeCompare(right.id);
}

function inWindow(time: Date, window: { from: Date; to: Date }): boolean {
  return time.getTime() >= window.from.getTime() && time.getTime() <= window.to.getTime();
}

function latestBy<T>(items: readonly T[], timeOf: (item: T) => number): T | undefined {
  let best: T | undefined;
  for (const item of items) {
    if (best === undefined || timeOf(item) > timeOf(best)) best = item;
  }
  return best;
}

export function createMemoryObservabilityReadStore(
  seed: MemoryObservabilitySeed = {},
): ObservabilityReadStore {
  const events = [...(seed.events ?? [])];
  const occurrences = [...(seed.occurrences ?? [])];
  const spans = [...(seed.spans ?? [])];
  const chunks = [...(seed.chunks ?? [])];

  function sessionRows(window: { from: Date; to: Date }): SessionAggregateRow[] {
    const sessionIds = new Set<string>();
    for (const event of events) {
      if (inWindow(event.timestamp, window) && isObservabilitySessionId(event.sessionId)) {
        sessionIds.add(event.sessionId.toLowerCase());
      }
    }
    for (const occurrence of occurrences) {
      if (
        inWindow(occurrence.timestamp, window) &&
        isObservabilitySessionId(occurrence.sessionId)
      ) {
        sessionIds.add(occurrence.sessionId.toLowerCase());
      }
    }
    for (const span of spans) {
      if (inWindow(span.startTime, window) && isObservabilitySessionId(span.sessionId)) {
        sessionIds.add(span.sessionId.toLowerCase());
      }
    }
    const rows: SessionAggregateRow[] = [];
    for (const sessionId of sessionIds) {
      const sessionEvents = events.filter(
        (event) => event.sessionId.toLowerCase() === sessionId && inWindow(event.timestamp, window),
      );
      const sessionOccurrences = occurrences.filter(
        (occurrence) =>
          occurrence.sessionId.toLowerCase() === sessionId &&
          inWindow(occurrence.timestamp, window),
      );
      const sessionSpans = spans.filter(
        (span) =>
          (span.sessionId ?? "").toLowerCase() === sessionId && inWindow(span.startTime, window),
      );
      const times: Date[] = [
        ...sessionEvents.map((event) => event.timestamp),
        ...sessionOccurrences.map((occurrence) => occurrence.timestamp),
        ...sessionSpans.map((span) => span.startTime),
      ];
      const productEvents = sessionEvents.filter(
        (event) =>
          event.eventType !== "session_replay.chunk" && event.eventType !== "frontend.error",
      );
      const pageKeys = new Set(
        productEvents.map((event) => event.pageKey ?? "").filter((key) => key.length > 0),
      );
      const verified = [
        ...sessionSpans
          .filter((span) => span.userId)
          .map((span) => ({ userId: span.userId as string, at: span.startTime.getTime() })),
        ...sessionOccurrences
          .filter((occurrence) => occurrence.userId)
          .map((occurrence) => ({ userId: occurrence.userId, at: occurrence.timestamp.getTime() })),
      ];
      const latestVerified = latestBy(verified, (entry) => entry.at);
      const metaUsers = sessionEvents
        .map((event) => ({
          userId: typeof event.meta?.userId === "string" ? (event.meta.userId as string) : "",
          at: event.timestamp.getTime(),
        }))
        .filter((entry) => entry.userId.length > 0);
      const latestMeta = latestBy(metaUsers, (entry) => entry.at);
      rows.push({
        sessionId,
        userId: latestVerified?.userId ?? latestMeta?.userId ?? null,
        firstTimestamp: new Date(Math.min(...times.map((time) => time.getTime()))),
        lastTimestamp: new Date(Math.max(...times.map((time) => time.getTime()))),
        eventCount: productEvents.length,
        pageCount: pageKeys.size,
        errorCount: sessionOccurrences.length,
        requestCount: new Set(sessionSpans.map((span) => span.traceId)).size,
      });
    }
    return rows;
  }

  function compareSessions(left: SessionAggregateRow, right: SessionAggregateRow): number {
    const time = right.lastTimestamp.getTime() - left.lastTimestamp.getTime();
    if (time !== 0) return time;
    return right.sessionId.localeCompare(left.sessionId);
  }

  function sessionsByKey(
    rows: SessionAggregateRow[],
    direction: "after" | "before",
    key: readonly [string, string] | null,
    limit: number,
  ): SessionAggregateRow[] {
    const boundary = key ? new Date(key[0]) : null;
    let selected = rows;
    if (boundary && key) {
      selected = rows.filter((row) => {
        const time = row.lastTimestamp.getTime();
        const boundaryTime = boundary.getTime();
        if (direction === "after") {
          return time < boundaryTime || (time === boundaryTime && row.sessionId < key[1]);
        }
        return time > boundaryTime || (time === boundaryTime && row.sessionId > key[1]);
      });
    }
    const ordered = [...selected].sort(compareSessions);
    if (direction === "before") ordered.reverse();
    return ordered.slice(0, limit);
  }

  return {
    async listSessions(query) {
      let rows = sessionRows(query.window);
      if (query.sessionId) rows = rows.filter((row) => row.sessionId === query.sessionId);
      if (query.userIds && query.userIds.length > 0) {
        const userIds = new Set(query.userIds);
        rows = rows.filter((row) => row.userId !== null && userIds.has(row.userId));
      }
      return sessionsByKey(rows, query.direction, query.key, query.limit);
    },

    async getSession({ sessionId, window }) {
      return sessionRows(window).find((row) => row.sessionId === sessionId) ?? null;
    },

    async sessionRecordings(_orgId, sessionIds) {
      const out: Record<string, boolean> = {};
      for (const sessionId of sessionIds) {
        out[sessionId] = chunks.some(
          (chunk) => chunk.sessionId.toLowerCase() === sessionId.toLowerCase(),
        );
      }
      return out;
    },

    async sessionReplayChunks(_orgId, sessionId) {
      return chunks
        .filter((chunk) => chunk.sessionId.toLowerCase() === sessionId.toLowerCase())
        .map<ReplayChunkRecord>((chunk) => ({
          eventId: chunk.eventId,
          timestamp: chunk.timestamp,
          storageKey: chunk.storageKey ?? null,
          bytes: chunk.bytes ?? null,
        }));
    },

    async sessionTimeline(query) {
      const rows: TimelineStoreRow[] = [];
      const seenEvents = new Set<string>();
      for (const event of events) {
        if (event.sessionId.toLowerCase() !== query.sessionId) continue;
        if (!inWindow(event.timestamp, query.window)) continue;
        if (event.eventType === "session_replay.chunk" || event.eventType === "frontend.error")
          continue;
        if (seenEvents.has(event.eventId)) continue;
        seenEvents.add(event.eventId);
        rows.push({
          kind: "event",
          id: event.eventId,
          timestamp: event.timestamp,
          eventType: event.eventType ?? "event",
          pageKey: event.pageKey ?? null,
        });
      }
      for (const occurrence of occurrences) {
        if (occurrence.sessionId.toLowerCase() !== query.sessionId) continue;
        if (!inWindow(occurrence.timestamp, query.window)) continue;
        rows.push({
          kind: "error",
          id: occurrence.occurrenceId,
          timestamp: occurrence.timestamp,
          issueId: occurrence.issueId,
          type: occurrence.type,
          message: occurrence.message,
          service: occurrence.service,
          route: occurrence.route,
          httpStatus: occurrence.httpStatus,
          traceId: occurrence.traceId || null,
        });
      }
      if (query.includeRequests) {
        // A trace involves this session when any of its spans carries it; then every span of
        // those traces in the window contributes (a worker/server child may have no session).
        const matchingTraceIds = new Set(
          spans
            .filter(
              (span) =>
                (span.sessionId ?? "").toLowerCase() === query.sessionId &&
                inWindow(span.startTime, query.window),
            )
            .map((span) => span.traceId),
        );
        const traceSpans = new Map<string, StoredSpanRow[]>();
        for (const span of spans) {
          if (!matchingTraceIds.has(span.traceId)) continue;
          if (!inWindow(span.startTime, query.window)) continue;
          const list = traceSpans.get(span.traceId) ?? [];
          list.push(span);
          traceSpans.set(span.traceId, list);
        }
        for (const [traceId, list] of traceSpans) {
          const summary = summarizeTraceSpans(list);
          if (!summary) continue;
          rows.push({
            kind: "request",
            id: traceId,
            timestamp: summary.startTime,
            traceId,
            rootName: summary.rootName,
            rootService: summary.rootService,
            route: summary.route,
            outcome: summary.outcome,
            durationMs: summary.durationMs,
            spanCount: summary.spanCount,
          });
        }
      }
      const display = rows.sort((left, right) =>
        compareTimeline(
          { timestamp: left.timestamp, kind: left.kind, id: left.id },
          { timestamp: right.timestamp, kind: right.kind, id: right.id },
        ),
      );
      if (!query.key) return display.slice(0, query.limit);
      const [boundaryTs, boundaryRank, boundaryId] = query.key;
      const boundary = new Date(boundaryTs).getTime();
      const filtered = display.filter((row) => {
        const time = row.timestamp.getTime();
        const rank = TIMELINE_RANK[row.kind];
        const after =
          time > boundary ||
          (time === boundary && rank > boundaryRank) ||
          (time === boundary && rank === boundaryRank && row.id > boundaryId);
        const before =
          time < boundary ||
          (time === boundary && rank < boundaryRank) ||
          (time === boundary && rank === boundaryRank && row.id < boundaryId);
        return query.direction === "after" ? after : before;
      });
      if (query.direction === "before") filtered.reverse();
      return filtered.slice(0, query.limit);
    },

    async sessionOccurrences(query) {
      const rows = occurrences
        .filter(
          (occurrence) =>
            occurrence.sessionId.toLowerCase() === query.sessionId &&
            inWindow(occurrence.timestamp, query.window),
        )
        .sort((left, right) => {
          const time = right.timestamp.getTime() - left.timestamp.getTime();
          return time !== 0 ? time : right.occurrenceId.localeCompare(left.occurrenceId);
        });
      let filtered = rows;
      if (query.key) {
        const [boundaryTs, boundaryId] = query.key;
        const boundary = new Date(boundaryTs).getTime();
        filtered = rows.filter((row) => {
          const time = row.timestamp.getTime();
          const after = time < boundary || (time === boundary && row.occurrenceId < boundaryId);
          const before = time > boundary || (time === boundary && row.occurrenceId > boundaryId);
          return query.direction === "after" ? after : before;
        });
        if (query.direction === "before") filtered.reverse();
      }
      return filtered.slice(0, query.limit);
    },

    async listRequestSummaries(query) {
      let selectedSpans = spans.filter((span) => inWindow(span.startTime, query.window));
      if (query.traceId) {
        selectedSpans = selectedSpans.filter((span) => span.traceId === query.traceId);
      }
      if (query.sessionId) {
        // Aggregate every span of the traces that contain this session: a child span may carry no
        // session itself and must still count in the trace summary.
        const matchingTraceIds = new Set(
          selectedSpans
            .filter((span) => (span.sessionId ?? "").toLowerCase() === query.sessionId)
            .map((span) => span.traceId),
        );
        selectedSpans = selectedSpans.filter((span) => matchingTraceIds.has(span.traceId));
      }
      const byTrace = new Map<string, StoredSpanRow[]>();
      for (const span of selectedSpans) {
        const list = byTrace.get(span.traceId) ?? [];
        list.push(span);
        byTrace.set(span.traceId, list);
      }
      let summaries = [...byTrace.values()]
        .map((list) => summarizeTraceSpans(list))
        .filter((summary): summary is RequestSummaryRow => summary !== null);
      if (query.outcome)
        summaries = summaries.filter((summary) => summary.outcome === query.outcome);
      if (query.route) summaries = summaries.filter((summary) => summary.route === query.route);
      if (query.minDurationMs != null) {
        summaries = summaries.filter(
          (summary) => summary.durationMs >= (query.minDurationMs as number),
        );
      }
      if (query.maxDurationMs != null) {
        summaries = summaries.filter(
          (summary) => summary.durationMs <= (query.maxDurationMs as number),
        );
      }
      summaries.sort((left, right) => {
        const time = right.startTime.getTime() - left.startTime.getTime();
        return time !== 0 ? time : right.traceId.localeCompare(left.traceId);
      });
      if (query.key) {
        const [boundaryTs, boundaryTraceId] = query.key;
        const boundary = new Date(boundaryTs).getTime();
        summaries = summaries.filter((summary) => {
          const time = summary.startTime.getTime();
          const after = time < boundary || (time === boundary && summary.traceId < boundaryTraceId);
          const before =
            time > boundary || (time === boundary && summary.traceId > boundaryTraceId);
          return query.direction === "after" ? after : before;
        });
        if (query.direction === "before") summaries.reverse();
      }
      return summaries.slice(0, query.limit);
    },

    async getRequestTrace({ traceId, window }) {
      const traceSpans = spans.filter(
        (span) =>
          span.traceId === traceId &&
          (!window?.from || span.startTime.getTime() >= window.from.getTime()) &&
          (!window?.to || span.startTime.getTime() <= window.to.getTime()),
      );
      const summary = summarizeTraceSpans(traceSpans);
      if (!summary) return null;
      return {
        summary,
        spans: traceSpans
          .slice()
          .sort((left, right) =>
            left.startTime.getTime() === right.startTime.getTime()
              ? left.spanId.localeCompare(right.spanId)
              : left.startTime.getTime() - right.startTime.getTime(),
          ),
        totalSpanCount: summary.spanCount,
      };
    },
  };
}

export function memorySpan(
  overrides: Partial<StoredSpanRow> & { spanId: string; traceId: string; startTime: Date },
): StoredSpanRow {
  return {
    parentSpanId: null,
    service: "noname-server",
    kind: "internal" as ObservabilitySpanKind,
    name: `span-${overrides.spanId}`,
    durationMs: 10,
    status: "ok" as ObservabilitySpanStatus,
    outcome: "ok" as ObservabilitySpanOutcome,
    route: null,
    requestId: null,
    sessionId: null,
    userId: null,
    attributes: {},
    ...overrides,
  };
}

export function memoryOccurrence(
  overrides: Partial<ErrorOccurrenceRecord> & { occurrenceId: string; sessionId: string },
): ErrorOccurrenceRecord {
  return {
    issueId: "a".repeat(64),
    orgId: "org-1",
    userId: "user-1",
    traceId: "",
    spanId: "",
    requestId: "",
    timestamp: new Date("2026-12-01T10:00:00.000Z"),
    service: "api",
    source: "server",
    route: "/api/x",
    type: "unhandled",
    httpStatus: 500,
    message: "boom",
    stack: "",
    breadcrumbs: [],
    tags: {},
    url: null,
    userAgent: null,
    count: 1,
    release: "dev",
    environment: "test",
    ...overrides,
  };
}
