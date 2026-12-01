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

export interface ReplaySessionIdentity {
  userId: string | null;
  userEmail: string | null;
  identifiedMidSession: boolean;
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
  loadReplaySessionIdentities(
    orgId: string,
    sessionIds: string[],
  ): Promise<Record<string, ReplaySessionIdentity>>;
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
  loadReplaySessionIdentities(
    orgId: string,
    sessionIds: string[],
  ): Promise<Record<string, ReplaySessionIdentity>>;
}

import type {
  AudienceExperiencePerformanceBinding,
  AudienceExperiencePerformanceFilters,
} from "../audiences/ports";

/** The audience-performance lookup the analytics routes expose; owned here so the barrel need not import http/. */
export type AudiencePerformanceLookup = (
  filters: AudienceExperiencePerformanceFilters,
) => Promise<AudienceExperiencePerformanceBinding[]>;
