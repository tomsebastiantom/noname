import type {
  AggregationResult,
  AnalyticsEvent,
  AnalyticsEventSource,
  AudienceBindingPerformance,
  AudiencePerformanceSampleStatus,
  AudiencePerformanceSummary,
  ConversionResult,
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
  from?: Date;
  to?: Date;
  sessionId?: string;
  /** When set, restricts results to these session ids (query-time replay user filter). */
  sessionIds?: string[];
  schemaId?: string;
  variantId?: string;
  limit?: number;
  offset?: number;
}

export interface ReplayUserFilter {
  userId?: string;
  userEmail?: string;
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
  conversionRates(filters: ConversionFilters): Promise<ConversionResult[]>;
  segmentEvents(filters: SegmentEventsInput): Promise<SegmentEventsResult>;
  /** Sessions where any event (or user_identified) carries the user — O1 stitch at read time. */
  listReplaySessionIdsForUser(orgId: string, filter: ReplayUserFilter): Promise<string[]>;
  /** The org's replay sessions, most recently active first — the list's page selection, before any chunk rows are read. */
  listReplaySessionIds(
    orgId: string,
    options: { limit: number; from?: Date; to?: Date },
  ): Promise<string[]>;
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

export interface AnalyticsService {
  track(orgId: string, input: TrackEventInput): Promise<{ eventId: string; accepted: boolean }>;
  trackBatch(
    orgId: string,
    inputs: TrackEventInput[],
  ): Promise<Array<{ eventId: string; accepted: boolean }>>;
  ingestServerEvent(eventType: string, data: Record<string, unknown>): Promise<void>;
  query(filters: EventQueryFilters): Promise<AnalyticsEventDTO[]>;
  aggregate(filters: AggregationFilters): Promise<AggregationResult[]>;
  conversionRates(filters: ConversionFilters): Promise<ConversionResult[]>;
  segmentEvents(filters: SegmentEventsInput): Promise<SegmentEventsResult>;
  listReplaySessionIdsForUser(orgId: string, filter: ReplayUserFilter): Promise<string[]>;
  listReplaySessionIds(
    orgId: string,
    options: { limit: number; from?: Date; to?: Date },
  ): Promise<string[]>;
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
