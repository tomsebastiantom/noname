import { z } from "zod";
import type { RouteDescriptor } from "./flags";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * The analytics query surface: events, aggregations, conversion rates and segment events (CON-03).
 *
 * These four answered raw domain objects. The shared attribution dimensions are declared once here and extended by the shapes that
 * carry them, which is what keeps `analyticsEventSchema` and `segmentClusterSchema` from drifting apart field by field.
 */
export const experienceAttributionDimensionsSchema = z.object({
  audienceKey: z.string().nullable(),
  audienceDefinitionVersion: z.number().int().nullable(),
  bindingId: z.string().nullable(),
  bindingVersion: z.number().int().nullable(),
  decisionId: z.string().nullable(),
  pageKey: z.string().nullable(),
  locale: z.string().nullable(),
});

export type ExperienceAttributionDimensions = z.infer<typeof experienceAttributionDimensionsSchema>;

export type AnalyticsEventSource = z.infer<typeof analyticsEventSchema>["eventSource"];

export const analyticsEventSchema = experienceAttributionDimensionsSchema.extend({
  eventId: z.string(),
  orgId: z.string(),
  eventType: z.string(),
  eventSource: z.enum(["server", "frontend"]),
  // The wire carries an ISO string; the domain's `Date` is serialized before this runs.
  timestamp: z.string(),
  sessionId: z.string(),
  schemaId: z.string().nullable(),
  variantId: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()),
});

/** One page of events, in the shared `{ items, nextCursor }` envelope. */
export const analyticsEventsSchema = cursorPageSchema(analyticsEventSchema);

const emptyQueryValue = (value: unknown) => (value === "" ? undefined : value);

const optionalDimension = z.preprocess(emptyQueryValue, z.string().min(1).optional());

/** Optional non-negative safe-integer dimension (`audienceDefinitionVersion`, `bindingVersion`). */
const optionalVersionDimension = z.preprocess(
  emptyQueryValue,
  z
    .union([z.string().regex(/^(0|[1-9]\d*)$/, "must be a non-negative integer"), z.number().int()])
    .transform(Number)
    .refine((value) => Number.isSafeInteger(value) && value >= 0, "must be a non-negative integer")
    .optional(),
);

/**
 * Query contract of `GET /api/analytics/events`: domain filters + shared `limit`/`cursor`.
 *
 * Strict on purpose: the old `offset` (and every other stray page parameter) is a 400, not a
 * silently ignored compatibility knob. Filters participate in the cursor fingerprint.
 */
export const analyticsEventsQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
  /**
   * Accepted but never trusted: tenancy always comes from the authenticated request context.
   * Kept in the shape so a caller that echoes its org id is not rejected for an unrelated filter.
   */
  orgId: z.string().optional(),
  eventType: optionalDimension,
  eventSource: z.preprocess(emptyQueryValue, z.enum(["server", "frontend"]).optional()),
  from: optionalDimension,
  to: optionalDimension,
  sessionId: optionalDimension,
  schemaId: optionalDimension,
  variantId: optionalDimension,
  audienceKey: optionalDimension,
  audienceDefinitionVersion: optionalVersionDimension,
  bindingId: optionalDimension,
  bindingVersion: optionalVersionDimension,
  decisionId: optionalDimension,
  pageKey: optionalDimension,
  locale: optionalDimension,
});

export type AnalyticsEventsQuery = z.infer<typeof analyticsEventsQuerySchema>;

export const aggregationResultSchema = z.object({
  key: z.string(),
  count: z.number().int().nonnegative(),
});

export const aggregationResultsSchema = z.array(aggregationResultSchema);

export const conversionResultSchema = z.object({
  variantId: z.string().nullable(),
  impressions: z.number().int().nonnegative(),
  conversions: z.number().int().nonnegative(),
  // A rate, so bounded — the same invariant the performance aggregate enforces.
  rate: z.number().min(0).max(1),
});

export const conversionResultsSchema = z.array(conversionResultSchema);

export type SegmentCluster = z.infer<typeof segmentClusterSchema>;

export const segmentClusterSchema = experienceAttributionDimensionsSchema.extend({
  eventType: z.string(),
  schemaId: z.string().nullable(),
  variantId: z.string().nullable(),
  count: z.number().int().nonnegative(),
  avgMeta: z.record(z.string(), z.number()),
});

export const segmentEventsResultSchema = z.object({
  clusters: z.array(segmentClusterSchema),
  totalEvents: z.number().int().nonnegative(),
});

export type AnalyticsEvent = z.infer<typeof analyticsEventSchema>;
export type AggregationResult = z.infer<typeof aggregationResultSchema>;
export type ConversionResult = z.infer<typeof conversionResultSchema>;
export type SegmentEventsResult = z.infer<typeof segmentEventsResultSchema>;

/** The query routes, as descriptors. */
export const analyticsQueryRouteTable = {
  events: { method: "GET", path: "/api/analytics/events", response: analyticsEventsSchema },
  aggregations: {
    method: "GET",
    path: "/api/analytics/aggregations",
    response: aggregationResultsSchema,
  },
  conversions: {
    method: "GET",
    path: "/api/analytics/conversions",
    response: conversionResultsSchema,
  },
  segmentEvents: {
    method: "POST",
    path: "/api/analytics/segment-events",
    response: segmentEventsResultSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

/**
 * Ingest acknowledgements (CON-03).
 *
 * These used to echo the stored rows (`{ accepted, events }`) — an internal echo published as wire shape, where `accepted`
 * duplicated `events.length`. They are now a minimal ack: a count when rows were written, a boolean when one was. Nothing reads
 * the body, and freezing the echo would have made it permanent.
 */
export const ingestAckCountSchema = z
  .object({
    accepted: z.number().int().nonnegative(),
  })
  .strict();

export const ingestAckFlagSchema = z
  .object({
    // A 201 cannot mean "not accepted"; the literal keeps a future `false` from being a valid ack.
    accepted: z.literal(true),
  })
  .strict();

/** The chunk body of `POST /api/analytics/replay`; JSON or gzip-compressed JSON. */
export const replayIngestBodySchema = z
  .object({
    sessionId: z.string().optional(),
    timestamp: z.number().optional(),
    events: z.array(z.unknown()).optional(),
  })
  .passthrough();

export type ReplayIngestBody = z.infer<typeof replayIngestBodySchema>;

export const analyticsIngestRouteTable = {
  events: { method: "POST", path: "/api/analytics/track", response: ingestAckCountSchema },
  reports: { method: "POST", path: "/api/analytics/error", response: ingestAckCountSchema },
  chunk: { method: "POST", path: "/api/analytics/replay", response: ingestAckFlagSchema },
  // A span ingest writes N spans, so its ack is the count.
  spans: { method: "POST", path: "/api/analytics/spans", response: ingestAckCountSchema },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

/** The query surface's paths, beside its shapes (CON-01). */
export const analyticsQueryRoutes = {
  events: analyticsQueryRouteTable.events.path,
  aggregations: analyticsQueryRouteTable.aggregations.path,
  conversions: analyticsQueryRouteTable.conversions.path,
  segmentEvents: analyticsQueryRouteTable.segmentEvents.path,
} as const;

/** The ingest surface's paths. */
export const analyticsIngestRoutes = {
  events: analyticsIngestRouteTable.events.path,
  reports: analyticsIngestRouteTable.reports.path,
  chunk: analyticsIngestRouteTable.chunk.path,
  spans: analyticsIngestRouteTable.spans.path,
} as const;
