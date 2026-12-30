import { z } from "zod";
import { REPLAY_CHUNK_KEY_RE, replayRetentionPolicySchema } from "./analytics-replay";
import type { RouteDescriptor } from "./flags";
import { OBSERVABILITY_SESSION_ID_RE } from "./observability-ids";
import { ERROR_ISSUE_FINGERPRINT_RE, errorOccurrenceSchema } from "./observability-errors";
import {
  requestListFilterFields,
  requestOutcomeSchema,
  requestTraceSummarySchema,
} from "./observability-requests";
import { cursorPageWithPreviousSchema, pageQueryFields } from "./pagination";

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const requiredText = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(160));

const optionalFilter = z.preprocess(emptyToUndefined, z.string().trim().min(1).max(160).optional());

export const OBSERVABILITY_SESSION_DEFAULT_LIMIT = 50;
export const OBSERVABILITY_SESSION_MAX_LIMIT = 100;

/**
 * One session row. Identity is resolved server-side (latest verified user id from spans or
 * occurrences, then analytics meta; directory email/display name only through the authorized
 * resolver). Every count is permission-gated: a field absent from the row means "this caller may
 * not read that count", never zero — restricted counts are omitted, not invented.
 */
export const sessionSummarySchema = z.strictObject({
  sessionId: z.string().regex(OBSERVABILITY_SESSION_ID_RE),
  userId: z.string().nullable(),
  userEmail: z.string().nullable(),
  userDisplayName: z.string().nullable(),
  firstTimestamp: z.string(),
  lastTimestamp: z.string(),
  durationMs: z.number().int().nonnegative(),
  /** analytics:view — product events (replay chunks excluded). */
  eventCount: z.number().int().nonnegative().optional(),
  /** analytics:view — distinct product page keys. */
  pageCount: z.number().int().nonnegative().optional(),
  /** analytics:view — stored error occurrences in the window. */
  errorCount: z.number().int().nonnegative().optional(),
  /** traces:view — distinct trace ids with a stored span for the session in the window. */
  requestCount: z.number().int().nonnegative().optional(),
  /** session:replay — whether stored replay chunk rows exist for the session. */
  hasRecording: z.boolean().optional(),
});

export const sessionPageSchema = cursorPageWithPreviousSchema(sessionSummarySchema);

export const sessionReplayChunkSchema = z.strictObject({
  eventId: z.string(),
  timestamp: z.string(),
  storageKey: z.string().regex(REPLAY_CHUNK_KEY_RE).nullable(),
  bytes: z.number().int().nonnegative().nullable(),
  /** `true` when the chunk timestamp is past the tenant's retention window. */
  expired: z.boolean(),
});

/**
 * Replay references for the detail screen (session:replay only). Chunk metadata and the retention
 * policy travel together; no per-row blob existence probe is made on the read path.
 */
export const sessionReplaySchema = z.strictObject({
  retention: replayRetentionPolicySchema,
  chunkCount: z.number().int().nonnegative(),
  expiredChunkCount: z.number().int().nonnegative(),
  chunks: z.array(sessionReplayChunkSchema),
});

export const sessionDetailSchema = z.strictObject({
  session: sessionSummarySchema,
  window: z.strictObject({ from: z.string(), to: z.string() }),
  /** What the caller may read for this session; a false section is explained, never counted. */
  sections: z.strictObject({
    timeline: z.boolean(),
    errors: z.boolean(),
    requests: z.boolean(),
    replay: z.boolean(),
  }),
  /** Present only for a caller with session:replay. */
  replay: sessionReplaySchema.optional(),
});

/**
 * One timeline entry: a product analytics event, an error occurrence, or a single request marker
 * for a trace (never one marker per span). Replay chunks and legacy `frontend.error` rows are
 * excluded from product events; occurrences come from the unified occurrence store FINAL.
 */
export const sessionTimelineEventSchema = z.strictObject({
  kind: z.literal("event"),
  id: z.string(),
  timestamp: z.string(),
  eventType: z.string(),
  pageKey: z.string().nullable(),
  meta: z.record(z.string(), z.unknown()),
});

export const sessionTimelineErrorSchema = z.strictObject({
  kind: z.literal("error"),
  id: z.string(),
  timestamp: z.string(),
  issueId: z.string().regex(ERROR_ISSUE_FINGERPRINT_RE),
  type: z.string(),
  message: z.string(),
  service: z.string(),
  route: z.string().nullable(),
  httpStatus: z.number().int().nullable(),
  traceId: z.string().nullable(),
});

export const sessionTimelineRequestSchema = z.strictObject({
  kind: z.literal("request"),
  id: z.string(),
  timestamp: z.string(),
  traceId: z.string(),
  rootName: z.string(),
  rootService: z.string(),
  route: z.string().nullable(),
  outcome: requestOutcomeSchema,
  durationMs: z.number().nonnegative(),
  spanCount: z.number().int().nonnegative(),
});

export const sessionTimelineEntrySchema = z.discriminatedUnion("kind", [
  sessionTimelineEventSchema,
  sessionTimelineErrorSchema,
  sessionTimelineRequestSchema,
]);

export const sessionTimelinePageSchema = cursorPageWithPreviousSchema(sessionTimelineEntrySchema);

export const sessionErrorsPageSchema = cursorPageWithPreviousSchema(errorOccurrenceSchema);

export const sessionRequestsPageSchema = cursorPageWithPreviousSchema(requestTraceSummarySchema);

export const sessionsQuerySchema = z.strictObject({
  ...pageQueryFields({
    defaultLimit: OBSERVABILITY_SESSION_DEFAULT_LIMIT,
    maxLimit: OBSERVABILITY_SESSION_MAX_LIMIT,
  }),
  from: requiredText,
  to: requiredText,
  /** Session UUID, verified user id, or an email the server resolves through the directory. */
  q: optionalFilter,
});

export const sessionDetailQuerySchema = z.strictObject({
  from: requiredText,
  to: requiredText,
});

export const sessionTimelineQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
  from: requiredText,
  to: requiredText,
});

export const sessionErrorsQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
  from: requiredText,
  to: requiredText,
});

const { sessionId: _sessionId, ...sessionRequestFilterFields } = requestListFilterFields;

export const sessionRequestsQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 25, maxLimit: 100 }),
  ...sessionRequestFilterFields,
});

export const observabilitySessionsRouteTable = {
  sessions: {
    method: "GET",
    path: "/api/observability/sessions",
    response: sessionPageSchema,
  },
  session: {
    method: "GET",
    path: "/api/observability/sessions/:sessionId",
    response: sessionDetailSchema,
  },
  timeline: {
    method: "GET",
    path: "/api/observability/sessions/:sessionId/timeline",
    response: sessionTimelinePageSchema,
  },
  errors: {
    method: "GET",
    path: "/api/observability/sessions/:sessionId/errors",
    response: sessionErrorsPageSchema,
  },
  requests: {
    method: "GET",
    path: "/api/observability/sessions/:sessionId/requests",
    response: sessionRequestsPageSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

export const observabilitySessionsRoutes = {
  list: observabilitySessionsRouteTable.sessions.path,
  session: (sessionId: string) => `/api/observability/sessions/${encodeURIComponent(sessionId)}`,
  timeline: (sessionId: string) =>
    `/api/observability/sessions/${encodeURIComponent(sessionId)}/timeline`,
  errors: (sessionId: string) =>
    `/api/observability/sessions/${encodeURIComponent(sessionId)}/errors`,
  requests: (sessionId: string) =>
    `/api/observability/sessions/${encodeURIComponent(sessionId)}/requests`,
} as const;

export type SessionSummary = z.infer<typeof sessionSummarySchema>;
export type SessionPage = z.infer<typeof sessionPageSchema>;
export type SessionReplayChunk = z.infer<typeof sessionReplayChunkSchema>;
export type SessionReplay = z.infer<typeof sessionReplaySchema>;
export type SessionDetail = z.infer<typeof sessionDetailSchema>;
export type SessionTimelineEvent = z.infer<typeof sessionTimelineEventSchema>;
export type SessionTimelineError = z.infer<typeof sessionTimelineErrorSchema>;
export type SessionTimelineRequest = z.infer<typeof sessionTimelineRequestSchema>;
export type SessionTimelineEntry = z.infer<typeof sessionTimelineEntrySchema>;
export type SessionTimelinePage = z.infer<typeof sessionTimelinePageSchema>;
export type SessionErrorsPage = z.infer<typeof sessionErrorsPageSchema>;
export type SessionRequestsPage = z.infer<typeof sessionRequestsPageSchema>;
export type SessionsQuery = z.infer<typeof sessionsQuerySchema>;
export type SessionDetailQuery = z.infer<typeof sessionDetailQuerySchema>;
export type SessionTimelineQuery = z.infer<typeof sessionTimelineQuerySchema>;
export type SessionErrorsQuery = z.infer<typeof sessionErrorsQuerySchema>;
export type SessionRequestsQuery = z.infer<typeof sessionRequestsQuerySchema>;
