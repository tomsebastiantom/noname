import { z } from "zod";
import { SPAN_ID_RE, TRACE_ID_RE } from "./analytics-spans";
import type { RouteDescriptor } from "./flags";
import { cursorPageWithPreviousSchema, pageQueryFields } from "./pagination";
import { OBSERVABILITY_SESSION_ID_RE } from "./observability-ids";

/** The closed span-kind vocabulary of the product span store (`observability_spans`). */
export const OBSERVABILITY_SPAN_KINDS = [
  "page_load",
  "action",
  "fetch",
  "server",
  "client",
  "internal",
  "producer",
  "consumer",
] as const;

/**
 * The closed safe-attribute allowlist of the product span store. Browser/server sanitizers drop
 * anything outside it before a row is written, and readers apply the same list again (defense in
 * depth) so an out-of-vocabulary key can never reach an admin screen.
 */
export const STORED_SPAN_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set<string>([
  "org.id",
  "user.id",
  "session.id",
  "request.id",
  "http.method",
  "http.request.method",
  "http.response.status_code",
  "http.status_code",
  "http.route",
  "error.type",
  "db.system",
  "db.system.name",
  "db.operation",
  "db.operation.name",
  "db.sql.table",
  "db.collection.name",
  "db.rows_affected",
  "db.rows_returned",
  "messaging.system",
  "messaging.destination.name",
  "bullmq.queue",
  "bullmq.job.name",
  "bullmq.job.id",
  "bullmq.attempt",
  "bullmq.publish.count",
  "action.name",
  "page.key",
]);

export const observabilitySpanKindSchema = z.enum(OBSERVABILITY_SPAN_KINDS);

export const OBSERVABILITY_REQUEST_OUTCOMES = ["ok", "error", "rejected"] as const;
export const requestOutcomeSchema = z.enum(OBSERVABILITY_REQUEST_OUTCOMES);

export const requestSpanStatusSchema = z.enum(["ok", "error"]);

/**
 * One span of a trace. `startOffsetMs` is relative to the trace start (never a raw clock), `depth`
 * is the span's distance from its detached root, and `attributes` carries only the stored allowlist
 * (raw URLs, SQL text, bind values, exception text and arbitrary attributes are never stored).
 */
export const requestSpanSchema = z.strictObject({
  spanId: z.string().regex(SPAN_ID_RE),
  parentSpanId: z.string().regex(SPAN_ID_RE).nullable(),
  depth: z.number().int().nonnegative(),
  startOffsetMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  service: z.string(),
  kind: observabilitySpanKindSchema,
  name: z.string(),
  status: requestSpanStatusSchema,
  outcome: requestOutcomeSchema,
  route: z.string().nullable(),
  requestId: z.string().nullable(),
  sessionId: z.string().nullable(),
  attributes: z.record(z.string(), z.string()),
});

/**
 * Per-trace aggregate over `observability_spans FINAL`: root = the null-parent span first then the
 * earliest one; outcome = the worst span outcome (error, then rejected, then ok); route = the root
 * route, falling back to the earliest route carried by any span (a browser action root has no
 * route while its server fetch does).
 */
export const requestTraceSummarySchema = z.strictObject({
  traceId: z.string().regex(TRACE_ID_RE),
  rootSpanId: z.string().regex(SPAN_ID_RE),
  rootName: z.string(),
  rootService: z.string(),
  route: z.string().nullable(),
  outcome: requestOutcomeSchema,
  status: requestSpanStatusSchema,
  startTime: z.string(),
  durationMs: z.number().nonnegative(),
  spanCount: z.number().int().nonnegative(),
  sessionId: z.string().nullable(),
  userId: z.string().nullable(),
  requestId: z.string().nullable(),
});

export const requestTracePageSchema = cursorPageWithPreviousSchema(requestTraceSummarySchema);

/** The server's explicit, documented cap on the spans returned for one trace (never a silent cap). */
export const REQUEST_TRACE_SPAN_CAP = 1_000;

export const requestTraceDetailSchema = z.strictObject({
  summary: requestTraceSummarySchema,
  spans: z.array(requestSpanSchema),
  /** `true` when the trace has more stored spans than the explicit server cap. */
  truncated: z.boolean(),
  /** Total stored spans for the trace, including spans omitted by the cap. */
  spanCount: z.number().int().nonnegative(),
});

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const requiredText = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(160));

const optionalFilter = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(160).optional());

const optionalDuration = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().nonnegative().max(86_400_000).optional(),
);

const optionalTraceId = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .regex(TRACE_ID_RE, "traceId must be a 32-character lowercase W3C trace id")
    .optional(),
);

const optionalSessionId = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .regex(OBSERVABILITY_SESSION_ID_RE, "sessionId must be a valid non-nil UUID")
    .optional(),
);

/**
 * `from`/`to` are concrete and required: the Requests list is a bounded read over a window (max
 * 30 days, validated by the route), never an unbounded scan of the span table.
 */
/** The shared filter fields of every trace-summary read (list and session-scoped). */
export const requestListFilterFields = {
  from: requiredText,
  to: requiredText,
  outcome: z.preprocess(emptyToUndefined, requestOutcomeSchema.optional()),
  route: optionalFilter,
  minDurationMs: optionalDuration,
  maxDurationMs: optionalDuration,
  traceId: optionalTraceId,
  sessionId: optionalSessionId,
};

export const requestListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 25, maxLimit: 100 }),
  ...requestListFilterFields,
});

/** Optional window on the trace detail; the trace id itself is the mandatory selector. */
export const requestTraceDetailQuerySchema = z.strictObject({
  from: optionalFilter,
  to: optionalFilter,
});

export const observabilityRequestsRouteTable = {
  requests: {
    method: "GET",
    path: "/api/observability/requests",
    response: requestTracePageSchema,
  },
  requestTrace: {
    method: "GET",
    path: "/api/observability/requests/:traceId",
    response: requestTraceDetailSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

export const observabilityRequestsRoutes = {
  list: observabilityRequestsRouteTable.requests.path,
  detail: (traceId: string) => `/api/observability/requests/${encodeURIComponent(traceId)}`,
} as const;

export type RequestOutcome = z.infer<typeof requestOutcomeSchema>;
export type RequestSpan = z.infer<typeof requestSpanSchema>;
export type RequestTraceSummary = z.infer<typeof requestTraceSummarySchema>;
export type RequestTracePage = z.infer<typeof requestTracePageSchema>;
export type RequestTraceDetail = z.infer<typeof requestTraceDetailSchema>;
export type RequestListQuery = z.infer<typeof requestListQuerySchema>;
export type RequestTraceDetailQuery = z.infer<typeof requestTraceDetailQuerySchema>;
