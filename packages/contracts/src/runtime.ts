import { z } from "zod";
import { cursorPageSchema } from "./pagination";

/**
 * State machines: definitions and the instances that run them (CON-01).
 *
 * A definition names an FSM; an instance is one row of its execution (current state, context, revision). The domain holds
 * `Date`s on instances; the wire carries ISO strings.
 */
export const stateMachineGuardDtoSchema = z.object({
  type: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export const stateMachineTransitionDtoSchema = z.object({
  target: z.string(),
  guard: stateMachineGuardDtoSchema.optional(),
  actions: z.array(z.string()).optional(),
});

export const stateMachineStateDtoSchema = z.object({
  on: z.record(z.string(), stateMachineTransitionDtoSchema).optional(),
  entry: z.array(z.string()).optional(),
  exit: z.array(z.string()).optional(),
  final: z.boolean().optional(),
});

export const stateMachineDefinitionDtoSchema = z.object({
  name: z.string(),
  initial: z.string(),
  states: z.record(z.string(), stateMachineStateDtoSchema),
  /** Metadata, not part of the stored JSON. */
  version: z.number().int().nonnegative().optional(),
});

/** GET /api/runtime/definitions page: definitions ordered by name/version with an opaque cursor. */
export const stateMachinesDtoSchema = cursorPageSchema(stateMachineDefinitionDtoSchema);

export const stateMachineInstanceDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  stateMachine: z.string(),
  currentState: z.string(),
  context: z.record(z.string(), z.unknown()),
  /** Optimistic-concurrency revision. Required: the column is NOT NULL DEFAULT 1 and the mapper always sets it. */
  revision: z.number().int().nonnegative(),
  typeVersion: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** GET /api/runtime/instances page: visible instances with an opaque cursor. */
export const stateMachineInstancesDtoSchema = cursorPageSchema(stateMachineInstanceDtoSchema);

/**
 * The outcome of publishing a state machine version (RFC-WORKFLOW-008 §4 D4).
 *
 * Publishing compiles the version's workflow documents, so the answer says what happened to them: `published` documents
 * were authored/published by this call, `reused` (and `unchanged`) already carried the same content and wrote nothing,
 * and `refused` names constructs the publish refused — empty on a 200, because a refusal is a 409. `version` is the
 * version the caller published (the head one when the request omitted it).
 */
export const stateMachinePublishDtoSchema = z.object({
  stateMachine: z.string(),
  version: z.number().int().nonnegative(),
  published: z.number().int().nonnegative(),
  reused: z.number().int().nonnegative(),
  refused: z.array(z.string()),
});

export type StateMachineDefinitionDto = z.infer<typeof stateMachineDefinitionDtoSchema>;
export type StateMachineInstanceDto = z.infer<typeof stateMachineInstanceDtoSchema>;
export type StateMachinePublishDto = z.infer<typeof stateMachinePublishDtoSchema>;

/** The runtime API, as descriptors. The router mounts at `/api/runtime` and these paths are relative to it. */
export const runtimeRouteTable = {
  definitions: {
    method: "GET",
    path: "/api/runtime/definitions",
    response: stateMachinesDtoSchema,
  },
  define: {
    method: "POST",
    path: "/api/runtime/definitions",
    response: stateMachineDefinitionDtoSchema,
  },
  definition: {
    method: "GET",
    path: "/api/runtime/definitions/:name",
    response: stateMachineDefinitionDtoSchema,
  },
  publish: {
    method: "POST",
    path: "/api/runtime/definitions/:name/publish",
    response: stateMachinePublishDtoSchema,
  },
  cartStart: {
    method: "POST",
    path: "/api/runtime/cart/start",
    response: stateMachineInstanceDtoSchema,
  },
  cart: { method: "GET", path: "/api/runtime/cart/:id", response: stateMachineInstanceDtoSchema },
  cartEvent: {
    method: "POST",
    path: "/api/runtime/cart/:id/:event",
    response: stateMachineInstanceDtoSchema,
  },
  start: { method: "POST", path: "/api/runtime/start", response: stateMachineInstanceDtoSchema },
  event: {
    method: "POST",
    path: "/api/runtime/:id/:event",
    response: stateMachineInstanceDtoSchema,
  },
  instances: {
    method: "GET",
    path: "/api/runtime/instances",
    response: stateMachineInstancesDtoSchema,
  },
  instance: {
    method: "GET",
    path: "/api/runtime/instances/:id",
    response: stateMachineInstanceDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;
