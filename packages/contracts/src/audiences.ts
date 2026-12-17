import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * Audience definitions and their rule conditions, as they cross the HTTP boundary (CON-03).
 *
 * The client declared `AudienceDefinition`, `AudienceDefinitionVersion`, `AudienceCondition` and friends by hand, field for field,
 * and read them through `apiFetchData`'s cast — so a renamed `activeVersion` or a new status compiled on both sides and rendered
 * an empty row. The server's `Date` fields become ISO strings here, which is what the wire actually carries.
 */
export const audienceOperatorSchema = z.enum([
  "equals",
  "notEquals",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
]);

export type AudienceOperator = z.infer<typeof audienceOperatorSchema>;

export const audienceFieldTypeSchema = z.enum(["string", "number", "boolean", "date"]);

export type AudienceFieldType = z.infer<typeof audienceFieldTypeSchema>;

export const registeredActivityFieldSchema = z.object({
  type: audienceFieldTypeSchema,
  operators: z.array(audienceOperatorSchema),
});

export const registeredActivityTypeSchema = z.object({
  type: z.string(),
  version: z.number(),
  description: z.string().optional(),
  fields: z.record(z.string(), registeredActivityFieldSchema),
});

export type RegisteredActivityField = z.infer<typeof registeredActivityFieldSchema>;
export type RegisteredActivityType = z.infer<typeof registeredActivityTypeSchema>;

/** A rule condition tree: recursive, because `all`/`any` nest. */
export type AudienceCondition =
  | { all: AudienceCondition[] }
  | { any: AudienceCondition[] }
  | { field: string; operator: AudienceOperator; value?: unknown };

export const audienceConditionSchema: z.ZodType<AudienceCondition> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(audienceConditionSchema) }),
    z.object({ any: z.array(audienceConditionSchema) }),
    z.object({
      field: z.string(),
      operator: audienceOperatorSchema,
      value: z.unknown().optional(),
    }),
  ]),
);

export const audienceExpirySchema = z.union([
  z.object({ afterMs: z.number() }),
  z.object({
    untilRevoked: z.literal(true),
    // The revocation trigger: stripping it would silently turn "revoke when this happens" into "never revoke".
    revokedBy: z.object({
      activityType: z.string(),
      activityVersion: z.number(),
      condition: audienceConditionSchema,
    }),
  }),
  // Empty is the only legal expiry for `action: "remove"`.
  z.record(z.string(), z.never()),
]);

export type AudienceExpiry = z.infer<typeof audienceExpirySchema>;

export const audienceDefinitionVersionSchema = z.object({
  orgId: z.string(),
  audienceKey: z.string(),
  version: z.number(),
  activityType: z.string(),
  activityVersion: z.number(),
  condition: audienceConditionSchema,
  action: z.enum(["assign", "remove"]),
  expiry: audienceExpirySchema,
  status: z.enum(["draft", "active", "superseded"]),
  createdBy: z.string(),
  createdAt: z.string(),
  activatedAt: z.string().nullable().optional(),
});

export const audienceDefinitionSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  key: z.string(),
  status: z.enum(["draft", "active", "disabled", "archived"]),
  activeVersion: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  versions: z.array(audienceDefinitionVersionSchema),
});

/**
 * The request body for creating an audience version — the shape the route used to cast (`as string`, `as never`).
 *
 * Derived from the version schema's own fields: re-spelling them would be the same duplication this contract exists to remove.
 */
export const createAudienceVersionInputSchema = audienceDefinitionVersionSchema.pick({
  activityType: true,
  activityVersion: true,
  condition: true,
  action: true,
  expiry: true,
});

/** A page/variant binding that turns an audience match into a served experience. */
/**
 * The longest attribution window a binding may declare.
 *
 * Declared here because it is a **wire** bound — the client validates it before sending, the server's domain enforces the same
 * number, and the catalog action offers it. One number, three consumers; the domain re-exports this constant.
 */
export const MAX_AUDIENCE_ATTRIBUTION_WINDOW_DAYS = 30;

export const experienceBindingInputSchema = z.object({
  pageKey: z.string().min(1),
  locale: z.string().nullable().optional(),
  schemaId: z.string().min(1),
  variantId: z.string().min(1),
  goalEvent: z.string().min(1),
  // Fractional days are legal (the column is numeric(14,12) and the normalizer preserves them); the upper bound is shared.
  attributionWindowDays: z.number().finite().positive().max(MAX_AUDIENCE_ATTRIBUTION_WINDOW_DAYS),
});

export const experienceBindingSchema = experienceBindingInputSchema.extend({
  id: z.string(),
  orgId: z.string(),
  audienceKey: z.string(),
  version: z.number(),
  status: z.enum(["draft", "active", "superseded"]),
  createdBy: z.string(),
  createdAt: z.string(),
  activatedAt: z.string().nullable().optional(),
});

export const experienceBindingsPageSchema = cursorPageSchema(experienceBindingSchema);
export const experienceBindingListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

export type ExperienceBinding = z.infer<typeof experienceBindingSchema>;
export type ExperienceBindingInput = z.infer<typeof experienceBindingInputSchema>;

/** What `validateVersion` answers: whether the rule parses, and (when a sample is supplied) whether it matches. */
export const audienceVersionValidationSchema = z.object({
  valid: z.boolean(),
  matches: z.boolean().optional(),
});

/**
 * The body of a version-validation request.
 *
 * `sample` is deliberately free-form: a domain activity comes from the activity registry, which the catalogue owns, and typing it
 * here would duplicate the registry's model in transport. The route adds `orgId` from the session, never from the body.
 */
export type AudienceVersionValidation = z.infer<typeof audienceVersionValidationSchema>;

export const audienceActivitySampleSchema = z.object({
  activityId: z.string().min(1),
  type: z.string().min(1),
  version: z.number().int().positive(),
  subjectUserId: z.string().nullable().optional(),
  // The wire carries an ISO string; the domain needs a Date. Coercion here removes the cast at the route.
  occurredAt: z.coerce.date(),
  facts: z.record(z.string(), z.unknown()),
});

export const audienceVersionValidationInputSchema = z.object({
  sample: audienceActivitySampleSchema.optional(),
});

export type AudienceActivitySample = z.infer<typeof audienceActivitySampleSchema>;

/** The body of a create-definition request: a key, nothing else trusted. */
/** The audience key shape, matching the domain's `AUDIENCE_KEY_PATTERN` (`[a-z][a-z0-9_-]{1,63}`). */
export const AUDIENCE_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

export const createAudienceDefinitionInputSchema = z.object({
  key: z.string().regex(AUDIENCE_KEY_PATTERN, "Use a lowercase key of 2–64 characters"),
});

/** The request body the client sends to create a version; the schema owns it, not the client. */
export type CreateAudienceVersionInput = z.infer<typeof createAudienceVersionInputSchema>;

/** A definition as the read routes return it: no embedded version history. */
export const audienceDefinitionSummarySchema = audienceDefinitionSchema.omit({ versions: true });

/** One page of audience definitions, ordered by key. Each row is the summary (versions live in their own page). */
export const audienceDefinitionsPageSchema = cursorPageSchema(audienceDefinitionSummarySchema);

/** One page of a definition's versions; the version number is the unique tie within a definition. */
export const audienceDefinitionVersionsPageSchema = cursorPageSchema(
  audienceDefinitionVersionSchema,
);
export const audienceDefinitionVersionsQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

/** Audience definition list query: standard page fields only. */
export const audienceDefinitionListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

export type AudienceDefinitionSummary = z.infer<typeof audienceDefinitionSummarySchema>;

export type AudienceDefinition = z.infer<typeof audienceDefinitionSchema>;
export type AudienceDefinitionVersion = z.infer<typeof audienceDefinitionVersionSchema>;

/**
 * The audience routes, as descriptors (CON-03).
 *
 * `create`, `disable` and `archive` use the **summary** schema: `setStatus` returns a definition without its version history, so
 * validating those against the read schema (which requires `versions`) rejected every status change.
 */
export const audienceRouteTable = {
  list: {
    method: "GET",
    path: "/api/audiences/definitions",
    query: audienceDefinitionListQuerySchema,
    response: audienceDefinitionsPageSchema,
  },
  byKey: {
    method: "GET",
    path: "/api/audiences/definitions/:key",
    response: audienceDefinitionSummarySchema,
  },
  create: {
    method: "POST",
    path: "/api/audiences/definitions",
    response: audienceDefinitionSummarySchema,
  },
  createVersion: {
    method: "POST",
    path: "/api/audiences/definitions/:key/versions",
    response: audienceDefinitionVersionSchema,
  },
  versions: {
    method: "GET",
    path: "/api/audiences/definitions/:key/versions",
    query: audienceDefinitionVersionsQuerySchema,
    response: audienceDefinitionVersionsPageSchema,
  },
  validateVersion: {
    method: "POST",
    path: "/api/audiences/definitions/:key/versions/:version/validate",
    response: audienceVersionValidationSchema,
  },
  activateVersion: {
    method: "POST",
    path: "/api/audiences/definitions/:key/versions/:version/activate",
    response: audienceDefinitionVersionSchema,
  },
  disable: {
    method: "POST",
    path: "/api/audiences/definitions/:key/disable",
    response: audienceDefinitionSummarySchema,
  },
  archive: {
    method: "DELETE",
    path: "/api/audiences/definitions/:key",
    response: audienceDefinitionSummarySchema,
  },
  listExperienceBindings: {
    method: "GET",
    path: "/api/audiences/definitions/:key/experience-bindings",
    query: experienceBindingListQuerySchema,
    response: experienceBindingsPageSchema,
  },
  createExperienceBinding: {
    method: "POST",
    path: "/api/audiences/definitions/:key/experience-bindings",
    response: experienceBindingSchema,
  },
  activateExperienceBinding: {
    method: "POST",
    path: "/api/audiences/definitions/:key/experience-bindings/:version/activate",
    response: experienceBindingSchema,
  },
  activityTypes: {
    method: "GET",
    path: "/api/audiences/activity-types",
    response: z.array(registeredActivityTypeSchema),
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;

/** Concrete paths for the read path, so a client cannot spell one the table does not name. */
export const audienceRoutes = {
  activityTypes: audienceRouteTable.activityTypes.path,
  createVersion: (key: string) => `/api/audiences/definitions/${encodeURIComponent(key)}/versions`,
  versions: (key: string) => `/api/audiences/definitions/${encodeURIComponent(key)}/versions`,
  disable: (key: string) => `/api/audiences/definitions/${encodeURIComponent(key)}/disable`,
  validateVersion: (key: string, version: number) =>
    `/api/audiences/definitions/${encodeURIComponent(key)}/versions/${version}/validate`,
  activateVersion: (key: string, version: number) =>
    `/api/audiences/definitions/${encodeURIComponent(key)}/versions/${version}/activate`,
  experienceBindings: (key: string) =>
    `/api/audiences/definitions/${encodeURIComponent(key)}/experience-bindings`,
  activateExperienceBinding: (key: string, version: number) =>
    `/api/audiences/definitions/${encodeURIComponent(key)}/experience-bindings/${version}/activate`,
  definitions: audienceRouteTable.list.path,
  byKey: (key: string) => `/api/audiences/definitions/${encodeURIComponent(key)}`,
} as const;
