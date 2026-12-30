import { z } from "zod";
import {
  historyActorSchema,
  historyChangeSchema,
  historyFilterQueryFields,
  resourceLifecycleSchema,
} from "./history";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * Feature flags: the wire contract.
 *
 * The server kept its own `FlagType`/`FlagStatus` string unions and the client declared `FlagRow` with
 * `type: string; status: string`, so a renamed status compiled on both sides and rendered an unstyled row at
 * runtime (CON-03). The schema is the one description of what `/api/flags` returns; the client parses it and the
 * server asserts it in a test.
 */
export const flagTypeSchema = z.enum(["boolean", "multivariate", "percentage"]);
/**
 * The flag lifecycle doubles as the serving switch: active = On (evaluate normally),
 * inactive = Off (serve offValue and ignore targeting), archived = retired (not evaluated).
 */
export const flagStatusSchema = z.enum(["active", "inactive", "archived"]);
/** Statuses an ordinary flag update may set; archiving is its own transition. */
export const flagMutableStatusSchema = z.enum(["active", "inactive"]);
export const flagRevisionActionSchema = z.enum([
  "created",
  "updated",
  "archived",
  "unarchived",
  "owner_changed",
]);
export type FlagRevisionAction = z.infer<typeof flagRevisionActionSchema>;

export type FlagType = z.infer<typeof flagTypeSchema>;
export type FlagStatus = z.infer<typeof flagStatusSchema>;
export type FlagMutableStatus = z.infer<typeof flagMutableStatusSchema>;

export const targetingRuleSchema = z.object({
  priority: z.number(),
  condition: z.unknown(),
  value: z.unknown(),
});

/** A flag as the API serialises it: dates are ISO strings on the wire, not `Date` objects. */
export const flagDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  key: z.string(),
  type: flagTypeSchema,
  description: z.string(),
  defaultValue: z.unknown(),
  /** Served to everyone while the flag is Off. Boolean and percentage flags always use false. */
  offValue: z.unknown(),
  targeting: z.array(targetingRuleSchema),
  status: flagStatusSchema,
  schemaId: z.string().nullable(),
  variantId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type FlagDto = z.infer<typeof flagDtoSchema>;

/** Public storefront metadata: safe fields only, never targeting or defaults. */
export const publicFlagSchema = z.object({
  key: z.string(),
  type: flagTypeSchema,
  status: flagStatusSchema,
  schemaId: z.string().nullable(),
  variantId: z.string().nullable(),
});

/** One page of public storefront flag metadata, ordered by key. */
export const publicFlagsPageSchema = cursorPageSchema(publicFlagSchema);

export type PublicFlag = z.infer<typeof publicFlagSchema>;

/** Why one flag evaluated the way it did, for a single subject. */
export const evaluationResultSchema = z.object({
  flagKey: z.string(),
  flagId: z.string(),
  /** A flag's value is any JSON value: boolean, string, number, or a variant payload. */
  value: z.unknown(),
  matchedRule: z.number().nullable(),
  reason: z.string(),
});

export type EvaluationResult = z.infer<typeof evaluationResultSchema>;

/** Bound the targeted-evaluation key list so one request cannot ask for an unbounded IN query. */
export const MAX_EVALUATION_FLAG_KEYS = 100;
export const MAX_EVALUATION_FLAG_KEY_LENGTH = 255;
const evaluationFlagKeyListSchema = z
  .array(z.string().min(1).max(MAX_EVALUATION_FLAG_KEY_LENGTH))
  .max(MAX_EVALUATION_FLAG_KEYS);

/** A stored evaluation, as the history endpoint returns it. */
export const evaluationRecordSchema = z.object({
  id: z.string(),
  flagId: z.string(),
  orgId: z.string(),
  /** Null only for pre-subject legacy history whose subject could not be recovered. */
  subjectKind: z.enum(["account", "session", "global"]).nullable(),
  value: z.unknown(),
  matchedRule: z.number().nullable(),
  reason: z.string(),
  schemaId: z.string().nullable(),
  variantId: z.string().nullable(),
  /** The flag configuration revision that produced this result; null only for unversioned legacy rows. */
  flagRevision: z.number().int().positive().nullable(),
  evaluatedAt: z.string(),
});

export type EvaluationRecord = z.infer<typeof evaluationRecordSchema>;

/** A batch entry: one subject's evaluations, which is what the service returns per context. */
export const evaluationBatchEntrySchema = z.object({
  subjectKind: z.enum(["account", "session", "global"]),
  evaluations: z.array(evaluationResultSchema),
});

export const evaluationResultsDtoSchema = z.object({
  evaluations: z.array(evaluationResultSchema),
});
export const evaluationBatchDtoSchema = z.object({ results: z.array(evaluationBatchEntrySchema) });
/** One page of stored evaluations, newest first (`evaluatedAt DESC, id DESC`). */
export const evaluationHistoryDtoSchema = cursorPageSchema(evaluationRecordSchema);

/** One immutable edit-history row for a flag. */
export const flagRevisionSchema = z.object({
  id: z.string(),
  flagId: z.string(),
  orgId: z.string(),
  revision: z.number().int().positive(),
  action: flagRevisionActionSchema,
  actor: historyActorSchema,
  changes: z.array(historyChangeSchema),
  snapshot: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export type FlagRevision = z.infer<typeof flagRevisionSchema>;
export const flagRevisionHistoryDtoSchema = cursorPageSchema(flagRevisionSchema);

export const flagHistoryQuerySchema = z.strictObject({
  ...historyFilterQueryFields,
  action: flagRevisionActionSchema.optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

/** A subject preview evaluates saved configuration but never records an evaluation or history row. */
export const flagPreviewInputSchema = z.strictObject({
  subject: flagsSubject(),
  pageKey: z.string().trim().max(255).optional(),
  locale: z.string().trim().max(64).optional(),
  layoutVariant: z.string().trim().max(255).optional(),
});

function flagsSubject() {
  return z.object({
    kind: z.enum(["account", "session", "global"]),
    key: z.string().trim().min(1).max(512),
  });
}

export const flagPreviewDtoSchema = z.object({
  evaluation: evaluationResultSchema,
  evaluatedRevision: z.number().int().positive(),
  status: flagStatusSchema,
  wouldServe: z.boolean(),
});

export type FlagPreviewInput = z.infer<typeof flagPreviewInputSchema>;
export type FlagPreviewDto = z.infer<typeof flagPreviewDtoSchema>;

/** The subject a caller may claim for one evaluation; the server ignores it for authenticated callers. */
export const flagEvaluationSubjectInputSchema = z.object({
  kind: z.enum(["account", "session", "global"]),
  key: z.string(),
});

const flagEvaluationContextInputSchema = z
  .object({
    subject: flagEvaluationSubjectInputSchema.partial().optional(),
  })
  .passthrough();

const flagEvaluationContextEnvelopeSchema = z
  .object({
    subject: flagEvaluationSubjectInputSchema.partial().optional(),
    context: flagEvaluationContextInputSchema.optional(),
    sessionKey: z.string().optional(),
  })
  .passthrough();

/**
 * Request body of `POST /api/flags/evaluate` and `/evaluate-batch`. Unknown fields stay in the
 * payload so the route can refuse the legacy hash/segment aliases by name.
 */
export const flagEvaluationInputSchema = z
  .object({
    subject: flagEvaluationSubjectInputSchema.partial().optional(),
    context: flagEvaluationContextInputSchema.optional(),
    /** Accepted only as an anonymous, non-authoritative rollout key. */
    sessionKey: z.string().optional(),
    flagKeys: evaluationFlagKeyListSchema.optional(),
    keys: evaluationFlagKeyListSchema.optional(),
    contexts: z.array(flagEvaluationContextEnvelopeSchema).optional(),
  })
  .passthrough();

export type FlagEvaluationInput = z.infer<typeof flagEvaluationInputSchema>;

/** Maximum length of the flag list/count search text, after trimming. */
export const MAX_FLAG_SEARCH_LENGTH = 100;
export const FLAG_LIST_DEFAULT_LIMIT = 50;
export const FLAG_LIST_MAX_LIMIT = 200;

const flagFilterQueryFields = {
  status: flagStatusSchema.optional(),
  type: flagTypeSchema.optional(),
  q: z.string().trim().max(MAX_FLAG_SEARCH_LENGTH).optional(),
  schemaId: z.union([z.literal(""), z.string().uuid()]).optional(),
};

/** Admin flag list query. Only the declared filters plus the standard page fields are accepted. */
export const flagListQuerySchema = z.strictObject({
  ...flagFilterQueryFields,
  ...pageQueryFields({
    defaultLimit: FLAG_LIST_DEFAULT_LIMIT,
    maxLimit: FLAG_LIST_MAX_LIMIT,
  }),
});

/** Admin flag count query: the list's filters, without page fields. */
export const flagCountQuerySchema = z.strictObject({
  ...flagFilterQueryFields,
});

/** Exact total for the same tenant and filters as the flag list. */
export const flagCountSchema = z.strictObject({
  total: z.number().int().nonnegative(),
});

/** Public flag list query: standard page fields only. */
export const publicFlagListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

/** Evaluation history query: date range and subject-kind filter plus the standard page fields. */
export const evaluationListQuerySchema = z.strictObject({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  subjectKind: z.enum(["account", "session", "global"]).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

/** One page of admin flags, ordered by key. */
export const flagsPageSchema = cursorPageSchema(flagDtoSchema);

export type EvaluationBatchEntry = z.infer<typeof evaluationBatchEntrySchema>;

/** A route's method, path and response schema — the shape every family's table uses. */
export type RouteDescriptor<Response> = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /** Optional strict query schema; page routes use it to bind filters and `limit`/`cursor`. */
  query?: z.ZodTypeAny;
  /** The schema the response body must satisfy; the server route and the client both parse with it. */
  response: Response;
};

/** The anonymous SSE ticket: a short-lived signed credential and how long it is good for. */
export const flagStreamTicketSchema = z.object({
  ticket: z.string().min(1),
  expiresIn: z.number().int().positive(),
});

export type FlagStreamTicket = z.infer<typeof flagStreamTicketSchema>;
/**
 * The flags routes, as one declaration each of method, path and response (CON-03).
 *
 * The finding's deliverable: a descriptor the **server route** imports for its response shape and the **client** parses with.
 * Every path is here — a half-populated table leaves `flagsRoutes` half-derived, which is worse than neither — and keys are
 * per-method where one path serves several verbs (`GET /api/flags/:id` and `PUT /api/flags/:id` are different responses).
 */
export const flagsRouteTable = {
  list: {
    method: "GET",
    path: "/api/flags",
    query: flagListQuerySchema,
    response: flagsPageSchema,
  },
  count: {
    method: "GET",
    path: "/api/flags/count",
    query: flagCountQuerySchema,
    response: flagCountSchema,
  },
  create: { method: "POST", path: "/api/flags", response: flagDtoSchema },
  publicList: {
    method: "GET",
    path: "/api/flags/public",
    query: publicFlagListQuerySchema,
    response: publicFlagsPageSchema,
  },
  byId: { method: "GET", path: "/api/flags/:id", response: flagDtoSchema },
  update: { method: "PUT", path: "/api/flags/:id", response: flagDtoSchema },
  // DELETE archives and returns the flag, not a delete envelope: the resource still exists, only its status changes.
  archive: { method: "DELETE", path: "/api/flags/:id", response: flagDtoSchema },
  streamTicket: {
    method: "POST",
    path: "/api/flags/stream/ticket",
    response: flagStreamTicketSchema,
  },
  evaluate: { method: "POST", path: "/api/flags/evaluate", response: evaluationResultsDtoSchema },
  evaluateBatch: {
    method: "POST",
    path: "/api/flags/evaluate-batch",
    response: evaluationBatchDtoSchema,
  },
  evaluations: {
    method: "GET",
    path: "/api/flags/:id/evaluations",
    query: evaluationListQuerySchema,
    response: evaluationHistoryDtoSchema,
  },
  history: {
    method: "GET",
    path: "/api/flags/:id/history",
    query: flagHistoryQuerySchema,
    response: flagRevisionHistoryDtoSchema,
  },
  lifecycle: {
    method: "GET",
    path: "/api/flags/:id/lifecycle",
    response: resourceLifecycleSchema,
  },
  preview: {
    method: "POST",
    path: "/api/flags/:id/preview",
    response: flagPreviewDtoSchema,
  },
  unarchive: {
    method: "POST",
    path: "/api/flags/:id/unarchive",
    response: flagDtoSchema,
  },
  owner: {
    method: "PUT",
    path: "/api/flags/:id/owner",
    response: resourceLifecycleSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

/** Concrete paths built from the table, so a client cannot spell one the table does not name. */
export const flagsRoutes = {
  list: flagsRouteTable.list.path,
  count: flagsRouteTable.count.path,
  public: flagsRouteTable.publicList.path,
  byId: (id: string) => `/api/flags/${encodeURIComponent(id)}`,
  evaluate: flagsRouteTable.evaluate.path,
  evaluations: (id: string) => `/api/flags/${encodeURIComponent(id)}/evaluations`,
  history: (id: string) => `/api/flags/${encodeURIComponent(id)}/history`,
  lifecycle: (id: string) => `/api/flags/${encodeURIComponent(id)}/lifecycle`,
  preview: (id: string) => `/api/flags/${encodeURIComponent(id)}/preview`,
  unarchive: (id: string) => `/api/flags/${encodeURIComponent(id)}/unarchive`,
  owner: (id: string) => `/api/flags/${encodeURIComponent(id)}/owner`,
} as const;
