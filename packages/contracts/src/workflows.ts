import { z } from "zod";

/**
 * Workflows, as they cross the HTTP boundary (WORKFLOW-BUILD-SEQUENCE P4, CON-03).
 *
 * The domain routes answered with `WorkflowDefinitionRow` / `WorkflowRunRow` / the service's view verbatim, so the
 * builder and the run history read server types through a cast. This file is the wire contract instead: what the
 * routes actually return, parsed by the client at the boundary.
 *
 * Two rules shape it:
 *
 * 1. **The document is opaque here.** The step grammar lives in
 *    `packages/server/src/domains/workflows/document.ts` and is published to clients through
 *    `GET /api/workflows/capabilities` (JSON Schema derived from the validator). Restating the union in the contract
 *    package would create the second grammar the epic forbids, so a definition's `document` is an object and the
 *    builder authors it from the manifest. The server's `POST /api/workflows/validate` is the only judge.
 * 2. **Only what a surface may read is published.** A run row also carries lease bookkeeping (`leaseToken`,
 *    `leaseExpiresAt`) and the actor's permission list; neither is a UI fact. They are absent from the schema, so zod
 *    strips them at parse — removing them from the wire later is not a client break. `facts`, the recorded output of
 *    every step, is published because "why was this skipped / what did this step produce" is the operator's question.
 */

/** The run lifecycle vocabulary (RFC-WORKFLOW-002 §2). `waiting` is the parked state. */
export const WORKFLOW_RUN_STATUSES = [
  "pending",
  "running",
  "waiting",
  "done",
  "failed",
  "cancelled",
] as const;

export const workflowRunStatusSchema = z.enum(WORKFLOW_RUN_STATUSES);

/** A definition's publication state; a run pins the published version it started on. */
export const WORKFLOW_DEFINITION_STATUSES = ["draft", "published", "archived"] as const;

export const workflowDefinitionStatusSchema = z.enum(WORKFLOW_DEFINITION_STATUSES);

/** The two drivers the server accepts. `inline` cannot park, so it refuses wait/await. */
export const WORKFLOW_DRIVER_IDS = ["inline", "durable"] as const;

export const workflowDriverSchema = z.enum(WORKFLOW_DRIVER_IDS);

/** A JSON object on the wire. The grammar inside it is the server's, not this file's. */
const jsonObjectSchema = z.record(z.string(), z.unknown());

/** Dates cross as ISO strings; the server's `ok()` serialises a `Date` that way. */
const isoDateSchema = z.string();

/* -------------------------------------------------------------------------------------------------
 * Definitions
 * ---------------------------------------------------------------------------------------------- */

export const workflowDefinitionDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  status: workflowDefinitionStatusSchema,
  /** The pinned document (opaque here — see the file comment). */
  document: jsonObjectSchema,
  createdBy: z.string(),
  createdAt: isoDateSchema,
  publishedAt: isoDateSchema.nullable(),
});

export type WorkflowDefinitionDto = z.infer<typeof workflowDefinitionDtoSchema>;

export const workflowDefinitionsDtoSchema = z.object({
  definitions: z.array(workflowDefinitionDtoSchema),
});

export type WorkflowDefinitionsDto = z.infer<typeof workflowDefinitionsDtoSchema>;

/* -------------------------------------------------------------------------------------------------
 * Runs
 * ---------------------------------------------------------------------------------------------- */

/** An `await` the run is parked on. Present only while `status` is `waiting` and the wait is eventful. */
export const workflowAwaitedEventDtoSchema = z.object({
  event: z.string(),
  timeoutAt: isoDateSchema,
  stepId: z.string(),
  onTimeout: z.string().nullable(),
  correlationKey: z.string().nullable(),
});

export type WorkflowAwaitedEventDto = z.infer<typeof workflowAwaitedEventDtoSchema>;

/**
 * The recorded run. `facts` is the operator-facing output: one entry per completed step under the step's id, the
 * `send_skipped` reason included (`{ skipped: true, reason, kind, channel }`).
 */
export const workflowRunDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  definitionId: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  driver: workflowDriverSchema,
  status: workflowRunStatusSchema,
  currentStep: z.string().nullable(),
  facts: jsonObjectSchema,
  input: jsonObjectSchema,
  nextStepAt: isoDateSchema.nullable(),
  awaitedEvent: workflowAwaitedEventDtoSchema.nullable(),
  attempt: z.number().int().nonnegative(),
  stepCount: z.number().int().nonnegative(),
  parentRunId: z.string().nullable(),
  parentStepId: z.string().nullable(),
  startedAt: isoDateSchema,
  finishedAt: isoDateSchema.nullable(),
  error: z.string().nullable(),
});

export type WorkflowRunDto = z.infer<typeof workflowRunDtoSchema>;

export const WORKFLOW_RUN_EVENT_TYPES = [
  "run_started",
  "step_started",
  "step_completed",
  "step_failed",
  "send_skipped",
  "parked",
  "resumed",
  "event_received",
  "timed_out",
  "finished",
  "failed",
  "budget_exhausted",
  "cancelled",
] as const;

export const workflowRunEventTypeSchema = z.enum(WORKFLOW_RUN_EVENT_TYPES);

export const workflowRunEventDtoSchema = z.object({
  id: z.string(),
  runId: z.string(),
  seq: z.number().int().nonnegative(),
  stepId: z.string().nullable(),
  type: workflowRunEventTypeSchema,
  payload: jsonObjectSchema,
  createdAt: isoDateSchema,
});

export type WorkflowRunEventDto = z.infer<typeof workflowRunEventDtoSchema>;

/** `GET /api/workflows/runs/:id` — the run and its timeline. */
export const workflowRunViewDtoSchema = z.object({
  run: workflowRunDtoSchema,
  events: z.array(workflowRunEventDtoSchema),
});

export type WorkflowRunViewDto = z.infer<typeof workflowRunViewDtoSchema>;

/**
 * One row of the run list.
 *
 * **This endpoint (`GET /api/workflows/runs`) is a declared handoff**: it does not exist at `13b0ca44`, and the lane
 * that owns the client may not edit the server's workflow source. The shape below is the exact one the handoff asks
 * the server to serve — a summary projection (no `facts`, no `input`, no lease columns), newest first, capped.
 */
export const workflowRunSummaryDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  definitionId: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  driver: workflowDriverSchema,
  status: workflowRunStatusSchema,
  currentStep: z.string().nullable(),
  nextStepAt: isoDateSchema.nullable(),
  attempt: z.number().int().nonnegative(),
  stepCount: z.number().int().nonnegative(),
  startedAt: isoDateSchema,
  finishedAt: isoDateSchema.nullable(),
  error: z.string().nullable(),
});

export type WorkflowRunSummaryDto = z.infer<typeof workflowRunSummaryDtoSchema>;

/** `{ runs, total }`: `total` is the unpaged count, so the panel can say "showing 50 of 214". */
export const workflowRunsDtoSchema = z.object({
  runs: z.array(workflowRunSummaryDtoSchema),
  total: z.number().int().nonnegative(),
});

export type WorkflowRunsDto = z.infer<typeof workflowRunsDtoSchema>;

/** Waiting-run backlog (already mounted): the numbers an operator alarms on before adding workers. */
export const workflowBacklogDtoSchema = z.object({
  waiting: z.number().int().nonnegative(),
  due: z.number().int().nonnegative(),
  oldestWaitingAt: isoDateSchema.nullable(),
});

export type WorkflowBacklogDto = z.infer<typeof workflowBacklogDtoSchema>;

/* -------------------------------------------------------------------------------------------------
 * Capability manifest + validation
 * ---------------------------------------------------------------------------------------------- */

/**
 * The manifest `GET /api/workflows/capabilities` serves. Every step's `parameters` is a JSON Schema **generated from
 * the validator's own zod schema**, so a client form built from it cannot offer a parameter the server rejects.
 */
export const workflowCapabilityStepSchema = z.object({
  type: z.string(),
  summary: z.string(),
  /** Parks the run; the inline driver forbids it. */
  blocking: z.boolean(),
  /**
   * Whether the validator accepts an explicit `next` on this kind (false for `switch`, `foreach`, `end`). Optional so
   * a client can talk to a server that predates the trait; absent means "not stated", and the builder keeps the control
   * rather than hiding a legal one.
   */
  allowsNext: z.boolean().optional(),
  parameters: jsonObjectSchema,
});

export type WorkflowCapabilityStepDto = z.infer<typeof workflowCapabilityStepSchema>;

export const workflowCapabilityDriverSchema = z.object({
  id: workflowDriverSchema,
  summary: z.string(),
  forbids: z.array(z.string()),
});

export const workflowCapabilityModifierSchema = z.object({
  name: z.enum(["retry", "catch"]),
  summary: z.string(),
  parameters: jsonObjectSchema,
});

export const workflowNotYetSchema = z.object({
  feature: z.string(),
  reason: z.string(),
  unlock: z.string(),
});

/**
 * The limits map. A record, not a fixed object: the server owns the numbers (`WORKFLOW_LIMITS`), and the contract
 * refuses to become a second declaration that drifts when one is added.
 */
export const workflowLimitsSchema = z.record(z.string(), z.number());

export const workflowCapabilitiesDtoSchema = z.object({
  version: z.string(),
  drivers: z.array(workflowCapabilityDriverSchema),
  steps: z.array(workflowCapabilityStepSchema),
  modifiers: z.array(workflowCapabilityModifierSchema),
  limits: workflowLimitsSchema,
  notYet: z.array(workflowNotYetSchema),
});

export type WorkflowCapabilitiesDto = z.infer<typeof workflowCapabilitiesDtoSchema>;

/**
 * One publish-gate issue. `path` is a dotted path into the document (`steps[2].params.trigger`), which is what lets the
 * builder put a message beside the step and field it belongs to.
 */
export const workflowValidationIssueSchema = z.object({
  code: z.string(),
  path: z.string(),
  message: z.string(),
  /** For an unknown name: the closest supported name, when one is close enough. */
  closest: z.string().optional(),
});

export type WorkflowValidationIssueDto = z.infer<typeof workflowValidationIssueSchema>;

/**
 * The verdict `POST /api/workflows/validate` returns. It answers **200 for an invalid document** — validity is the
 * payload, not the status — so a caller may render the issues without treating them as a transport failure.
 */
export const workflowValidationDtoSchema = z.object({
  valid: z.boolean(),
  issues: z.array(workflowValidationIssueSchema),
  document: jsonObjectSchema.nullable(),
});

export type WorkflowValidationDto = z.infer<typeof workflowValidationDtoSchema>;

/** The exact body the builder sends to the publish gate. */
export const workflowValidateBodySchema = z.object({
  document: jsonObjectSchema,
  driver: workflowDriverSchema.optional(),
});

export type WorkflowValidateBody = z.infer<typeof workflowValidateBodySchema>;

/** The exact body of `POST /api/workflows/runs` (kept here so the panel cannot invent a fourth field). */
export const workflowStartRunBodySchema = z.object({
  name: z.string().min(1).max(64),
  input: jsonObjectSchema.optional(),
  driver: workflowDriverSchema.optional(),
});

export type WorkflowStartRunBody = z.infer<typeof workflowStartRunBodySchema>;

/* -------------------------------------------------------------------------------------------------
 * Routes
 * ---------------------------------------------------------------------------------------------- */

/**
 * The workflows API, as descriptors (CON-03).
 *
 * `runs` is the declared handoff (see `workflowRunSummaryDtoSchema`); it is in the table because the contract is
 * written before the route, and because the client's path literals must come from one place — but the server must
 * mount it before the run list works. Every other route exists at `13b0ca44`.
 */
export const workflowRouteTable = {
  capabilities: {
    method: "GET",
    path: "/api/workflows/capabilities",
    response: workflowCapabilitiesDtoSchema,
  },
  validate: {
    method: "POST",
    path: "/api/workflows/validate",
    response: workflowValidationDtoSchema,
  },
  definitions: {
    method: "GET",
    path: "/api/workflows/definitions",
    response: workflowDefinitionsDtoSchema,
  },
  createDefinition: {
    method: "POST",
    path: "/api/workflows/definitions",
    response: workflowDefinitionDtoSchema,
  },
  publishDefinition: {
    method: "POST",
    path: "/api/workflows/definitions/:id/publish",
    response: workflowDefinitionDtoSchema,
  },
  runs: {
    method: "GET",
    path: "/api/workflows/runs",
    response: workflowRunsDtoSchema,
  },
  startRun: {
    method: "POST",
    path: "/api/workflows/runs",
    response: workflowRunViewDtoSchema,
  },
  run: {
    method: "GET",
    path: "/api/workflows/runs/:id",
    response: workflowRunViewDtoSchema,
  },
  resumeRun: {
    method: "POST",
    path: "/api/workflows/runs/:id/resume",
    response: workflowRunViewDtoSchema,
  },
  cancelRun: {
    method: "POST",
    path: "/api/workflows/runs/:id/cancel",
    response: workflowRunViewDtoSchema,
  },
  backlog: {
    method: "GET",
    path: "/api/workflows/backlog",
    response: workflowBacklogDtoSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    response: z.ZodTypeAny;
  }
>;

/**
 * Fill a workflow path's parameters, encoding each.
 *
 * One helper, for the reason `schedulePath` exists: a hand-derived map once spelled a different base path than the
 * server mounted, and every call 404'd. A client module imports this instead of spelling `/api/...` itself, which is
 * also what the path-literal ratchet counts.
 */
export function workflowPath(route: { path: string }, params: Record<string, string> = {}): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}
