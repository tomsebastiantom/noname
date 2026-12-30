import type {
  AggregationResult,
  AnalyticsEvent,
  AnalyticsEventSource,
  AnalyticsSummary as ContractAnalyticsSummary,
  AudienceBindingPerformance,
  AudiencePerformanceSampleStatus,
  AudiencePerformanceSummary,
  ConversionResult,
  CursorPage,
  ErrorIssue,
  ExperienceAttributionDimensions,
  SegmentCluster,
  SegmentEventsResult,
} from "@noname/contracts";

// The wire shapes are the domain shapes (CON-03 §5.1); re-exported so callers keep importing from the ports.
export type {
  AggregationResult,
  AnalyticsEventSource,
  AudienceBindingPerformance,
  AudiencePerformanceSampleStatus,
  AudiencePerformanceSummary,
  ConversionResult,
  ErrorIssue,
  ExperienceAttributionDimensions,
  SegmentCluster,
  SegmentEventsResult,
};

/**
 * The wire event with its timestamp widened back to a `Date` — the one projection the domain performs.
 *
 * Attribution dimensions are already on `AnalyticsEvent`, so no separate `extends` is needed; the contract is the single home.
 */
export type AnalyticsEventDTO = Omit<AnalyticsEvent, "timestamp"> & { timestamp: Date };

/** Dimensions can be typed at the service boundary, but frontend ingest never trusts them. */
export interface TrackEventInput extends Partial<ExperienceAttributionDimensions> {
  eventType: string;
  sessionId: string;
  schemaId?: string | null;
  variantId?: string | null;
  meta?: Record<string, unknown>;
}

export interface EventQueryFilters extends Partial<ExperienceAttributionDimensions> {
  orgId?: string;
  eventType?: string;
  eventSource?: AnalyticsEventSource;
  /** Excluded event type prefixes? Exact event types are enough for storage bookkeeping. */
  excludeEventTypes?: string[];
  /** Oldest-first is used by a session timeline; the explorer keeps newest-first. */
  order?: "asc" | "desc";
  from?: Date;
  to?: Date;
  sessionId?: string;
  /** When set, restricts results to these session ids (query-time replay user filter). */
  sessionIds?: string[];
  /** Match a browser error or request event by its trace id (stored in meta by the SDK). */
  traceId?: string;
  /** Match a frontend error occurrence by its server-owned issue fingerprint. */
  issueFingerprint?: string;
  schemaId?: string;
  variantId?: string;
  limit?: number;
  /** Self-contained keyset position for `timestamp DESC, event_id DESC`; not raw HTTP input. */
  cursor?: AnalyticsEventCursor;
}

/** Last event of the previous page: exact ClickHouse timestamp instant + UUID tie-breaker. */
export interface AnalyticsEventCursor {
  lastTimestamp: string;
  eventId: string;
}

/** Typed page request for the events list; the adapter never sees cursor ciphertext. */
export interface AnalyticsEventPageQuery {
  limit: number;
  position: AnalyticsEventCursor | null;
}

export interface ReplayUserFilter {
  userId?: string;
  userEmail?: string;
}

/** One row of the replay page selection: the session and its last activity (the keyset page key). */
export interface ReplaySessionRef {
  sessionId: string;
  lastTimestamp: string;
}

/** Opaque keyset cursor: the last session of the previous page, ordered by activity then id. */
export interface ReplaySessionCursor {
  lastTimestamp: string;
  sessionId: string;
}

export interface ListReplaySessionRefsOptions {
  limit: number;
  from?: Date;
  to?: Date;
  cursor?: ReplaySessionCursor;
  userFilter?: ReplayUserFilter;
}

/** Filters shared by grouped frontend-error issues in one tenant time window. */
export interface ErrorIssueFilters {
  orgId: string;
  from?: Date;
  to?: Date;
  /** Case-insensitive match on the representative message or route. */
  q?: string;
  type?: string;
  route?: string;
  /** Exact issue lookup for the detail route. */
  issueFingerprint?: string;
}

export interface ErrorIssueCursor {
  lastSeen: string;
  issueId: string;
}

export interface ErrorIssuePageQuery {
  limit: number;
  position: ErrorIssueCursor | null;
}

/**
 * The identity facts a replay session has, read from ClickHouse.
 *
 * There is no `userEmail` here on purpose: the only email the events could carry is one the browser sent, and this lane's rule is
 * that a human name/email is resolved server-side (`replay-identity.ts`). Keeping the column here would be a second, untrusted
 * source for the same fact.
 */
export interface ReplaySessionIdentity {
  userId: string | null;
  identifiedMidSession: boolean;
}

/** One stored replay chunk, as the retention sweep sees it. */
export interface ReplayChunkRow {
  eventId: string;
  sessionId: string;
  timestamp: Date;
  /** The blob address, when the ingest recorded one (a chunk without it cannot be played). */
  storageKey: string | null;
  /** Stored bytes; `null` when the size was not recorded (chunks written before sizes existed). */
  bytes: number | null;
}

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

export interface AggregationFilters {
  orgId: string;
  groupBy?: AnalyticsGroupBy;
  eventType?: string;
  eventSource?: AnalyticsEventSource;
  excludeEventTypes?: string[];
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
  from?: Date;
  to?: Date;
  limit?: number;
}

export interface ConversionFilters {
  orgId: string;
  schemaId?: string;
  variantId?: string;
  from?: Date;
  to?: Date;
}

export type AudiencePerformanceReportBinding = AudienceBindingPerformance;
export type AudiencePerformanceReport = AudiencePerformanceSummary;

export interface AnalyticsStorage {
  ingest(event: AnalyticsEventDTO): Promise<void>;
  ingestBatch(events: AnalyticsEventDTO[]): Promise<void>;
  query(filters: EventQueryFilters): Promise<AnalyticsEventDTO[]>;
  aggregate(filters: AggregationFilters): Promise<AggregationResult[]>;
  summarize(filters: AggregationFilters): Promise<AnalyticsStorageSummary>;
  listAnalyticsSessions(options: ListAnalyticsSessionsOptions): Promise<AnalyticsSessionSummary[]>;
  listAnalyticsPeople(filters: AnalyticsPeopleFilters): Promise<AnalyticsPersonSummary[]>;
  listErrorIssues(filters: ErrorIssueFilters, page: ErrorIssuePageQuery): Promise<ErrorIssue[]>;
  conversionRates(filters: ConversionFilters): Promise<ConversionResult[]>;
  segmentEvents(filters: SegmentEventsInput): Promise<SegmentEventsResult>;
  /**
   * One keyset page of replay sessions, most recently active first — before any chunk rows are read. A user filter
   * selects sessions where any event carries that user; `limit` is intentionally `pageSize + 1` so the caller can
   * tell whether another page exists without counting the whole estate.
   */
  listReplaySessionRefs(
    orgId: string,
    options: ListReplaySessionRefsOptions,
  ): Promise<ReplaySessionRef[]>;
  loadReplaySessionIdentities(
    orgId: string,
    sessionIds: string[],
  ): Promise<Record<string, ReplaySessionIdentity>>;
  /** Every stored replay chunk row for an org, oldest first — the retention sweep's input. */
  listReplayChunkRows(orgId: string): Promise<ReplayChunkRow[]>;
  /** Delete replay chunk rows by event id; returns how many were requested. Session-replay events only, never analytics. */
  deleteReplayChunkEvents(orgId: string, eventIds: string[]): Promise<number>;
  /** Orgs that have at least one replay chunk — the sweep's work list. */
  listReplayOrgIds(): Promise<string[]>;
}

export interface SegmentEventsInput {
  orgId: string;
  signalCategories?: string[];
  from?: Date;
  to?: Date;
  limit?: number;
}

/** The storage read behind the contract summary; the route adds the previous-period comparison. */
export type AnalyticsStorageSummary = Omit<ContractAnalyticsSummary, "comparison">;

/** A browser session's activity footprint, independent of whether replay stored anything for it. */
export interface AnalyticsSessionSummary {
  sessionId: string;
  firstTimestamp: string;
  lastTimestamp: string;
  eventCount: number;
  hasRecording: boolean;
}

export interface AnalyticsPersonSummary {
  userId: string;
  firstSeen: string;
  lastSeen: string;
  sessionCount: number;
  eventCount: number;
}

export interface ListAnalyticsSessionsOptions {
  orgId: string;
  userId?: string;
  sessionId?: string;
  from?: Date;
  to?: Date;
  limit: number;
  cursor?: AnalyticsSessionCursor;
}

export interface AnalyticsPeopleFilters {
  orgId: string;
  userId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
}

export interface AnalyticsSessionCursor {
  lastTimestamp: string;
  sessionId: string;
}

export interface AnalyticsService {
  track(orgId: string, input: TrackEventInput): Promise<{ eventId: string; accepted: boolean }>;
  trackBatch(
    orgId: string,
    inputs: TrackEventInput[],
  ): Promise<Array<{ eventId: string; accepted: boolean }>>;
  ingestServerEvent(eventType: string, data: Record<string, unknown>): Promise<void>;
  /** Low-level bounded read used internally (for example replay chunk collection); not a page. */
  query(filters: EventQueryFilters): Promise<AnalyticsEventDTO[]>;
  /** One standard cursor page of events, ordered `timestamp DESC, eventId DESC`. */
  listEvents(
    filters: Omit<EventQueryFilters, "limit" | "cursor">,
    page: AnalyticsEventPageQuery,
  ): Promise<CursorPage<AnalyticsEventDTO>>;
  aggregate(filters: AggregationFilters): Promise<AggregationResult[]>;
  summarize(filters: AggregationFilters): Promise<AnalyticsStorageSummary>;
  listAnalyticsSessions(
    filters: Omit<ListAnalyticsSessionsOptions, "limit" | "cursor">,
    page: { limit: number; position: AnalyticsSessionCursor | null },
  ): Promise<CursorPage<AnalyticsSessionSummary>>;
  listAnalyticsPeople(filters: AnalyticsPeopleFilters): Promise<AnalyticsPersonSummary[]>;
  listErrorIssues(
    filters: ErrorIssueFilters,
    page: { limit: number; position: ErrorIssueCursor | null },
  ): Promise<CursorPage<ErrorIssue>>;
  conversionRates(filters: ConversionFilters): Promise<ConversionResult[]>;
  segmentEvents(filters: SegmentEventsInput): Promise<SegmentEventsResult>;
  listReplaySessionRefs(
    orgId: string,
    options: ListReplaySessionRefsOptions,
  ): Promise<ReplaySessionRef[]>;
  loadReplaySessionIdentities(
    orgId: string,
    sessionIds: string[],
  ): Promise<Record<string, ReplaySessionIdentity>>;
  listReplayChunkRows(orgId: string): Promise<ReplayChunkRow[]>;
  deleteReplayChunkEvents(orgId: string, eventIds: string[]): Promise<number>;
  listReplayOrgIds(): Promise<string[]>;
}

import type {
  AudienceExperiencePerformanceBinding,
  AudienceExperiencePerformanceFilters,
} from "../audiences/ports";

/** The audience-performance lookup the analytics routes expose; owned here so the barrel need not import http/. */
export type AudiencePerformanceLookup = (
  filters: AudienceExperiencePerformanceFilters,
) => Promise<AudienceExperiencePerformanceBinding[]>;
