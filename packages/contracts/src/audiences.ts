import { z } from "zod";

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
export const audienceDefinitionsSchema = z.array(audienceDefinitionSchema);

/** A definition as the write routes return it: status changes carry no version history. */
export const audienceDefinitionSummarySchema = audienceDefinitionSchema.omit({ versions: true });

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
  list: { method: "GET", path: "/api/audiences/definitions", response: audienceDefinitionsSchema },
  byKey: {
    method: "GET",
    path: "/api/audiences/definitions/:key",
    response: audienceDefinitionSchema,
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
  activityTypes: {
    method: "GET",
    path: "/api/audiences/activity-types",
    response: z.array(registeredActivityTypeSchema),
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** Concrete paths for the read path, so a client cannot spell one the table does not name. */
export const audienceRoutes = {
  activityTypes: audienceRouteTable.activityTypes.path,
  definitions: audienceRouteTable.list.path,
  byKey: (key: string) => `/api/audiences/definitions/${encodeURIComponent(key)}`,
} as const;
