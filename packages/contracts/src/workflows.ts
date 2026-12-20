import { z } from "zod";
import {
  cursorPageSchema,
  DEFAULT_PAGE_LIMIT,
  MAX_PAGE_LIMIT,
  pageQueryFields,
} from "./pagination";

/**
 * Workflows, as they cross the HTTP boundary (WORKFLOW-BUILD-SEQUENCE P4, CON-03).
 *
 * The domain routes answered with `WorkflowDocumentRow` / `WorkflowRunRow` / the service's view verbatim, so the
 * builder and the run history read server types through a cast. This file is the wire contract instead: what the
 * routes actually return, parsed by the client at the boundary.
 *
 * Two rules shape it:
 *
 * 1. **The document is opaque here.** The step grammar lives in
 *    `packages/server/src/domains/workflows/document.ts` and is published to clients through
 *    `GET /api/workflows/capabilities` (JSON Schema derived from the validator). Restating the union in the contract
 *    package would create the second grammar the epic forbids, so its `document` is an object and the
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

/**
 * A document's publication state; a run pins the published version it started on.
 *
 * `archived` is **retirement** (RFC-WORKFLOW-005): the version keeps serving the runs that already pinned it and refuses
 * new ones. It is not a soft delete and not an unpublish — publishing is one-way, which is what makes a pinned version
 * an audit fact rather than a guess.
 */
export const WORKFLOW_DOCUMENT_STATUSES = ["draft", "published", "archived"] as const;

export const workflowDocumentStatusSchema = z.enum(WORKFLOW_DOCUMENT_STATUSES);

/**
 * The coded refusals the document lifecycle answers with (CON-04, RFC-WORKFLOW-005 §2).
 *
 * They live here, beside the wire shapes, because they **are** part of the wire: the envelope's `code` is what a client
 * branches on, and literals duplicated in the browser and the SDK would drift from the server's. The server's
 * `lifecycle.ts` re-exports these values, so the domain is still the one place where the rule is applied.
 */
export const WORKFLOW_DOCUMENT_ERROR_CODES = {
  /** A version was retired (or withdrawn): it refuses new starts and refuses to be a `workflow` step's callee. */
  retired: "WORKFLOW_RETIRED",
  /** Publishing is one-way: the transition needs a draft and the version is already published. */
  alreadyPublished: "WORKFLOW_ALREADY_PUBLISHED",
  /**
   * A manual draft named a workflow family whose documents are compiled from a state machine
   * (DECISION-WORKFLOW-AUTHORING-UX 2026-12-15): editing a generated document by hand would be a second source
   * of truth beside the machine. Fork it under a new name instead.
   */
  compiledFamily: "WORKFLOW_COMPILED_FAMILY",
  /**
   * A compile tried to create a document whose family already has a hand-authored version: the compiler would
   * silently take over a flow a person wrote. The names are distinct; a compiled document cannot own a manual one.
   */
  handAuthoredFamily: "WORKFLOW_HAND_AUTHORED_FAMILY",
} as const;

export type WorkflowDocumentErrorCode =
  (typeof WORKFLOW_DOCUMENT_ERROR_CODES)[keyof typeof WORKFLOW_DOCUMENT_ERROR_CODES];

/** The two drivers the server accepts. `inline` cannot park, so it refuses wait/await. */
export const WORKFLOW_DRIVER_IDS = ["inline", "durable"] as const;

export const workflowDriverSchema = z.enum(WORKFLOW_DRIVER_IDS);

/** A JSON object on the wire. The grammar inside it is the server's, not this file's. */
const jsonObjectSchema = z.record(z.string(), z.unknown());

/** Dates cross as ISO strings; the server's `ok()` serialises a `Date` that way. */
const isoDateSchema = z.string();

/* -------------------------------------------------------------------------------------------------
 * Projections — what a client may read, enforced rather than intended
 * ---------------------------------------------------------------------------------------------- */

/**
 * Facts the **runner** keeps in `facts` and no client may ever see.
 *
 * A211: `__foreachCursor` is a loop's resume position and `__subWorkflow` is a parent's link to the child run
 * it is parked on. Both are engine bookkeeping written into the same jsonb column a step's own output uses,
 * so "the run's facts" is not automatically "the facts a caller may read". The server strips them
 * (`publicRunFacts`) and this list makes the *contract* refuse a leaked one: a projection bug becomes a
 * CONTRACT_VIOLATION at the boundary instead of a quiet leak on the wire.
 *
 * The reserved names are declared in the server's runner (`FOREACH_CURSOR_FACT`, `SUBFLOW_LINK_FACT`), which
 * this package cannot import; `domains/workflows/http/projection.test.ts` pins the two lists together so this
 * is a mirror with a test, not a second source of truth.
 */
export const WORKFLOW_RESERVED_FACT_KEYS = ["__foreachCursor", "__subWorkflow"] as const;

/** The facts a run read published: free-form, minus the engine's reserved keys. */
export const workflowPublicFactsSchema = jsonObjectSchema.superRefine((facts, ctx) => {
  for (const key of WORKFLOW_RESERVED_FACT_KEYS) {
    if (key in facts) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `"${key}" is runner bookkeeping, not a fact a client may read`,
      });
    }
  }
});

/* -------------------------------------------------------------------------------------------------
 * Documents
 * ---------------------------------------------------------------------------------------------- */

export const workflowDocumentDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  /** The workflow this version belongs to: the one identity all references use. */
  workflowId: z.string(),
  /** The name frozen on this version row (history); the mutable display name lives on the workflow. */
  name: z.string(),
  version: z.number().int().positive(),
  status: workflowDocumentStatusSchema,
  /** The pinned document (opaque here — see the file comment). */
  document: jsonObjectSchema,
  createdBy: z.string(),
  createdAt: isoDateSchema,
  publishedAt: isoDateSchema.nullable(),
  /**
   * Where a compiled document came from (the state machine version and event); `null` for a hand-authored
   * workflow. A non-null source marks the family as generated: the admin groups by it and offers no manual edit.
   */
  source: z
    .object({
      stateMachine: z.string(),
      stateMachineVersion: z.number().int().positive(),
      event: z.string(),
    })
    .nullable(),
});

export type WorkflowDocumentDto = z.infer<typeof workflowDocumentDtoSchema>;

/**
 * A workflow is the operator-owned item: one immutable UUID, a free display name (not unique, editable), and its
 * versions. The owner approved identity Option A and save model S1 on 2026-12-15.
 */
export const workflowDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  /** Display label only. Duplicates are legal; never an identity or a lookup key. */
  name: z.string(),
  createdBy: z.string(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  /** Where this workflow was generated from (machine + event), or null for hand-authored. Stable across machine versions. */
  source: z.object({ stateMachine: z.string(), event: z.string() }).nullable(),
  /**
   * A stable, seed-owned key (e.g. "welcome-series"). Never a display label and never set by the editor: the seeder
   * finds its own workflow by this marker so a user-owned workflow with the same name is never adopted.
   */
  seedKey: z.string().nullable().optional(),
  /** Newest first: published versions (frozen) plus at most one editable working draft. */
  versions: z.array(z.lazy(() => workflowDocumentDtoSchema)),
});

export type WorkflowDto = z.infer<typeof workflowDtoSchema>;

/**
 * The operator's workflow management list: one standard cursor page ordered by
 * `updatedAt DESC, id DESC`. The items keep the detail shape (all versions, newest first) so
 * opening a row never needs a second read just to recover its versions.
 *
 * Strict on purpose: the old `{ workflows: [...] }` list envelope and legacy `offset` are a
 * request/response error, not a silently ignored compatibility shape.
 */
export const workflowListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
);
export type WorkflowListQuery = z.infer<typeof workflowListQuerySchema>;

export const workflowListPageDtoSchema = cursorPageSchema(workflowDtoSchema);
export type WorkflowListPageDto = z.infer<typeof workflowListPageDtoSchema>;

/**
 * A retirement's answer (RFC-WORKFLOW-005 §D3): the retired version and its **blast radius**.
 *
 * `callers.published` is the number of distinct published workflows whose document calls this one by name — they
 * re-resolve it at their next `workflow` step (to an older published version via the fallback, or to a failed step).
 * Answering it here makes retirement's consequence visible before the next parent run discovers it.
 */
export const workflowRetireResultDtoSchema = z.object({
  definition: workflowDocumentDtoSchema,
  callers: z.object({
    published: z.number().int().nonnegative(),
    names: z.array(z.string()),
  }),
});

export type WorkflowRetireResultDto = z.infer<typeof workflowRetireResultDtoSchema>;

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
  workflowId: z.string(),
  documentId: z.string(),
  /** The name frozen on the pinned version; renaming the workflow never rewrites history. */
  name: z.string(),
  version: z.number().int().positive(),
  driver: workflowDriverSchema,
  status: workflowRunStatusSchema,
  currentStep: z.string().nullable(),
  facts: workflowPublicFactsSchema,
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
  /** Derived from the parked child on read (never stored): why an agent-parked parent waits. */
  waitingOn: z
    .object({
      kind: z.literal("agent"),
      childRunId: z.string(),
      reason: z.enum(["running", "awaiting_approval", "cancelling"]),
    })
    .optional(),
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
  workflowId: z.string(),
  documentId: z.string(),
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

/**
 * The run list is one standard cursor page: newest first by `startedAt DESC, id DESC`.
 *
 * There is deliberately no total or offset: the continuation is `nextCursor`, and the only exact
 * failed-run count the product shows lives on the admin overview via its dedicated counter.
 */
export const workflowRunsDtoSchema = cursorPageSchema(workflowRunSummaryDtoSchema);

export type WorkflowRunsDto = z.infer<typeof workflowRunsDtoSchema>;

/**
 * Waiting-run backlog (already mounted): the numbers an operator alarms on before adding workers.
 *
 * `parkedOnChild` is L23's (A4) field and is required here because the route answers this schema now: a run parked
 * on a sub-workflow has **no deadline**, so it never appears in `due`, and dropping the counter from the response
 * would hide a stuck parent behind a healthy-looking queue (it is the one number that distinguishes "nothing is
 * due" from "the executor is not moving children").
 */
export const workflowBacklogDtoSchema = z.object({
  waiting: z.number().int().nonnegative(),
  due: z.number().int().nonnegative(),
  oldestWaitingAt: isoDateSchema.nullable(),
  /** Waiting runs parked on a child run (no deadline; the child's terminal state moves them). */
  parkedOnChild: z.number().int().nonnegative(),
  /** Waiting runs parked on an agent child (AR-D1), separate from workflow-child parks. */
  parkedOnAgent: z.number().int().nonnegative().optional(),
});

export type WorkflowBacklogDto = z.infer<typeof workflowBacklogDtoSchema>;

/* -------------------------------------------------------------------------------------------------
 * Run timeline on its own — the external caller's poll target
 * ---------------------------------------------------------------------------------------------- */

/**
 * `GET /api/workflows/runs/:id/events` — the timeline without re-reading the run.
 *
 * An external caller that started a run polls this: `?afterSeq=` makes the timeline incremental, so a poll returns
 * only what happened since the last one and the client keeps its own cursor. `hasMore` is what makes the poll
 * honest: the server reads a **bounded page** (`?limit=`, default 200, max 500) ordered by `seq`, and a caller that
 * sees `hasMore: true` asks again from the last `seq` it received instead of assuming it has the whole story.
 * `runId` is echoed because a timeline read by id must say which run it describes.
 */
export const workflowRunEventsDtoSchema = z.object({
  runId: z.string(),
  events: z.array(workflowRunEventDtoSchema),
  /** Whether more events exist after the last one in this page. */
  hasMore: z.boolean(),
});

export type WorkflowRunEventsDto = z.infer<typeof workflowRunEventsDtoSchema>;

/** Query string of the timeline read. Coerced so a client may pass a number and a URL may carry a string. */
export const workflowRunEventsQuerySchema = z.object({
  afterSeq: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export type WorkflowRunEventsQuery = z.infer<typeof workflowRunEventsQuerySchema>;

/**
 * Query string of the run list (the panel's filters, as the server parses them).
 *
 * Strict on purpose: the old `offset` (and any other stray page field) is a request error, not a
 * silently ignored compatibility parameter.
 */
export const workflowRunListQuerySchema = z.strictObject({
  workflowId: z.string().min(1).optional(),
  status: workflowRunStatusSchema.optional(),
  ...pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
});

export type WorkflowRunListQuery = z.infer<typeof workflowRunListQuerySchema>;

/* -------------------------------------------------------------------------------------------------
 * Scoped workflow tokens — a credential for one tenant + one workflow, no human session
 * ---------------------------------------------------------------------------------------------- */

/**
 * What a token may do. Three verbs, because those are the three things the external API offers that act on a
 * workflow: start a run, deliver an event into its waits, read its runs. Publishing a document is *not* a
 * token scope — a credential that can rewrite the document it is allowed to run is not scoped.
 */
export const WORKFLOW_TOKEN_SCOPES = ["start", "deliver", "read"] as const;

export const workflowTokenScopeSchema = z.enum(WORKFLOW_TOKEN_SCOPES);

export type WorkflowTokenScope = z.infer<typeof workflowTokenScopeSchema>;

/** Every scope, in the order a mint defaults to. */
export const WORKFLOW_TOKEN_DEFAULT_SCOPES: readonly WorkflowTokenScope[] = WORKFLOW_TOKEN_SCOPES;

/**
 * The refusal codes the token surface adds to the envelope's `code`.
 *
 * Explicit rather than message-matched (CON-04): a caller's retry or alerting logic branches on these, and a
 * `FORBIDDEN` that could mean four different things is not a contract. The rest of the API's codes stay
 * status-derived (`BAD_REQUEST`, `NOT_FOUND`, `CONTRACT_VIOLATION`, …) — this list is only what a token adds.
 */
export const WORKFLOW_TOKEN_ERROR_CODES = [
  /** Not a workflow token, or its signature does not verify. */
  "WORKFLOW_TOKEN_INVALID",
  /** The credential expired (envelope or row — whichever expired first). */
  "WORKFLOW_TOKEN_EXPIRED",
  /** The credential was revoked after it was minted. */
  "WORKFLOW_TOKEN_REVOKED",
  /** Valid credential, wrong verb: the token does not hold the scope this route needs. */
  "WORKFLOW_SCOPE_DENIED",
  /** Valid credential for another workflow: the run/document it names is not the one it may act on. */
  "WORKFLOW_WORKFLOW_MISMATCH",
  /** Valid credential for another tenant, or the edge-asserted tenant disagrees with the token's. */
  "WORKFLOW_TENANT_MISMATCH",
  /** The deployment has no token store, so it cannot check revocation — fail closed, do not skip the check. */
  "WORKFLOW_TOKEN_STORE_UNAVAILABLE",
] as const;

export type WorkflowTokenErrorCode = (typeof WORKFLOW_TOKEN_ERROR_CODES)[number];

/**
 * The mint request. `workflowId` is the immutable workflow id — the same identity the start body carries.
 *
 * `ttlMinutes` is bounded at both ends: a five-minute token cannot complete a start-then-poll cycle, and one
 * longer than thirty days outlives the retention window of the runs it starts.
 */
export const workflowTokenMintBodySchema = z.strictObject({
  workflowId: z.string().min(1),
  scopes: z.array(workflowTokenScopeSchema).min(1).max(WORKFLOW_TOKEN_SCOPES.length).optional(),
  ttlMinutes: z.number().int().min(5).max(43_200).optional(),
});

export type WorkflowTokenMintBody = z.infer<typeof workflowTokenMintBodySchema>;

/**
 * The mint response: the credential **once**, and what it is.
 *
 * The token is returned by the mint and by nothing else — the list route serves summaries, so a leaked list
 * read does not hand out working credentials.
 */
export const workflowTokenDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  workflowId: z.string(),
  scopes: z.array(workflowTokenScopeSchema),
  token: z.string(),
  createdAt: isoDateSchema,
  expiresAt: isoDateSchema,
});

export type WorkflowTokenDto = z.infer<typeof workflowTokenDtoSchema>;

/** A token as the management surface lists it: never the credential itself. */
export const workflowTokenSummaryDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  workflowId: z.string(),
  scopes: z.array(workflowTokenScopeSchema),
  createdBy: z.string(),
  createdAt: isoDateSchema,
  expiresAt: isoDateSchema,
  revokedAt: isoDateSchema.nullable(),
});

export type WorkflowTokenSummaryDto = z.infer<typeof workflowTokenSummaryDtoSchema>;

/**
 * The token management list: one standard cursor page ordered by `createdAt DESC, id DESC`
 * (the displayed creation timestamp is the sort key; id is the immutable token id).
 */
export const workflowTokenListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT }),
);
export type WorkflowTokenListQuery = z.infer<typeof workflowTokenListQuerySchema>;

export const workflowTokenListPageDtoSchema = cursorPageSchema(workflowTokenSummaryDtoSchema);
export type WorkflowTokenListPageDto = z.infer<typeof workflowTokenListPageDtoSchema>;

/**
 * The event-name grammar, mirrored here so a client (and the SDK's typed body) refuses an invalid name before a
 * round trip. The **server is still the judge**: its `EVENT_NAME_PATTERN` in `domains/workflows/document.ts` is
 * what the runner and the validator use, and `workflows/http/projection.test.ts` pins the two patterns to the
 * same source string, so a client-side check cannot drift into a different grammar.
 */
export const WORKFLOW_EVENT_NAME_PATTERN = /^[a-z][a-z0-9_.-]{1,127}$/;

/**
 * The workflow display-name grammar. A name is a label, not an identity: duplicates, spaces and punctuation are
 * legal; only emptiness and length are constrained. The server re-validates the same bound.
 */
/** The longest display name the server accepts. Names are labels, not keys: duplicates are allowed. */
export const WORKFLOW_DISPLAY_NAME_MAX = 80;
export const workflowDisplayNameSchema = z.string().trim().min(1).max(WORKFLOW_DISPLAY_NAME_MAX);

/** The event intake body (external delivery and the existing server-to-server route share it). */
export const workflowDeliverEventBodySchema = z.strictObject({
  event: z.string().regex(WORKFLOW_EVENT_NAME_PATTERN),
  correlationKey: z.string().min(1).max(256).optional(),
  payload: z.unknown().optional(),
});

export type WorkflowDeliverEventBody = z.infer<typeof workflowDeliverEventBodySchema>;

/** The delivery receipt: accepted, not delivered — the worker resolves and retries (SRV-EX-12). */
export const workflowEventAcceptedDtoSchema = z.object({
  accepted: z.literal(true),
});

export type WorkflowEventAcceptedDto = z.infer<typeof workflowEventAcceptedDtoSchema>;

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
export const workflowValidateBodySchema = z.strictObject({
  document: jsonObjectSchema,
  driver: workflowDriverSchema.optional(),
  /** The workflow this draft belongs to: lets the gate refuse a workflow step that calls itself. */
  workflowId: z.string().min(1).optional(),
});

export type WorkflowValidateBody = z.infer<typeof workflowValidateBodySchema>;

/** The exact body of `POST /api/workflows/runs` (kept here so the panel cannot invent a fourth field). */
export const workflowStartRunBodySchema = z.strictObject({
  workflowId: z.string().min(1),
  input: jsonObjectSchema.optional(),
  driver: workflowDriverSchema.optional(),
});

export type WorkflowStartRunBody = z.infer<typeof workflowStartRunBodySchema>;

/** The exact body of `POST /api/workflows` (the first working draft's document, opaque here — see the file comment). */
export const workflowCreateWorkflowBodySchema = z.strictObject({
  document: jsonObjectSchema,
  /** Set only by a seeder (or its API client) that must find its own workflow again without matching the name. */
  seedKey: z.string().min(1).max(80).optional(),
});

export type WorkflowCreateWorkflowBody = z.infer<typeof workflowCreateWorkflowBodySchema>;

/** `PUT /api/workflows/:workflowId/draft` — save the one working draft in place (S1). */
export const workflowSaveDraftBodySchema = z.strictObject({
  document: jsonObjectSchema,
});

export type WorkflowSaveDraftBody = z.infer<typeof workflowSaveDraftBodySchema>;

/* -------------------------------------------------------------------------------------------------
 * Routes
 * ---------------------------------------------------------------------------------------------- */

/**
 * The workflows API, as descriptors (CON-03).
 *
 * One table, four consumers, and that is why it is singular:
 *
 * - the server parses every response through the entry's `response` schema (`parseWire`), so a route cannot answer a
 *   shape the contract does not describe;
 * - requests: `body` and `query` say what a route accepts, in the same place and in the same type;
 * - the SDK (`@noname/contracts/workflows-sdk`) is **generated** from this table — method, path, path parameters,
 *   body type and response type — so it cannot be a second hand-written copy;
 * - the mount check (`domains/workflows/http/api-contract.test.ts`) requests every entry against the mounted routes,
 *   so a table entry with no route (the "hand-derived map spelled a different base path, every call 404'd" bug) fails
 *   a test instead of a client.
 *
 * A path parameter is spelled `:name` in `path`; the generator derives the parameter names from it, which is why
 * there is no separate `params` field to keep in sync.
 */
export const workflowRouteTable = {
  capabilities: {
    method: "GET",
    auth: "session",
    path: "/api/workflows/capabilities",
    response: workflowCapabilitiesDtoSchema,
  },
  validate: {
    method: "POST",
    auth: "session",
    path: "/api/workflows/validate",
    body: workflowValidateBodySchema,
    response: workflowValidationDtoSchema,
  },
  /**
   * One cursor page of the tenant's workflows, each with its versions (newest first). One row per
   * workflow, never per version; ordered `updatedAt DESC, id DESC` with no total or offset.
   */
  workflows: {
    method: "GET",
    auth: "session",
    path: "/api/workflows",
    query: workflowListQuerySchema,
    response: workflowListPageDtoSchema,
  },
  /** Create a workflow with its first working draft. A repeated name is allowed and gets a new id. */
  createWorkflow: {
    method: "POST",
    auth: "session",
    path: "/api/workflows",
    body: workflowCreateWorkflowBodySchema,
    response: workflowDtoSchema,
  },
  workflow: {
    method: "GET",
    auth: "session",
    path: "/api/workflows/:workflowId",
    response: workflowDtoSchema,
  },
  /** Save the one working draft in place (S1). No new version is allocated until Publish. */
  saveWorkflowDraft: {
    method: "PUT",
    auth: "session",
    path: "/api/workflows/:workflowId/draft",
    body: workflowSaveDraftBodySchema,
    response: workflowDtoSchema,
  },
  /** Freeze the working draft as the next numbered version and make it live. */
  publishWorkflow: {
    method: "POST",
    auth: "session",
    path: "/api/workflows/:workflowId/publish",
    response: workflowDtoSchema,
  },
  /**
   * Retire one published version: it stops being startable, keeps serving the runs that pinned it, and can never be
   * published again. It answers the version and the blast radius: the published workflows whose current version calls
   * this workflow (by workflow id).
   */
  retireDefinition: {
    method: "POST",
    auth: "session",
    path: "/api/workflows/:workflowId/versions/:versionId/retire",
    response: workflowRetireResultDtoSchema,
  },
  runs: {
    method: "GET",
    auth: "either",
    tokenScope: "read",
    path: "/api/workflows/runs",
    query: workflowRunListQuerySchema,
    response: workflowRunsDtoSchema,
  },
  startRun: {
    method: "POST",
    auth: "either",
    tokenScope: "start",
    path: "/api/workflows/runs",
    body: workflowStartRunBodySchema,
    response: workflowRunViewDtoSchema,
  },
  run: {
    method: "GET",
    auth: "either",
    tokenScope: "read",
    path: "/api/workflows/runs/:id",
    response: workflowRunViewDtoSchema,
  },
  /**
   * The timeline alone. Added by A3 (the external API): a state machine caller polls this between deliveries instead of
   * re-reading the run row, and `?afterSeq=` makes the poll incremental.
   */
  runEvents: {
    method: "GET",
    auth: "either",
    tokenScope: "read",
    path: "/api/workflows/runs/:id/events",
    query: workflowRunEventsQuerySchema,
    response: workflowRunEventsDtoSchema,
  },
  resumeRun: {
    method: "POST",
    auth: "either",
    tokenScope: "deliver",
    path: "/api/workflows/runs/:id/resume",
    response: workflowRunViewDtoSchema,
  },
  cancelRun: {
    method: "POST",
    auth: "either",
    tokenScope: "start",
    path: "/api/workflows/runs/:id/cancel",
    response: workflowRunViewDtoSchema,
  },
  deliverEvent: {
    method: "POST",
    auth: "either",
    tokenScope: "deliver",
    path: "/api/workflows/events",
    body: workflowDeliverEventBodySchema,
    response: workflowEventAcceptedDtoSchema,
  },
  backlog: {
    method: "GET",
    auth: "session",
    path: "/api/workflows/backlog",
    response: workflowBacklogDtoSchema,
  },
  /**
   * The token management surface. Minting and revoking are **human** actions — a credential that can mint
   * credentials is not scoped to one workflow — so these two entries are the only ones a workflow token cannot call,
   * and the SDK marks them `requiresHumanSession`.
   */
  mintToken: {
    method: "POST",
    auth: "session",
    path: "/api/workflows/tokens",
    body: workflowTokenMintBodySchema,
    response: workflowTokenDtoSchema,
  },
  tokens: {
    method: "GET",
    auth: "session",
    path: "/api/workflows/tokens",
    query: workflowTokenListQuerySchema,
    response: workflowTokenListPageDtoSchema,
  },
  revokeToken: {
    method: "DELETE",
    auth: "session",
    path: "/api/workflows/tokens/:id",
    response: workflowTokenSummaryDtoSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    response: z.ZodTypeAny;
    /**
     * Which credential may call the route: `session` is a signed-in human only, `either` also accepts a scoped
     * workflow token. It lives here because the SDK is generated from this table and must tell a caller which
     * operations need a session — and because a test can then assert the routes behave as the table says.
     */
    auth: "session" | "either";
    /**
     * The verb a workflow token must hold to call the route — present exactly when `auth` is `either`, which a test
     * enforces (a new token-accepting route cannot skip its guard, and the SDK can tell a caller what a token needs).
     */
    tokenScope?: WorkflowTokenScope;
    /** Request body, when the route takes one. Optional by kind, so a body-less route says so by omission. */
    body?: z.ZodTypeAny;
    /** Query string, when the route takes filters. */
    query?: z.ZodTypeAny;
  }
>;

/** The operation keys of the table, as a type. */
export type WorkflowRouteOperation = keyof typeof workflowRouteTable;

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
