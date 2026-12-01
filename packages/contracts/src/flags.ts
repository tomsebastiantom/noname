import { z } from "zod";

/**
 * Feature flags: the wire contract.
 *
 * The server kept its own `FlagType`/`FlagStatus` string unions and the client declared `FlagRow` with
 * `type: string; status: string`, so a renamed status compiled on both sides and rendered an unstyled row at
 * runtime (CON-03). The schema is the one description of what `/api/flags` returns; the client parses it and the
 * server asserts it in a test.
 */
export const flagTypeSchema = z.enum(["boolean", "multivariate", "percentage"]);
export const flagStatusSchema = z.enum(["active", "inactive", "archived"]);

export type FlagType = z.infer<typeof flagTypeSchema>;
export type FlagStatus = z.infer<typeof flagStatusSchema>;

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

export const publicFlagsSchema = z.array(publicFlagSchema);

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
export const evaluationHistoryDtoSchema = z.array(evaluationRecordSchema);

export type EvaluationBatchEntry = z.infer<typeof evaluationBatchEntrySchema>;

/** A route's method, path and response schema — the shape every family's table uses. */
export type RouteDescriptor<Response> = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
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
  list: { method: "GET", path: "/api/flags", response: flagDtoSchema.array() },
  create: { method: "POST", path: "/api/flags", response: flagDtoSchema },
  publicList: { method: "GET", path: "/api/flags/public", response: publicFlagSchema.array() },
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
    response: evaluationHistoryDtoSchema,
  },
} as const satisfies Record<string, RouteDescriptor<z.ZodTypeAny>>;

/** Concrete paths built from the table, so a client cannot spell one the table does not name. */
export const flagsRoutes = {
  list: flagsRouteTable.list.path,
  public: flagsRouteTable.publicList.path,
  byId: (id: string) => `/api/flags/${encodeURIComponent(id)}`,
  evaluate: flagsRouteTable.evaluate.path,
  evaluations: (id: string) => `/api/flags/${encodeURIComponent(id)}/evaluations`,
} as const;
