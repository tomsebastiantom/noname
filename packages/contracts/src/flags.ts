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

/** The route paths live next to the shapes so a client cannot spell one independently. */
export const flagsRoutes = {
  list: "/api/flags",
  public: "/api/flags/public",
  byId: (id: string) => `/api/flags/${encodeURIComponent(id)}`,
  evaluate: "/api/flags/evaluate",
  evaluations: (id: string) => `/api/flags/${encodeURIComponent(id)}/evaluations`,
} as const;
