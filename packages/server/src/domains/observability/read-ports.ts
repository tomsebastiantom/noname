import type {
  ObservabilitySpanKind,
  ObservabilitySpanOutcome,
  ObservabilitySpanStatus,
} from "../../platform/tracing/observability-spans";
import type { DirectedCursorPosition, PageDirection } from "../../kernel/http/pagination";
import type { ErrorOccurrenceRecord } from "./ports";
import type {
  RequestCursorKey,
  SessionCursorKey,
  SessionErrorCursorKey,
  TimelineCursorKey,
} from "./pagination";

export type ObservabilityWindow = { from: Date; to: Date };

/** Which read families the caller may see; restricted counts are never returned. */
export type ObservabilityAccess = {
  analytics: boolean;
  replay: boolean;
  traces: boolean;
};

export type SessionAggregateRow = {
  sessionId: string;
  userId: string | null;
  firstTimestamp: Date;
  lastTimestamp: Date;
  eventCount: number;
  pageCount: number;
  errorCount: number;
  requestCount: number;
};

export type SessionListStoreQuery = {
  orgId: string;
  window: ObservabilityWindow;
  /** When set, only this concrete session is selected. */
  sessionId?: string | null;
  /** When set, only sessions whose resolved identity is one of these verified user ids. */
  userIds?: readonly string[] | null;
  direction: PageDirection;
  key: SessionCursorKey | null;
  limit: number;
};

export type SessionCursor = DirectedCursorPosition<SessionCursorKey>;

export type ReplayChunkRecord = {
  eventId: string;
  timestamp: Date;
  storageKey: string | null;
  bytes: number | null;
};

export type TimelineStoreRow =
  | {
      kind: "event";
      id: string;
      timestamp: Date;
      eventType: string;
      pageKey: string | null;
    }
  | {
      kind: "error";
      id: string;
      timestamp: Date;
      issueId: string;
      type: string;
      message: string;
      service: string;
      route: string | null;
      httpStatus: number | null;
      traceId: string | null;
    }
  | {
      kind: "request";
      id: string;
      timestamp: Date;
      traceId: string;
      rootName: string;
      rootService: string;
      route: string | null;
      outcome: "ok" | "error" | "rejected";
      durationMs: number;
      spanCount: number;
    };

export type TimelineStoreQuery = {
  orgId: string;
  sessionId: string;
  window: ObservabilityWindow;
  /** Request markers are trace evidence: only a caller with traces:view may receive them. */
  includeRequests: boolean;
  direction: PageDirection;
  key: TimelineCursorKey | null;
  limit: number;
};

export type TimelineCursor = DirectedCursorPosition<TimelineCursorKey>;

export type SessionOccurrenceStoreQuery = {
  orgId: string;
  sessionId: string;
  window: ObservabilityWindow;
  direction: PageDirection;
  key: SessionErrorCursorKey | null;
  limit: number;
};

export type SessionErrorCursor = DirectedCursorPosition<SessionErrorCursorKey>;

export type RequestSummaryRow = {
  traceId: string;
  rootSpanId: string;
  rootName: string;
  rootService: string;
  route: string | null;
  outcome: "ok" | "error" | "rejected";
  status: "ok" | "error";
  startTime: Date;
  durationMs: number;
  spanCount: number;
  sessionId: string | null;
  userId: string | null;
  requestId: string | null;
};

export type RequestListStoreQuery = {
  orgId: string;
  window: ObservabilityWindow;
  sessionId?: string | null;
  traceId?: string | null;
  outcome?: "ok" | "error" | "rejected" | null;
  route?: string | null;
  minDurationMs?: number | null;
  maxDurationMs?: number | null;
  direction: PageDirection;
  key: RequestCursorKey | null;
  limit: number;
};

export type RequestCursor = DirectedCursorPosition<RequestCursorKey>;

export type StoredSpanRow = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  service: string;
  kind: ObservabilitySpanKind;
  name: string;
  startTime: Date;
  durationMs: number;
  status: ObservabilitySpanStatus;
  outcome: ObservabilitySpanOutcome;
  route: string | null;
  requestId: string | null;
  sessionId: string | null;
  userId: string | null;
  attributes: Record<string, string>;
};

export type StoredRequestTrace = {
  summary: RequestSummaryRow;
  spans: StoredSpanRow[];
  totalSpanCount: number;
};

export interface ObservabilityReadStore {
  listSessions(query: SessionListStoreQuery): Promise<SessionAggregateRow[]>;
  getSession(query: {
    orgId: string;
    sessionId: string;
    window: ObservabilityWindow;
  }): Promise<SessionAggregateRow | null>;
  /** Which of the returned session ids have at least one stored replay chunk row. */
  sessionRecordings(orgId: string, sessionIds: readonly string[]): Promise<Record<string, boolean>>;
  sessionReplayChunks(orgId: string, sessionId: string): Promise<ReplayChunkRecord[]>;
  sessionTimeline(query: TimelineStoreQuery): Promise<TimelineStoreRow[]>;
  sessionOccurrences(query: SessionOccurrenceStoreQuery): Promise<ErrorOccurrenceRecord[]>;
  listRequestSummaries(query: RequestListStoreQuery): Promise<RequestSummaryRow[]>;
  getRequestTrace(query: {
    orgId: string;
    traceId: string;
    window?: { from?: Date; to?: Date };
  }): Promise<StoredRequestTrace | null>;
}
