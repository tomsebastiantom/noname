import { z } from "zod";

/**
 * Machines: definitions and the instances that run them (CON-01).
 *
 * A definition names an FSM; an instance is one row of its execution (current state, context, revision). The domain holds
 * `Date`s on instances; the wire carries ISO strings.
 */
export const machineGuardDtoSchema = z.object({
  type: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const machineTransitionDtoSchema = z.object({
  target: z.string(),
  guard: machineGuardDtoSchema.optional(),
  actions: z.array(z.string()).optional(),
});

export const machineStateDtoSchema = z.object({
  on: z.record(z.string(), machineTransitionDtoSchema).optional(),
  entry: z.array(z.string()).optional(),
  exit: z.array(z.string()).optional(),
  final: z.boolean().optional(),
});

export const machineDefinitionDtoSchema = z.object({
  name: z.string(),
  initial: z.string(),
  states: z.record(z.string(), machineStateDtoSchema),
  /** Metadata, not part of the stored JSON. */
  version: z.number().int().nonnegative().optional(),
});

export const machineDefinitionsDtoSchema = z.array(machineDefinitionDtoSchema);

export const machineInstanceDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  machineName: z.string(),
  currentState: z.string(),
  context: z.record(z.string(), z.unknown()),
  /** Optimistic-concurrency revision. Required: the column is NOT NULL DEFAULT 1 and the mapper always sets it. */
  revision: z.number().int().nonnegative(),
  definitionVersion: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const machineInstancesDtoSchema = z.array(machineInstanceDtoSchema);

export type MachineDefinitionDto = z.infer<typeof machineDefinitionDtoSchema>;
export type MachineInstanceDto = z.infer<typeof machineInstanceDtoSchema>;

/** The machines API, as descriptors. The router mounts at `/api/machines` and these paths are relative to it. */
export const machineRouteTable = {
  definitions: {
    method: "GET",
    path: "/api/machines/definitions",
    response: machineDefinitionsDtoSchema,
  },
  define: {
    method: "POST",
    path: "/api/machines/definitions",
    response: machineDefinitionDtoSchema,
  },
  definition: {
    method: "GET",
    path: "/api/machines/definitions/:name",
    response: machineDefinitionDtoSchema,
  },
  cartStart: {
    method: "POST",
    path: "/api/machines/cart/start",
    response: machineInstanceDtoSchema,
  },
  cart: { method: "GET", path: "/api/machines/cart/:id", response: machineInstanceDtoSchema },
  cartEvent: {
    method: "POST",
    path: "/api/machines/cart/:id/:event",
    response: machineInstanceDtoSchema,
  },
  start: { method: "POST", path: "/api/machines/start", response: machineInstanceDtoSchema },
  event: {
    method: "POST",
    path: "/api/machines/:id/:event",
    response: machineInstanceDtoSchema,
  },
  instances: {
    method: "GET",
    path: "/api/machines/instances",
    response: machineInstancesDtoSchema,
  },
  instance: {
    method: "GET",
    path: "/api/machines/instances/:id",
    response: machineInstanceDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;
