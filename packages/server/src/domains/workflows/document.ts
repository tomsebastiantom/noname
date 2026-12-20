import { agentCatalogueEntry } from "@noname/contracts";
import { z } from "zod";
import { validateTransformExpression } from "./expressions";

/**
 * WORKFLOW P0 — the document grammar (RFC-WORKFLOW-001 §4, WORKFLOW-BUILD-SEQUENCE P0).
 *
 * This file is the published contract. The capability manifest, the builder, the agent and the
 * future runner all derive from it; nothing may accept a step this file rejects, and nothing may
 * reject a step this file accepts that the runner cannot execute (`capabilities.ts` carries the
 * notYet list so the difference is stated, never silent).
 *
 * A step is a **discriminated union on `kind`**. One list — `STEP_VARIANTS`, below — declares each
 * step kind once, with its parameter schema, its summary, whether it parks a run and whether
 * `foreach` accepts it; the published type union, the document schema, the capability manifest and
 * the runner's dispatch are derived from that list. Adding a step kind is two edits — its variant here and its executor in runner.ts — and the compiler names the second if you forget, so the grammar cannot drift even though the edit is not literally single.
 * compiler names every place that must grow with it (SRV-EX-11: the five hand-kept lists that had
 * to move in lockstep, and the property-keyed `{ send: {...} } | { wait: {...} }` shape they
 * belonged to, are gone).
 *
 * `task` is deliberately absent (RFC-WORKFLOW-007, trigger-gated), and so are the v1.1 additions
 * (retry/catch semantics beyond a bounded attempt count, `fork`, `call`) — they are listed in
 * `notYet` with the reason.
 *
 * Two rules that shape every schema below:
 *
 * 1. **Strict objects.** An unknown parameter is a rejected draft, not a field the runner ignores.
 *    A typo like `chanel` must fail at publish with the closest supported name, not at 3am.
 * 2. **No silent fallback.** A `switch` with no matching case and no default is a validation error,
 *    because "the workflow quietly did nothing" is the failure mode the epic exists to prevent.
 */

export const WORKFLOW_DRIVERS = ["inline", "durable"] as const;
export type WorkflowDriver = (typeof WORKFLOW_DRIVERS)[number];

export const WORKFLOW_CAPABILITIES_VERSION = "1";

export const WORKFLOW_LIMITS = {
  /** A process, not a program (RFC-002 §6). */
  maxSteps: 100,
  /** A parked run must be a decision, not an accident. */
  maxWaitDays: 30,
  maxSwitchCases: 20,
  maxConditionEntries: 20,
  maxVariables: 20,
  maxDescriptionLength: 500,
  /** A transform is a mapping, not a program. */
  maxExpressionLength: 2_000,
  /** Total attempts for a step, including the first (1 = no retry). */
  maxStepAttempts: 5,
  /** A `foreach` is one step that does bounded work inside a tick. */
  maxForeachItems: 100,
  maxForeachSteps: 10,
  /** Worst case per foreach (items × nested steps) — the tick budget in disguise. */
  maxForeachExecutions: 200,
} as const;

/** The reserved target that terminates a run without needing an `end` step. */
export const END_TARGET = "end";

/** Shared by the grammar and the generator prompt's schema sketch: one pattern, one id rule. */
export const STEP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
const STEP_ID_RE = STEP_ID_PATTERN;
/**
 * A workflow name is a free display label (identity Option A, 2026-12-15): duplicates, spaces and punctuation are
 * legal; it is never an identity. Only the length is bounded.
 */
export const DOCUMENT_NAME_MAX = 80;
const documentNameSchema = z.string().trim().min(1).max(DOCUMENT_NAME_MAX);
/** Shared by the grammar and the event-intake route: one contract, one pattern. */
export const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_.-]{1,127}$/;
const EVENT_NAME_RE = EVENT_NAME_PATTERN;
const FACT_NAME_RE = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const FACT_PATH_RE = /^[a-z][a-zA-Z0-9_]*(\.[a-z][a-zA-Z0-9_]*)*$/;
const MAX_SECONDS = WORKFLOW_LIMITS.maxWaitDays * 24 * 60 * 60;

function positiveInt() {
  return z.number().int().positive();
}

const scalarSchema = z.union([z.string().max(500), z.number().finite(), z.boolean()]);

const durationSchema = z.union([
  z.strictObject({ seconds: positiveInt().max(MAX_SECONDS) }),
  z.strictObject({ minutes: positiveInt().max(MAX_SECONDS / 60) }),
  z.strictObject({ hours: positiveInt().max(MAX_SECONDS / 3600) }),
  z.strictObject({ days: positiveInt().max(WORKFLOW_LIMITS.maxWaitDays) }),
]);

const targetSchema = z.string().regex(STEP_ID_RE);

/**
 * A declarative condition: `{ "<fact.path>": value }` where value is equality (`scalar`), membership
 * (`array`), or an operator object. Every entry must hold. No expression language in v1 — `expr` is
 * in `notYet`, so a definition using one is rejected at publish rather than half-evaluated.
 */
const operatorSchema = z.strictObject({
  equals: scalarSchema.optional(),
  notEquals: scalarSchema.optional(),
  in: z.array(scalarSchema).min(1).max(50).optional(),
  exists: z.boolean().optional(),
  gt: z.number().finite().optional(),
  gte: z.number().finite().optional(),
  lt: z.number().finite().optional(),
  lte: z.number().finite().optional(),
});

const conditionValueSchema = z.union([
  scalarSchema,
  z.array(scalarSchema).min(1).max(50),
  operatorSchema,
]);

/**
 * The declarative condition, published as a schema because two callers outside the grammar need the same shape: the
 * builder/agent (to construct one) and the RFC-006 translator (whose declared guard equivalence **is** a condition, and
 * which must be validated by the grammar rather than by a hand-written mirror of it).
 *
 * The scope is `{ ...input, ...facts }` — the runner's switch scope (`runner.ts` `executeSwitch`) — so a path is
 * top-level: `state`, `context.amount`, `params.amount`, or a fact key such as `guard_x.limit`. It is **not** prefixed
 * with `input.`: `input.state` resolves to `input.input.state` and can never match.
 */
export const workflowConditionSchema = z.record(
  z.string().regex(FACT_PATH_RE),
  conditionValueSchema,
);

/** One condition value (a scalar, a membership list, or an operator object). */
export type WorkflowConditionValue = z.infer<typeof conditionValueSchema>;

/** A declarative condition: every entry must hold. `CompiledCondition` in the translator is this type. */
export type WorkflowCondition = z.infer<typeof workflowConditionSchema>;

const conditionSchema = workflowConditionSchema;

const sendParameters = z.strictObject({
  /** The comms trigger key (`cart.recovery`) — the template and channel policy resolve from it. */
  trigger: z.string().regex(EVENT_NAME_RE),
  /** Optional explicit channel; when absent the trigger's own routing decides. */
  channel: z.enum(["email", "sms", "push", "inbox"]).optional(),
  /**
   * Recipient as a dot path into `{ input, facts }` (e.g. `facts.item.email`). Absent falls back to
   * `input.to` / `input.email`; a `foreach` over people is the case this exists for.
   */
  to: z.string().regex(FACT_PATH_RE).max(128).optional(),
  /** Expression for a recipient other than the run's subject; absent means "the subject". */
  userId: z.string().min(1).max(256).optional(),
  variables: z.record(z.string().min(1).max(64), scalarSchema).optional(),
  locale: z.string().min(2).max(35).optional(),
});

const exportParameters = z.strictObject({
  /** Dataset key from the reports registry (`forms.submissions`); an unknown key fails at run time. */
  dataset: z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)*$/)
    .max(64),
  /** Only the dataset's declared filters; the dataset validates them (there is no user-written query). */
  filters: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
  /** v1 is CSV; the format is an adapter behind the writer. */
  format: z.literal("csv").optional(),
});

/**
 * The sources `resolve` can actually read.
 *
 * The enum used to be one vertical's vocabulary (`audience`, `cart`, `order`, `contact`) of which only `audience` was
 * wired: the other three parsed and then failed at run time with "not wired yet". A generic workflow language should
 * name what the runner implements — when a source is added, it is added here in the same change that wires it (VER-03).
 */
export const RESOLVE_SOURCES = ["audience"] as const;

const resolveParameters = z.strictObject({
  /** Name the fact is stored under in `facts`. */
  fact: z.string().regex(FACT_NAME_RE),
  from: z.enum(RESOLVE_SOURCES),
  /** Expression identifying the subject of the lookup (e.g. `$.cartId`); absent uses the run input. */
  key: z.string().min(1).max(256).optional(),
});

const waitParameters = durationSchema;

const awaitParameters = z.strictObject({
  event: z.string().regex(EVENT_NAME_RE),
  timeout: durationSchema,
  /** Where a deadline takes the run. Absent means "the following step". */
  onTimeout: targetSchema.optional(),
  /**
   * Dot path into `{ input, facts }` whose value identifies *this* wait (e.g. `input.userId`).
   * Without it, an event resolves every waiting run in the org that names the same event.
   */
  correlationKey: z.string().regex(FACT_PATH_RE).max(128).optional(),
});

const transformParameters = z.strictObject({
  /** A pure JSONata expression over `{ facts, input }`; the result is stored as a fact under the step id. */
  expr: z.string().min(1).max(WORKFLOW_LIMITS.maxExpressionLength),
});

const switchCaseSchema = z.strictObject({
  when: conditionSchema.optional(),
  // `then` would make every literal switch case a thenable object in JS (and the repo's lint gate
  // rejects it); `goto` says the same thing without the footgun.
  goto: targetSchema,
});

const switchParameters = z.array(switchCaseSchema).min(1).max(WORKFLOW_LIMITS.maxSwitchCases);

const endParameters = z.strictObject({
  reason: z.string().min(1).max(200).optional(),
});

/**
 * Step modifiers, not step types. `retry` is a total-attempt count (1 = no retry) and retries run
 * immediately inside the tick — durable backoff is deliberately not claimed until it exists.
 * `catch` is a target taken when the attempts are exhausted; without it the run fails.
 */
export const workflowRetrySchema = z.strictObject({
  attempts: z.number().int().min(1).max(WORKFLOW_LIMITS.maxStepAttempts),
});

/**
 * `foreach` runs a bounded list of linear nested steps.
 *
 * **A nested `wait` is allowed** (RFC-004 §7 follow-up, closed by L4): the runner parks the run on the enclosing loop and
 * records a per-item cursor — which item, which nested step — in the run's facts, so no schema change is needed. The
 * other RFC-004 §7 gap (a sub-workflow that parks) is closed by L23 with the same shape in the other direction: the
 * `workflow` step parks on its child run with a link in the run's facts, and the child's terminal state moves the parent.
 *
 * The nested union is the nestable tier declared below, so the allowed kinds are a shape, not a second list.
 */
const foreachParameters = z.strictObject({
  /** Dot path into `{ input, facts }` that must resolve to an array. */
  over: z.string().regex(FACT_PATH_RE).max(128),
  /** Name the current item is bound to in facts; default `item`. */
  as: z.string().regex(FACT_NAME_RE).optional(),
  /** Hard ceiling on items; the run fails rather than truncating. */
  max: z.number().int().min(1).max(WORKFLOW_LIMITS.maxForeachItems).optional(),
  /** Linear; no `next`, no `catch`, no nested `foreach` — the nested union is the nestable tier. */
  steps: z
    .array(z.lazy(() => nestedStepSchema))
    .min(1)
    .max(WORKFLOW_LIMITS.maxForeachSteps),
});

/**
 * A sub-workflow call. The callee's **published version is pinned onto the child run** at call time,
 * so a later publish cannot change a parent in flight. The parent parks if the callee parks (the
 * child's terminal state resumes it), so a `workflow` step is not `blocking` by itself: whether it
 * can park depends on the *callee's* document, which the caller's grammar cannot see. An inline run
 * therefore refuses a parking callee at call time, where the callee is known.
 */
const workflowParameters = z.strictObject({
  /** The callee by immutable workflow id. A display name is never an identity. */
  workflowId: z.string().uuid(),
  /** Static input for the callee; it receives nothing else from the parent's facts in v1. */
  input: z.record(z.string().min(1).max(128), z.unknown()).optional(),
});

/**
 * A bounded agent run delegated to the agent runtime (AR-D1).
 *
 * The workflow runner never runs a model loop: it creates or reuses one real agent-task child for
 * `(workflowRunId, stepId)`, parks the parent on it, and relies on the child's terminal transition
 * to wake the parent. The prompt can be literal or a data reference into `{ input, facts }`; the
 * child's static input can also come from a reference. `outputMapping` is a pure JSONata mapping
 * over `{ facts, input, result }` where `result` is `{ runId, output, draftIds }`.
 */
const agentPromptSchema = z.union([
  z.string().min(1).max(4_000),
  z.strictObject({ from: z.string().regex(FACT_PATH_RE).max(128) }),
]);

const agentParameters = z.strictObject({
  /** The typed catalogue agent to run (`site_builder`, `localization`, …). */
  agentType: z.string().min(1).max(64),
  /** The prompt text, or a dot path into `{ input, facts }` resolving to one. */
  prompt: agentPromptSchema,
  /** Static input for the child; merged under `inputFrom` (this object wins). */
  input: z.record(z.string().min(1).max(64), z.unknown()).optional(),
  /** Dot path into `{ input, facts }` resolving to an input object. */
  inputFrom: z.string().regex(FACT_PATH_RE).max(128).optional(),
  /** Optional JSONata mapping of the child result (scope `{ facts, input, result }`). */
  outputMapping: z.string().min(1).max(WORKFLOW_LIMITS.maxExpressionLength).optional(),
  /** Parent-side deadline; also the approval deadline for the child. */
  timeout: durationSchema.optional(),
  /**
   * Opt-in to an automatic retry after a **started child** failed: each retry gets a new child and
   * a new reservation. Without it a started child is never re-run by the parent.
   */
  retryAfterFailure: z.boolean().optional(),
  /**
   * On approval denial / approval timeout, continue with a typed outcome fact
   * `{ outcome: "denied" | "timed_out", reason }` instead of failing.
   */
  continueOnDenial: z.boolean().optional(),
});

const stepModifiers = {
  retry: workflowRetrySchema.optional(),
  catch: targetSchema.optional(),
};

const stepBase = {
  id: z.string().regex(STEP_ID_RE),
  /** Explicit successor. Absent means "the next step in order, or finish". */
  next: targetSchema.optional(),
  ...stepModifiers,
};

/** A nested step carries an id and a retry; `next`/`catch` belong to the enclosing step. */
const foreachStepBase = {
  id: stepBase.id,
  retry: stepBase.retry,
};

/**
 * One step kind, in the document grammar: the single declaration of a step type.
 *
 * The parameter schema, the one-liner the builder and the agent read, whether the step parks a run
 * and the step's own schema are properties of one entry, and `kind` is the only place the type is
 * spelled. Everything downstream — the published union, the capability manifest, the runner's
 * dispatch — reads this list, so a new kind is one edit and the compiler names what must grow with
 * it (SRV-EX-11: five hand-kept lists, and a property-keyed `{ send: {...} }` shape, used to have to
 * move in lockstep).
 */
function defineStep<
  const K extends string,
  const P extends z.ZodType,
  const B extends z.ZodRawShape,
>(
  kind: K,
  parameters: P,
  base: B,
  traits: {
    summary: string;
    blocking: boolean;
    allowsNext: boolean;
  },
) {
  return {
    kind,
    parameters,
    summary: traits.summary,
    /** Parks the run; the inline driver forbids it (RFC-002 §7 acceptance 7). */
    blocking: traits.blocking,
    /**
     * Whether the validator accepts an explicit `next` on this kind. Three kinds route themselves/terminate
     * (`switch` through its cases, `foreach` to the following step, `end` not at all), so offering a `next`
     * control for them is a click that can only produce a publish error. Published so a client hides it from a
     * trait, not from a second list.
     */
    allowsNext: traits.allowsNext,
    schema: z.strictObject({ ...base, kind: z.literal(kind), params: parameters }),
  };
}

/**
 * The kinds a `foreach` may run. Extra constraints (no `next`, no `catch`, no nested `foreach`) are
 * the nested base, not a list of bans: a kind is nestable because it is declared here, and this is
 * the only tier the recursive `foreach.steps` can see — which is also what keeps the grammar's types
 * acyclic, since `foreach` is not yet part of the union these entries feed.
 */
function defineForeachStep<const K extends string, const P extends z.ZodType>(
  kind: K,
  parameters: P,
  traits: { summary: string; blocking: boolean; allowsNext: boolean },
) {
  return {
    ...defineStep(kind, parameters, stepBase, traits),
    foreachSchema: z.strictObject({
      ...foreachStepBase,
      kind: z.literal(kind),
      params: parameters,
    }),
  };
}

const FOREACH_STEP_VARIANTS = [
  defineForeachStep("send", sendParameters, {
    summary:
      "Perform a comms send through notify(); the whole gate applies (consent, suppression, quiet hours, cap).",
    blocking: false,
    allowsNext: true,
  }),
  defineForeachStep("resolve", resolveParameters, {
    summary: "Fetch one fact into facts (audience membership, cart, order, contact).",
    blocking: false,
    allowsNext: true,
  }),
  defineForeachStep("transform", transformParameters, {
    summary:
      "Evaluate a pure JSONata expression over facts and input; the result becomes a fact. A mapping, not a program.",
    blocking: false,
    allowsNext: true,
  }),
  // The same `wait` kind as the top-level step, declared here so it is part of the nestable tier. It is one definition,
  // not a second one: `defineForeachStep` derives both the top-level schema (used by `STEP_VARIANTS` below) and the
  // nested schema from the same parameters, which is what keeps the two tiers from drifting.
  defineForeachStep("wait", waitParameters, {
    summary: "Let time pass. Nothing may arrive; the run parks until the deadline.",
    blocking: true,
    allowsNext: true,
  }),
] as const;

type ForeachStepSchema = (typeof FOREACH_STEP_VARIANTS)[number]["foreachSchema"];

const nestedStepSchema = z.discriminatedUnion(
  "kind",
  // The tuple is what `z.discriminatedUnion` takes; the members are the tier above, not a copy.
  FOREACH_STEP_VARIANTS.map((variant) => variant.foreachSchema) as [
    ForeachStepSchema,
    ...ForeachStepSchema[],
  ],
);

const STEP_VARIANTS = [
  ...FOREACH_STEP_VARIANTS,
  defineStep("await", awaitParameters, stepBase, {
    summary:
      "Let time pass until an external event arrives, or until the timeout — the timeout is itself a branch.",
    blocking: true,
    allowsNext: true,
  }),
  defineStep("switch", switchParameters, stepBase, {
    summary: "Branch on facts. Pure and recorded: the run shows the facts it decided on.",
    blocking: false,
    allowsNext: false,
  }),
  defineStep("foreach", foreachParameters, stepBase, {
    summary:
      "Run a short linear sequence once per item in a bounded list. One step; the item is bound in facts. A nested wait parks the run with a per-item cursor.",
    blocking: false,
    allowsNext: false,
  }),
  defineStep("workflow", workflowParameters, stepBase, {
    summary:
      "Call another published workflow; its version is pinned onto a child run. If the callee parks, the parent parks too and the child's terminal state resumes, fails or cancels the parent.",
    blocking: false,
    allowsNext: true,
  }),
  defineStep("agent", agentParameters, stepBase, {
    summary:
      "Delegate one bounded agent run to the agent runtime; the parent parks on the real agent child and advances when that child reaches a terminal state.",
    blocking: true,
    allowsNext: true,
  }),
  defineStep("export", exportParameters, stepBase, {
    summary:
      "Create a report export (dataset + declared filters) and put its id, link and row count into facts for a later send.",
    blocking: false,
    allowsNext: true,
  }),
  defineStep("end", endParameters, stepBase, {
    summary: "Terminate the run, optionally recording why.",
    blocking: false,
    allowsNext: false,
  }),
];

/** A step kind: the union's discriminant and the key of every derived table in this file. */
export type WorkflowStepType = (typeof STEP_VARIANTS)[number]["kind"];

/** One step variant, as it is published to the builder and the capability manifest. */
export interface WorkflowStepVariant {
  kind: WorkflowStepType;
  /** The parameters this kind accepts — the schema the document validates, not a copy of it. */
  parameters: z.ZodType;
  /** A one-liner the builder and the agent both read. */
  summary: string;
  /** Parks the run; the inline driver forbids it. Required, so a new kind cannot silently default to non-blocking. */
  blocking: boolean;
  /** Whether the validator accepts an explicit `next` (false for `switch`, `foreach`, `end`). */
  allowsNext: boolean;
}

/** The one step list: everything that names a step kind derives from this. */
export const WORKFLOW_STEP_VARIANTS: readonly WorkflowStepVariant[] = STEP_VARIANTS;

export const WORKFLOW_STEP_TYPES: readonly WorkflowStepType[] = STEP_VARIANTS.map(
  (variant) => variant.kind,
);

// The map is built from the list itself, so the assertion only states its totality — there is no
// second source from which a missing kind could arrive.
const VARIANT_BY_KIND = Object.fromEntries(
  STEP_VARIANTS.map((variant) => [variant.kind, variant]),
) as Record<WorkflowStepType, (typeof STEP_VARIANTS)[number]>;

/** The variant for one kind — its parameters schema, summary and traits, from the one list above. */
export function workflowStepVariant(type: WorkflowStepType): WorkflowStepVariant {
  return VARIANT_BY_KIND[type];
}

type StepSchema = (typeof STEP_VARIANTS)[number]["schema"];

export const workflowStepSchema = z.discriminatedUnion(
  "kind",
  // As above: the tuple type is the API's shape, the members are derived from `STEP_VARIANTS`.
  STEP_VARIANTS.map((variant) => variant.schema) as [StepSchema, ...StepSchema[]],
);

export const workflowDocumentSchema = z.strictObject({
  /** Display label only (free-form, duplicates allowed). */
  name: documentNameSchema,
  description: z.string().max(WORKFLOW_LIMITS.maxDescriptionLength).optional(),
  trigger: z.strictObject({ event: z.string().regex(EVENT_NAME_RE) }),
  steps: z.array(workflowStepSchema).min(1).max(WORKFLOW_LIMITS.maxSteps),
});

export type WorkflowDocument = z.infer<typeof workflowDocumentSchema>;
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export interface WorkflowDuration {
  seconds?: number;
  minutes?: number;
  hours?: number;
  days?: number;
}

/** A validated duration is exactly one unit; this is the one place that knows the multipliers. */
export function durationToMs(duration: WorkflowDuration): number {
  if (typeof duration.seconds === "number") return duration.seconds * 1_000;
  if (typeof duration.minutes === "number") return duration.minutes * 60_000;
  if (typeof duration.hours === "number") return duration.hours * 3_600_000;
  if (typeof duration.days === "number") return duration.days * 86_400_000;
  return 0;
}

export type WorkflowIssueCode =
  | "invalid_document"
  | "unknown_step_type"
  | "unknown_parameter"
  | "missing_parameter"
  | "invalid_value"
  | "duplicate_step_id"
  | "reserved_step_id"
  | "unknown_target"
  | "switch_default_not_last"
  | "multiple_switch_defaults"
  | "unreachable_step"
  | "limit_exceeded"
  | "feature_not_yet"
  | "inline_driver_cannot_block"
  /** A `workflow` step names a workflow id that does not exist in this workspace. */
  | "unknown_workflow_reference"
  /** An `agent` step names a catalogue agent type that does not exist. */
  | "unknown_agent_type";

export interface WorkflowIssue {
  code: WorkflowIssueCode;
  /** Dotted path into the document, e.g. `steps[2].params.trigger`. */
  path: string;
  message: string;
  /** For an unknown name: the closest supported name, when one is close enough. */
  closest?: string;
}

export type WorkflowValidationResult =
  | { valid: true; document: WorkflowDocument; issues: [] }
  | { valid: false; document: null; issues: WorkflowIssue[] };

export interface ValidateWorkflowOptions {
  /** Defaults to durable. Inline runs cannot park, so wait/await are rejected up front. */
  driver?: WorkflowDriver;
  /** The workflow being authored: a `workflow` step that targets this id would recurse, so it is refused. */
  selfWorkflowId?: string;
  /**
   * The workflow ids that exist in the caller's tenant. When the caller supplies this (the service looks them up), a
   * `workflow` step naming anything else is refused at validation/publish time instead of failing at run time. Pure
   * grammar callers leave it unset: the validator itself never reads storage.
   */
  knownWorkflowIds?: ReadonlySet<string>;
}

/* -------------------------------------------------------------------------------------------------
 * Validation
 * ---------------------------------------------------------------------------------------------- */

function isStepType(value: string): value is WorkflowStepType {
  return (WORKFLOW_STEP_TYPES as readonly string[]).includes(value);
}

/** Levenshtein distance, bounded — used only to suggest a name the definition probably meant. */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, index) => index);
  for (let row = 1; row < rows; row += 1) {
    const current = new Array<number>(cols);
    current[0] = row;
    for (let col = 1; col < cols; col += 1) {
      const substitution =
        previous[col - 1]! + (a.charCodeAt(row - 1) === b.charCodeAt(col - 1) ? 0 : 1);
      current[col] = Math.min(previous[col]! + 1, current[col - 1]! + 1, substitution);
    }
    previous = current;
  }
  return previous[cols - 1] ?? 0;
}

function closestName(candidate: string, options: readonly string[]): string | null {
  let best: { name: string; distance: number } | null = null;
  for (const option of options) {
    const distance = editDistance(candidate.toLowerCase(), option.toLowerCase());
    if (!best || distance < best.distance) best = { name: option, distance };
  }
  if (!best) return null;
  // Only suggest when it is plausibly a typo, never a guess at something unrelated.
  return best.distance <= Math.max(2, Math.floor(candidate.length / 3)) ? best.name : null;
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((rendered, segment) => {
    if (typeof segment === "number") return `${rendered}[${segment}]`;
    return rendered ? `${rendered}.${String(segment)}` : String(segment);
  }, "");
}

function stepKeysFor(type: WorkflowStepType): string[] {
  const shape = workflowStepVariant(type).parameters;
  const jsonSchema = z.toJSONSchema(shape, { io: "input" }) as {
    properties?: Record<string, unknown>;
    anyOf?: { properties?: Record<string, unknown> }[];
  };
  const own = Object.keys(jsonSchema.properties ?? {});
  const branches = (jsonSchema.anyOf ?? []).flatMap((branch) =>
    Object.keys(branch.properties ?? {}),
  );
  return [...new Set([...own, ...branches])];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at a zod issue path, or null when the path does not exist in the raw input. */
function rawAtPath(root: unknown, path: readonly PropertyKey[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (typeof segment === "number") {
      if (!Array.isArray(current)) return null;
      current = current[segment];
    } else {
      if (!isPlainObject(current)) return null;
      current = current[String(segment)];
    }
  }
  return current ?? null;
}

/** The innermost step object a zod issue belongs to, by the `kind` it declares. */
function stepAtPath(root: unknown, path: readonly PropertyKey[]): Record<string, unknown> | null {
  let step: Record<string, unknown> | null = null;
  for (let depth = 1; depth <= path.length; depth += 1) {
    const node = rawAtPath(root, path.slice(0, depth));
    if (isPlainObject(node) && typeof node.kind === "string" && isStepType(node.kind)) step = node;
  }
  return step;
}

/** The kind a raw step object declares, or null when it is absent or not one we publish. */
function claimedKind(step: Record<string, unknown> | null): WorkflowStepType | null {
  const kind = step?.kind;
  return typeof kind === "string" && isStepType(kind) ? kind : null;
}

function mapZodIssue(
  issue: z.core.$ZodIssue,
  rawDocument: Record<string, unknown>,
  prefix: readonly PropertyKey[] = [],
): WorkflowIssue {
  const path = [...prefix, ...(issue.path ?? [])];
  const rendered = formatPath(path);
  // The step the issue belongs to, looked up on the issue's own path so a nested step reads as
  // itself and not as the `foreach` that contains it.
  const step = stepAtPath(rawDocument, path);
  const kind = claimedKind(step);

  // A discriminated union reports an unknown (or absent) `kind` here, with no branch errors: that is
  // the one failure this grammar can name better than zod, because the author is one typo from a
  // supported name.
  if (issue.code === "invalid_union" && issue.discriminator) {
    // The claimed value is read from the raw document on the issue's own path: zod reports the
    // failing object as `input`, but the message must quote what the author actually wrote.
    const container = rawAtPath(rawDocument, path.slice(0, -1));
    const claimed = isPlainObject(container) ? container[issue.discriminator] : undefined;
    if (claimed === undefined || claimed === null) {
      return {
        code: "missing_parameter",
        path: rendered,
        message: `A step must declare "kind": one of ${WORKFLOW_STEP_TYPES.join(", ")}.`,
      };
    }
    const suggestion = closestName(String(claimed), WORKFLOW_STEP_TYPES);
    return {
      code: "unknown_step_type",
      path: rendered,
      message: suggestion
        ? `Unknown step type "${String(claimed)}" — did you mean "${suggestion}"? Supported steps: ${WORKFLOW_STEP_TYPES.join(", ")}.`
        : `Unknown step type "${String(claimed)}". Supported steps: ${WORKFLOW_STEP_TYPES.join(", ")}.`,
      ...(suggestion ? { closest: suggestion } : {}),
    };
  }

  if (issue.code === "invalid_union") {
    // Parameter-level unions (`wait`'s duration, a condition's value) report one branch per
    // alternative. Take the branch that got furthest (fewest issues) — that is the one the author
    // meant — and re-map its first issue so the message names the real problem.
    const branches = (issue.errors ?? []) as z.core.$ZodIssue[][];
    const best = branches.reduce<z.core.$ZodIssue[]>(
      (current, candidate) => (candidate.length < current.length ? candidate : current),
      branches[0] ?? [],
    );
    const [first] = best;
    if (first) return mapZodIssue(first, rawDocument, path);
  }

  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys ?? [];
    const allowed = kind ? stepKeysFor(kind) : [];
    const suggestion = keys.length === 1 ? closestName(keys[0] ?? "", allowed) : null;
    const named = keys.map((key) => `"${key}"`).join(", ");
    const allowedText = allowed.length ? ` Supported parameters: ${allowed.join(", ")}.` : "";
    return {
      code: "unknown_parameter",
      path: rendered,
      message: suggestion
        ? `Unknown parameter ${named} — did you mean "${suggestion}"?`
        : `Unknown parameter ${named}.${allowedText}`,
      ...(suggestion ? { closest: suggestion } : {}),
    };
  }

  if (issue.code === "invalid_type" && issue.input === undefined) {
    return {
      code: "missing_parameter",
      path: rendered,
      message: `Missing required value at ${rendered || "document"}.`,
    };
  }

  const isLimit = issue.code === "too_big" || issue.code === "too_small";
  return {
    code: isLimit ? "limit_exceeded" : "invalid_value",
    path: rendered,
    message: `${rendered ? `${rendered}: ` : ""}${issue.message}`,
  };
}

function collectTargets(step: WorkflowStep): string[] {
  const targets: string[] = [];
  if (step.next) targets.push(step.next);
  if (step.catch) targets.push(step.catch);
  if (step.kind === "switch") {
    for (const entry of step.params) targets.push(entry.goto);
  }
  if (step.kind === "await" && step.params.onTimeout) targets.push(step.params.onTimeout);
  return targets;
}

/**
 * Validate a definition for publication.
 *
 * Returns every issue it can find rather than the first, because the builder shows them inline and an
 * agent retries on the list. The returned `document` is the parsed, normalised form — the only shape
 * the runner will ever execute.
 */
export function validateWorkflowDocument(
  input: unknown,
  options: ValidateWorkflowOptions = {},
): WorkflowValidationResult {
  const driver = options.driver ?? "durable";
  const issues: WorkflowIssue[] = [];

  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {
      valid: false,
      document: null,
      issues: [
        {
          code: "invalid_document",
          path: "",
          message: "A workflow document must be a JSON object.",
        },
      ],
    };
  }

  const raw = input as Record<string, unknown>;
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
  const prePassPaths = new Set<string>();

  // 1. One failure the union cannot explain in the author's terms: a duration is one unit, and two
  //    units is a typo the union reports as an unrecognised parameter on every branch, which reads
  //    as if `minutes` were not a duration at all. Everything else — an unknown or absent `kind`
  //    included — is mapped from the union's own issue in `mapZodIssue`.
  rawSteps.forEach((step, index) => {
    if (!isPlainObject(step)) return;
    const durations: { path: string; value: unknown }[] = [];
    if (step.kind === "wait")
      durations.push({ path: `steps[${index}].params`, value: step.params });
    if (step.kind === "await" && isPlainObject(step.params)) {
      durations.push({ path: `steps[${index}].params.timeout`, value: step.params.timeout });
    }
    if (step.kind === "agent" && isPlainObject(step.params)) {
      durations.push({ path: `steps[${index}].params.timeout`, value: step.params.timeout });
    }
    for (const duration of durations) {
      if (!isPlainObject(duration.value)) continue;
      const units = Object.keys(duration.value);
      if (units.length !== 1) {
        issues.push({
          code: "invalid_value",
          path: duration.path,
          message: `A duration takes exactly one unit (seconds, minutes, hours, days); found ${units.join(", ") || "none"}.`,
        });
        prePassPaths.add(duration.path);
      }
    }
  });

  // 2. Structural parse.
  const parsed = workflowDocumentSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const mapped = mapZodIssue(issue, raw);
      // The pre-pass already reported this step more precisely.
      const duplicate = issues.some(
        (existing) => existing.path === mapped.path && existing.message === mapped.message,
      );
      if (!duplicate && !prePassPaths.has(mapped.path)) issues.push(mapped);
    }
  }

  // If the shape never parsed, cross-step checks would read unvalidated data; report shape first.
  if (!parsed.success) {
    return { valid: false, document: null, issues: dedupe(issues) };
  }

  const document = parsed.data;
  const byId = new Map<string, WorkflowStep>();
  document.steps.forEach((step, index) => {
    if (step.id === END_TARGET) {
      issues.push({
        code: "reserved_step_id",
        path: `steps[${index}].id`,
        message: `"${END_TARGET}" is reserved as a target; give the step another id.`,
      });
      return;
    }
    if (byId.has(step.id)) {
      issues.push({
        code: "duplicate_step_id",
        path: `steps[${index}].id`,
        message: `Step id "${step.id}" is already used.`,
      });
      return;
    }
    byId.set(step.id, step);
  });

  const targets = new Set([END_TARGET, ...byId.keys()]);
  document.steps.forEach((step, index) => {
    for (const target of collectTargets(step)) {
      if (!targets.has(target)) {
        const suggestion = closestName(target, [...byId.keys(), END_TARGET]);
        issues.push({
          code: "unknown_target",
          path: `steps[${index}]`,
          message: `Target "${target}" does not exist. Known targets: ${[...targets].join(", ")}.`,
          ...(suggestion ? { closest: suggestion } : {}),
        });
      }
    }

    if (step.kind === "transform") {
      const problem = validateTransformExpression(step.params.expr);
      if (problem) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].params.expr`,
          message: problem,
        });
      }
    }

    if (step.kind === "foreach") {
      if (step.next) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].next`,
          message: "A foreach continues to the following step; remove `next`.",
        });
      }
      const nestedIds = new Set<string>();
      step.params.steps.forEach((nested, nestedIndex) => {
        if (nested.id === END_TARGET) {
          issues.push({
            code: "reserved_step_id",
            path: `steps[${index}].params.steps[${nestedIndex}].id`,
            message: `"${END_TARGET}" is reserved as a target; give the nested step another id.`,
          });
        } else if (nestedIds.has(nested.id)) {
          issues.push({
            code: "duplicate_step_id",
            path: `steps[${index}].params.steps[${nestedIndex}].id`,
            message: `Nested step id "${nested.id}" is already used in this foreach.`,
          });
        }
        nestedIds.add(nested.id);
      });
      const maxItems = step.params.max ?? WORKFLOW_LIMITS.maxForeachItems;
      const nestedCount = step.params.steps.length;
      const worstCase = maxItems * nestedCount;
      if (worstCase > WORKFLOW_LIMITS.maxForeachExecutions) {
        issues.push({
          code: "limit_exceeded",
          path: `steps[${index}].params`,
          message: `Worst case is ${maxItems} items × ${nestedCount} nested steps = ${worstCase} executions; the ceiling is ${WORKFLOW_LIMITS.maxForeachExecutions}. Lower \`max\` or shorten the sequence.`,
        });
      }
    }

    if (step.kind === "workflow") {
      if (options.selfWorkflowId && step.params.workflowId === options.selfWorkflowId) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].params.workflowId`,
          message: "A workflow cannot call itself; choose another workflow.",
        });
      } else if (
        options.knownWorkflowIds &&
        !options.knownWorkflowIds.has(step.params.workflowId)
      ) {
        issues.push({
          code: "unknown_workflow_reference",
          path: `steps[${index}].params.workflowId`,
          message: `No workflow with id "${step.params.workflowId}" exists in this workspace; pick an existing workflow.`,
        });
      }
    }

    if (step.kind === "agent") {
      if (!agentCatalogueEntry(step.params.agentType)) {
        issues.push({
          code: "unknown_agent_type",
          path: `steps[${index}].params.agentType`,
          message: `Unknown agent type "${step.params.agentType}"; pick a catalogue agent type.`,
        });
      }
      if (step.params.outputMapping) {
        const problem = validateTransformExpression(step.params.outputMapping);
        if (problem) {
          issues.push({
            code: "invalid_value",
            path: `steps[${index}].params.outputMapping`,
            message: problem,
          });
        }
      }
      if (step.params.retryAfterFailure === true && (step.retry?.attempts ?? 1) < 2) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].retryAfterFailure`,
          message:
            "retryAfterFailure needs `retry.attempts` greater than 1; otherwise there is no explicit retry to opt into.",
        });
      }
    }

    if (step.kind === "switch") {
      if (step.next) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].next`,
          message: "A switch step routes through its cases; remove `next`.",
        });
      }
      const defaults = step.params.filter((entry) => entry.when === undefined);
      if (defaults.length > 1) {
        issues.push({
          code: "multiple_switch_defaults",
          path: `steps[${index}].params`,
          message: "A switch may have at most one case without `when`.",
        });
      }
      const lastIndex = step.params.length - 1;
      step.params.forEach((entry, caseIndex) => {
        if (entry.when === undefined && caseIndex !== lastIndex) {
          issues.push({
            code: "switch_default_not_last",
            path: `steps[${index}].params[${caseIndex}]`,
            message: "The default case (no `when`) must be last.",
          });
        }
        // `expr` is a valid fact-path shape, so it would otherwise be accepted as "the fact named
        // expr equals this string" and silently never match. Reject it explicitly.
        if (entry.when && Object.hasOwn(entry.when, "expr")) {
          issues.push({
            code: "feature_not_yet",
            path: `steps[${index}].params[${caseIndex}].when.expr`,
            message:
              "Expressions are not part of v1. Use a declarative condition (a fact path mapped to a value or operator); `expr` is listed in capabilities.notYet.",
          });
        }
      });
    }

    if (step.kind === "end" && step.next) {
      issues.push({
        code: "invalid_value",
        path: `steps[${index}].next`,
        message: "An end step terminates the run; remove `next`.",
      });
    }

    if (driver === "inline" && workflowStepVariant(step.kind).blocking) {
      issues.push({
        code: "inline_driver_cannot_block",
        path: `steps[${index}]`,
        message: "The inline driver cannot run a wait/await step; use the durable driver.",
      });
    }

    // A nested wait parks the enclosing loop, so an inline run must refuse it here rather than at execution — the same
    // acceptance rule as a top-level wait (RFC-002 §7.7). The path names the nested step, not just the loop.
    if (driver === "inline" && step.kind === "foreach") {
      step.params.steps.forEach((nested, nestedIndex) => {
        if (workflowStepVariant(nested.kind).blocking) {
          issues.push({
            code: "inline_driver_cannot_block",
            path: `steps[${index}].params.steps[${nestedIndex}]`,
            message: `The inline driver cannot run a ${nested.kind} nested in a foreach; use the durable driver.`,
          });
        }
      });
    }

    if (index >= WORKFLOW_LIMITS.maxSteps) {
      issues.push({
        code: "limit_exceeded",
        path: "steps",
        message: `A workflow may have at most ${WORKFLOW_LIMITS.maxSteps} steps.`,
      });
    }
  });

  return issues.length > 0
    ? { valid: false, document: null, issues: dedupe(issues) }
    : { valid: true, document, issues: [] };
}

function dedupe(issues: WorkflowIssue[]): WorkflowIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.code}\u0000${issue.path}\u0000${issue.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
