import { z } from "zod";

/**
 * Aggregates: definitions and the instances that run them (CON-01).
 *
 * A definition names an FSM; an instance is one row of its execution (current state, context, revision). The domain holds
 * `Date`s on instances; the wire carries ISO strings.
 */
export const aggregateGuardDtoSchema = z.object({
  type: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const aggregateTransitionDtoSchema = z.object({
  target: z.string(),
  guard: aggregateGuardDtoSchema.optional(),
  actions: z.array(z.string()).optional(),
});

export const aggregateStateDtoSchema = z.object({
  on: z.record(z.string(), aggregateTransitionDtoSchema).optional(),
  entry: z.array(z.string()).optional(),
  exit: z.array(z.string()).optional(),
  final: z.boolean().optional(),
});

export const aggregateTypeDefinitionDtoSchema = z.object({
  name: z.string(),
  initial: z.string(),
  states: z.record(z.string(), aggregateStateDtoSchema),
  /** Metadata, not part of the stored JSON. */
  version: z.number().int().nonnegative().optional(),
});

export const aggregateTypesDtoSchema = z.array(aggregateTypeDefinitionDtoSchema);

export const aggregateInstanceDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  aggregateType: z.string(),
  currentState: z.string(),
  context: z.record(z.string(), z.unknown()),
  /** Optimistic-concurrency revision. Required: the column is NOT NULL DEFAULT 1 and the mapper always sets it. */
  revision: z.number().int().nonnegative(),
  typeVersion: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const aggregateInstancesDtoSchema = z.array(aggregateInstanceDtoSchema);

export type AggregateTypeDefinitionDto = z.infer<typeof aggregateTypeDefinitionDtoSchema>;
export type AggregateInstanceDto = z.infer<typeof aggregateInstanceDtoSchema>;

/** The runtime API, as descriptors. The router mounts at `/api/runtime` and these paths are relative to it. */
export const runtimeRouteTable = {
  definitions: {
    method: "GET",
    path: "/api/runtime/definitions",
    response: aggregateTypesDtoSchema,
  },
  define: {
    method: "POST",
    path: "/api/runtime/definitions",
    response: aggregateTypeDefinitionDtoSchema,
  },
  definition: {
    method: "GET",
    path: "/api/runtime/definitions/:name",
    response: aggregateTypeDefinitionDtoSchema,
  },
  cartStart: {
    method: "POST",
    path: "/api/runtime/cart/start",
    response: aggregateInstanceDtoSchema,
  },
  cart: { method: "GET", path: "/api/runtime/cart/:id", response: aggregateInstanceDtoSchema },
  cartEvent: {
    method: "POST",
    path: "/api/runtime/cart/:id/:event",
    response: aggregateInstanceDtoSchema,
  },
  start: { method: "POST", path: "/api/runtime/start", response: aggregateInstanceDtoSchema },
  event: {
    method: "POST",
    path: "/api/runtime/:id/:event",
    response: aggregateInstanceDtoSchema,
  },
  instances: {
    method: "GET",
    path: "/api/runtime/instances",
    response: aggregateInstancesDtoSchema,
  },
  instance: {
    method: "GET",
    path: "/api/runtime/instances/:id",
    response: aggregateInstanceDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;
