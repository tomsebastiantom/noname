import jsonata from "jsonata";
import { z } from "zod";

/**
 * WORKFLOW P0 — the document grammar (RFC-WORKFLOW-001 §4, WORKFLOW-BUILD-SEQUENCE P0).
 *
 * This file is the published contract. The capability manifest, the builder, the agent and the
 * future runner all derive from it; nothing may accept a step this file rejects, and nothing may
 * reject a step this file accepts that the runner cannot execute (`capabilities.ts` carries the
 * notYet list so the difference is stated, never silent).
 *
 * Six steps in v1: send, wait, await, resolve, switch, end. `task` is deliberately absent
 * (RFC-WORKFLOW-007, trigger-gated), and so are the v1.1 additions (transform, foreach, retry/catch,
 * sub-workflows) — they are listed in `notYet` with the reason.
 *
 * Two rules that shape every schema below:
 *
 * 1. **Strict objects.** An unknown parameter is a rejected draft, not a field the runner ignores.
 *    A typo like `chanel` must fail at publish with the closest supported name, not at 3am.
 * 2. **No silent fallback.** A `switch` with no matching case and no default is a validation error,
 *    because "the workflow quietly did nothing" is the failure mode the epic exists to prevent.
 */

export const WORKFLOW_STEP_TYPES = [
  "send",
  "wait",
  "await",
  "resolve",
  "transform",
  "switch",
  "foreach",
  "workflow",
  "export",
  "end",
] as const;
export type WorkflowStepType = (typeof WORKFLOW_STEP_TYPES)[number];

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

const STEP_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const DOC_NAME_RE = /^[a-z][a-z0-9-]{1,63}$/;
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

const conditionSchema = z.record(z.string().regex(FACT_PATH_RE), conditionValueSchema);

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

const resolveParameters = z.strictObject({
  /** Name the fact is stored under in `facts`. */
  fact: z.string().regex(FACT_NAME_RE),
  from: z.enum(["audience", "cart", "order", "contact"]),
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
 * `foreach` in v1 is deliberately narrow: a bounded list, linear nested steps, and **no parking**.
 * A wait inside a loop needs a per-item cursor on the run, which is a different (and much larger)
 * durability design; refusing it at publish is honest, silently rejecting it at run time is not.
 */
const nestedStepSchema = z.union([
  z.strictObject({
    id: z.string().regex(STEP_ID_RE),
    retry: workflowRetrySchema.optional(),
    send: sendParameters,
  }),
  z.strictObject({
    id: z.string().regex(STEP_ID_RE),
    retry: workflowRetrySchema.optional(),
    resolve: resolveParameters,
  }),
  z.strictObject({
    id: z.string().regex(STEP_ID_RE),
    retry: workflowRetrySchema.optional(),
    transform: transformParameters,
  }),
]);

const foreachParameters = z.strictObject({
  /** Dot path into `{ input, facts }` that must resolve to an array. */
  over: z.string().regex(FACT_PATH_RE).max(128),
  /** Name the current item is bound to in facts; default `item`. */
  as: z.string().regex(FACT_NAME_RE).optional(),
  /** Hard ceiling on items; the run fails rather than truncating. */
  max: z.number().int().min(1).max(WORKFLOW_LIMITS.maxForeachItems).optional(),
  /** Linear; no `next`, no `catch`, no nested `foreach`. */
  steps: z.array(nestedStepSchema).min(1).max(WORKFLOW_LIMITS.maxForeachSteps),
});

/**
 * A sub-workflow call. The callee's **published version is pinned onto the child run** at call time,
 * so a later publish cannot change a parent in flight. Blocking callees (anything that parks) are
 * refused at call time in v1 — see the runner's explicit failure — because a parent that must wait
 * on a child is a run-state design this phase does not claim.
 */
const workflowParameters = z.strictObject({
  name: z.string().regex(DOC_NAME_RE),
  /** Static input for the callee; it receives nothing else from the parent's facts in v1. */
  input: z.record(z.string().min(1).max(128), z.unknown()).optional(),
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

const stepSchemas = {
  send: z.strictObject({ ...stepBase, send: sendParameters }),
  wait: z.strictObject({ ...stepBase, wait: waitParameters }),
  await: z.strictObject({ ...stepBase, await: awaitParameters }),
  resolve: z.strictObject({ ...stepBase, resolve: resolveParameters }),
  transform: z.strictObject({ ...stepBase, transform: transformParameters }),
  switch: z.strictObject({ ...stepBase, switch: switchParameters }),
  foreach: z.strictObject({ ...stepBase, foreach: foreachParameters }),
  workflow: z.strictObject({ ...stepBase, workflow: workflowParameters }),
  export: z.strictObject({ ...stepBase, export: exportParameters }),
  end: z.strictObject({ ...stepBase, end: endParameters }),
} satisfies Record<WorkflowStepType, z.ZodType>;

export type WorkflowStepSchema = (typeof stepSchemas)[WorkflowStepType];

export const workflowStepSchema = z.union([
  stepSchemas.send,
  stepSchemas.wait,
  stepSchemas.await,
  stepSchemas.resolve,
  stepSchemas.transform,
  stepSchemas.switch,
  stepSchemas.foreach,
  stepSchemas.workflow,
  stepSchemas.export,
  stepSchemas.end,
]);

export const workflowDocumentSchema = z.strictObject({
  name: z.string().regex(DOC_NAME_RE),
  description: z.string().max(WORKFLOW_LIMITS.maxDescriptionLength).optional(),
  trigger: z.strictObject({ event: z.string().regex(EVENT_NAME_RE) }),
  steps: z.array(workflowStepSchema).min(1).max(WORKFLOW_LIMITS.maxSteps),
});

export type WorkflowDocument = z.infer<typeof workflowDocumentSchema>;
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

/** Parameter schema for one step type — the manifest's source, not a copy of it. */
export function stepParametersSchema(type: WorkflowStepType): z.ZodType {
  switch (type) {
    case "send":
      return sendParameters;
    case "wait":
      return waitParameters;
    case "await":
      return awaitParameters;
    case "resolve":
      return resolveParameters;
    case "transform":
      return transformParameters;
    case "switch":
      return switchParameters;
    case "foreach":
      return foreachParameters;
    case "workflow":
      return workflowParameters;
    case "export":
      return exportParameters;
    case "end":
      return endParameters;
  }
}

/** Human one-liners the builder and the agent both read. */
export const WORKFLOW_STEP_SUMMARIES: Record<WorkflowStepType, string> = {
  send: "Perform a comms send through notify(); the whole gate applies (consent, suppression, quiet hours, cap).",
  wait: "Let time pass. Nothing may arrive; the run parks until the deadline.",
  await:
    "Let time pass until an external event arrives, or until the timeout — the timeout is itself a branch.",
  resolve: "Fetch one fact into facts (audience membership, cart, order, contact).",
  transform:
    "Evaluate a pure JSONata expression over facts and input; the result becomes a fact. A mapping, not a program.",
  switch: "Branch on facts. Pure and recorded: the run shows the facts it decided on.",
  foreach:
    "Run a short linear sequence once per item in a bounded list. One step, no waits inside; the item is bound in facts.",
  workflow:
    "Call another published workflow; its version is pinned onto a child run. v1 requires a callee that does not wait.",
  export:
    "Create a report export (dataset + declared filters) and put its id, link and row count into facts for a later send.",
  end: "Terminate the run, optionally recording why.",
};

/** Steps that park a run. Inline driver forbids them (RFC-002 §7 acceptance 7). */
export function stepIsBlocking(type: WorkflowStepType): boolean {
  return type === "wait" || type === "await";
}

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

/**
 * Transform expressions are JSONata — pure, total, no I/O (RFC-001 §12). The determinism denylist is
 * deliberate: an audit record replays facts, so a transform that reads the clock or a random source
 * would make the same run unreproducible. `$eval` is refused outright rather than sandboxed.
 */
const NON_DETERMINISTIC = /\$(now|millis|random|eval|env)\s*\(/;

export function validateTransformExpression(expr: string): string | null {
  if (NON_DETERMINISTIC.test(expr)) {
    return "The expression calls $now/$millis/$random/$eval/$env; a transform must be a pure mapping.";
  }
  try {
    jsonata(expr);
    return null;
  } catch (cause) {
    return `The JSONata expression does not parse: ${cause instanceof Error ? cause.message : String(cause)}`;
  }
}

/** Compile once per execution site; the validator uses the same parser. */
export function compileTransformExpression(expr: string) {
  return jsonata(expr);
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
  | "inline_driver_cannot_block";

export interface WorkflowIssue {
  code: WorkflowIssueCode;
  /** Dotted path into the document, e.g. `steps[2].send.trigger`. */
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
  const shape = stepParametersSchema(type);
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

/** Which step type a raw step object claims, and what it contains that we do not know. */
function detectStepKind(step: Record<string, unknown>): {
  type: WorkflowStepType | null;
  unknownKeys: string[];
  candidates: string[];
} {
  // Modifiers are legal on every step, so they are not "verbs" when deciding what the step is.
  const MODIFIER_KEYS = new Set(["id", "next", "retry", "catch"]);
  const candidates = Object.keys(step).filter((key) => !MODIFIER_KEYS.has(key));
  const known = candidates.filter(isStepType);
  const unknownKeys = candidates.filter((key) => !isStepType(key));
  if (known.length === 1) return { type: known[0] ?? null, unknownKeys, candidates };
  return { type: null, unknownKeys, candidates };
}

function mapZodIssue(
  issue: z.core.$ZodIssue,
  rawSteps: readonly unknown[],
  prefix: readonly PropertyKey[] = [],
): WorkflowIssue {
  const path = [...prefix, ...(issue.path ?? [])];
  const rendered = formatPath(path);
  const stepIndex = path[0] === "steps" && typeof path[1] === "number" ? path[1] : null;
  const rawStep =
    stepIndex !== null && typeof rawSteps[stepIndex] === "object" && rawSteps[stepIndex] !== null
      ? (rawSteps[stepIndex] as Record<string, unknown>)
      : null;
  const detected = rawStep ? detectStepKind(rawStep) : null;

  if (issue.code === "invalid_union") {
    // A step is a union of six strict objects, so zod reports the failure at the step and hides the
    // branch detail inside `errors`. Take the branch that got furthest (fewest issues) — that is the
    // one the author meant — and re-map its first issue so the message names the real problem.
    const branches = (issue.errors ?? []) as z.core.$ZodIssue[][];
    const best = branches.reduce<z.core.$ZodIssue[]>(
      (current, candidate) => (candidate.length < current.length ? candidate : current),
      branches[0] ?? [],
    );
    const [first] = best;
    if (first) return mapZodIssue(first, rawSteps, path);
  }

  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys ?? [];
    const allowed = detected?.type ? stepKeysFor(detected.type) : [];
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

  if (detected?.type && detected.unknownKeys.length > 0) {
    const key = detected.unknownKeys[0] ?? "";
    const suggestion = closestName(key, WORKFLOW_STEP_TYPES);
    return {
      code: "unknown_step_type",
      path: rendered,
      message: suggestion
        ? `Unknown step type "${key}" — did you mean "${suggestion}"? Supported steps: ${WORKFLOW_STEP_TYPES.join(", ")}.`
        : `Unknown step type "${key}". Supported steps: ${WORKFLOW_STEP_TYPES.join(", ")}.`,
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
  if ("switch" in step) {
    for (const entry of step.switch) targets.push(entry.goto);
  }
  if ("await" in step && step.await.onTimeout) targets.push(step.await.onTimeout);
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

  // 1. Friendly step-type detection runs before zod, so an unknown step reads as "did you mean",
  //    not as zod's union error.
  rawSteps.forEach((step, index) => {
    if (typeof step !== "object" || step === null || Array.isArray(step)) {
      issues.push({
        code: "invalid_value",
        path: `steps[${index}]`,
        message: `steps[${index}] must be an object.`,
      });
      prePassPaths.add(`steps[${index}]`);
      return;
    }
    const detected = detectStepKind(step as Record<string, unknown>);
    if (detected.candidates.length > 1) {
      issues.push({
        code: "invalid_value",
        path: `steps[${index}]`,
        message: `A step must have exactly one step verb; found ${detected.candidates.join(", ")}.`,
      });
      prePassPaths.add(`steps[${index}]`);
      return;
    }
    if (detected.type === null) {
      const claimed = detected.candidates[0] ?? "";
      const suggestion = closestName(claimed, WORKFLOW_STEP_TYPES);
      issues.push({
        code: claimed ? "unknown_step_type" : "missing_parameter",
        path: `steps[${index}]`,
        message: claimed
          ? suggestion
            ? `Unknown step type "${claimed}" — did you mean "${suggestion}"? Supported steps: ${WORKFLOW_STEP_TYPES.join(", ")}.`
            : `Unknown step type "${claimed}". Supported steps: ${WORKFLOW_STEP_TYPES.join(", ")}.`
          : "A step must have exactly one of: send, wait, await, resolve, switch, end.",
        ...(suggestion ? { closest: suggestion } : {}),
      });
      prePassPaths.add(`steps[${index}]`);
      return;
    }

    // A duration is one unit. Two units is a typo the union would report as an unknown parameter,
    // which reads as if `minutes` were not a duration at all.
    const stepObject = step as Record<string, unknown>;
    const durations: { path: string; value: unknown }[] = [];
    if (detected.type === "wait") {
      durations.push({ path: `steps[${index}].wait`, value: stepObject.wait });
    }
    if (detected.type === "await" && isPlainObject(stepObject.await)) {
      durations.push({ path: `steps[${index}].await.timeout`, value: stepObject.await.timeout });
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
      const mapped = mapZodIssue(issue, rawSteps);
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

    if ("transform" in step) {
      const problem = validateTransformExpression(step.transform.expr);
      if (problem) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].transform.expr`,
          message: problem,
        });
      }
    }

    if ("foreach" in step) {
      if (step.next) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].next`,
          message: "A foreach continues to the following step; remove `next`.",
        });
      }
      const nestedIds = new Set<string>();
      step.foreach.steps.forEach((nested, nestedIndex) => {
        if (nested.id === END_TARGET) {
          issues.push({
            code: "reserved_step_id",
            path: `steps[${index}].foreach.steps[${nestedIndex}].id`,
            message: `"${END_TARGET}" is reserved as a target; give the nested step another id.`,
          });
        } else if (nestedIds.has(nested.id)) {
          issues.push({
            code: "duplicate_step_id",
            path: `steps[${index}].foreach.steps[${nestedIndex}].id`,
            message: `Nested step id "${nested.id}" is already used in this foreach.`,
          });
        }
        nestedIds.add(nested.id);
      });
      const maxItems = step.foreach.max ?? WORKFLOW_LIMITS.maxForeachItems;
      const worstCase = maxItems * step.foreach.steps.length;
      if (worstCase > WORKFLOW_LIMITS.maxForeachExecutions) {
        issues.push({
          code: "limit_exceeded",
          path: `steps[${index}].foreach`,
          message: `Worst case is ${maxItems} items × ${step.foreach.steps.length} nested steps = ${worstCase} executions; the ceiling is ${WORKFLOW_LIMITS.maxForeachExecutions}. Lower \`max\` or shorten the sequence.`,
        });
      }
    }

    if ("workflow" in step) {
      if (step.workflow.name === document.name) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].workflow.name`,
          message: `A workflow cannot call itself ("${document.name}"); there is no recursion guard in grammar, so it is refused here.`,
        });
      }
    }

    if ("switch" in step) {
      if (step.next) {
        issues.push({
          code: "invalid_value",
          path: `steps[${index}].next`,
          message: "A switch step routes through its cases; remove `next`.",
        });
      }
      const defaults = step.switch.filter((entry) => entry.when === undefined);
      if (defaults.length > 1) {
        issues.push({
          code: "multiple_switch_defaults",
          path: `steps[${index}].switch`,
          message: "A switch may have at most one case without `when`.",
        });
      }
      const lastIndex = step.switch.length - 1;
      step.switch.forEach((entry, caseIndex) => {
        if (entry.when === undefined && caseIndex !== lastIndex) {
          issues.push({
            code: "switch_default_not_last",
            path: `steps[${index}].switch[${caseIndex}]`,
            message: "The default case (no `when`) must be last.",
          });
        }
        // `expr` is a valid fact-path shape, so it would otherwise be accepted as "the fact named
        // expr equals this string" and silently never match. Reject it explicitly.
        if (entry.when && Object.hasOwn(entry.when, "expr")) {
          issues.push({
            code: "feature_not_yet",
            path: `steps[${index}].switch[${caseIndex}].when.expr`,
            message:
              "Expressions are not part of v1. Use a declarative condition (a fact path mapped to a value or operator); `expr` is listed in capabilities.notYet.",
          });
        }
      });
    }

    if ("end" in step && step.next) {
      issues.push({
        code: "invalid_value",
        path: `steps[${index}].next`,
        message: "An end step terminates the run; remove `next`.",
      });
    }

    if (driver === "inline" && stepIsBlocking(stepTypeOf(step))) {
      issues.push({
        code: "inline_driver_cannot_block",
        path: `steps[${index}]`,
        message: "The inline driver cannot run a wait/await step; use the durable driver.",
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

function stepTypeOf(step: WorkflowStep): WorkflowStepType {
  const type = WORKFLOW_STEP_TYPES.find((candidate) => candidate in step);
  if (!type) throw new Error("Unreachable: step without a type");
  return type;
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
