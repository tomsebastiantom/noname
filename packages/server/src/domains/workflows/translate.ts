import type { AggregateTypeDefinition, GuardDefinition } from "@noname/contracts";
import { canonicalJson, fingerprintOf } from "./canonical";
import {
  END_TARGET,
  EVENT_NAME_PATTERN,
  validateWorkflowDocument,
  WORKFLOW_LIMITS,
  type WorkflowCondition,
  type WorkflowConditionValue,
  type WorkflowDocument,
  type WorkflowStep,
} from "./document";
import { validateTransformExpression } from "./expressions";

/**
 * RFC-WORKFLOW-006 — the `aggregate definition → workflow document` translator (A5b, lane L28).
 *
 * The translator is **pure**: an aggregate definition (the JSON `domains/runtime` loads) in, workflow documents out.
 * No store, no HTTP, no clock, no randomness — so the same definition always produces identical documents
 * (`canonicalJson`), which is what makes the backfill idempotent and the parity harness meaningful.
 *
 * ## The embedding, because two models are not isomorphic
 *
 * An aggregate is an **event-multiplexed transition table over a stored state**: `(currentState, event) → target`,
 * with the event's params merged into `context`. A workflow document is a **linear process started by one event**.
 * They are not the same object, so the translator picks the one embedding that survives contact with both:
 *
 *   **one document per (aggregate, event)**, whose input is `{ state, params, context }` and whose job is to compute
 *   *one* transition — the transition function, not the instance's lifetime.
 *
 * The alternative (one document per aggregate, states as steps, transitions as `await` edges) is **not expressible**:
 * a state with two outgoing events would need an "await any of these events" step, and the grammar has no such
 * construct (`await` names exactly one event). One document per aggregate is therefore refused by fact, not taste —
 * see RFC-006 §2 "what cannot be expressed".
 *
 * ## The document's shape (so a reader — and the parity harness — can follow it without trusting the translator)
 *
 * ```
 *   dispatch (switch)      one case per state that handles this event: { state: S } → edge_S
 *                          default                                        → rejected
 *   guard_S  (transform)   only when (S, event) is guarded: $merge([<guard params>, input.params]) — the effective
 *                          guard parameters, exactly the object the engine hands the predicate
 *   check_S  (transform)   only when the equivalence is an expression: its boolean result, as a fact
 *   gate_S   (switch)      only when guarded: the declared equivalence of the guard predicate (a condition inline,
 *                          or `{ check_S: true }` for an expression)
 *                          default                                        → rejected
 *   effect_S (transform)   $merge([input.context, input.params])          (the aggregate type's `assign`)
 *                          next                                           → settle_T
 *   settle_T (end)         reason: "machine-state:T" / "machine-final:T"  (T's terminal classification)
 *   rejected (transform)   $error("Event <event> was rejected in state " & input.state)
 * ```
 *
 * `rejected` fails the run because the vocabulary has no `fail` step, and an `end`-with-reason would report a
 * **rejected** transition as a successful run — the silent-no-op class the grammar exists to prevent. A failed run
 * and a thrown `ValidationError` are the same answer to a caller: *this event does not apply here*.
 *
 * **Two scopes, and they are not the same object** (this is the one place a translation can be silently dead):
 *
 * - a `switch` evaluates its `when` over `{ ...input, ...facts }` (`runner.ts` `executeSwitch`), so a condition path is
 *   top-level: `state` is `input.state`, `effect_x.field` is a fact, `context.field` is `input.context.field`. The
 *   dispatch selector and a condition-shaped guard equivalence both live here;
 * - a `transform` evaluates `expr` over `{ facts, input }`, so its paths are `input.context` / `input.params` /
 *   `facts.<stepId>`.
 *
 * Round 3 of this lane found the first scope the hard way: the dispatch selector was emitted as `input.state`, which
 * resolves to `input.input.state` and can never match, so every document fell through to its rejection step while all
 * 49 tests and 130/44 parity assertions passed. The translation is only "delivered" when
 * `translate-execution.test.ts` advances a real document through `advance()`; a validator-only suite cannot see it.
 *
 * Every difference between the two models that this embedding cannot erase is **reported** in
 * `TranslationReport.differences`; nothing is dropped silently, and every construct the translator cannot express is
 * a typed `AggregateTypeTranslationError` that names it.
 */

/* -------------------------------------------------------------------------------------------------
 * The translated input contract (what a caller must pass; the document reads nothing else)
 * ---------------------------------------------------------------------------------------------- */

/**
 * The input a translated document expects.
 *
 * It is the aggregate type's transition call written as data: the state the instance is in, the event's params, and the
 * context it starts from. `event` is deliberately absent — it is the document's own trigger, which is why there is one
 * document per event instead of one per aggregate.
 *
 * The instance's `revision` is deliberately **not** here: the document never reads it, and the pin/idempotency lives
 * where it already does — the aggregate store's revision and the run's `(definition_id, version)`, with the per-step
 * `{runId}:{stepId}` keys a `send`/`export` step mints (RFC-006 §6). A field the document ignores is a field a caller
 * would be wrong to think it had passed.
 */
export interface AggregateTransitionInput {
  /** A state name of the source definition; selects the row of the transition table. */
  state: string;
  /** The event's params, merged into the context exactly as the engine's `assign` does (params win). */
  params?: Record<string, unknown>;
  /** The instance context the transition starts from. */
  context?: Record<string, unknown>;
}

/* -------------------------------------------------------------------------------------------------
 * Naming rules (deterministic; the parity harness derives its expectations from the same rules)
 * ---------------------------------------------------------------------------------------------- */

/** The workflow event name an aggregate event translates to: the grammar's event names are lower-case only. */
export function workflowEventName(event: string): string {
  return event.trim().toLowerCase();
}

/**
 * A codepoint comparator, not `localeCompare`.
 *
 * The documents' order (and therefore their fingerprints) must not depend on the host's locale or ICU build: `String#localeCompare`
 * orders `"Z"` after `"a"` under some collations and before it under others, which would make the same definition
 * translate differently on two runtime. Byte/codepoint order is total, cheap and stable.
 */
export function compareCodepoints(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** The reserved helper step ids. A state is never used unprefixed, so these cannot collide with one. */
export const TRANSLATED_DISPATCH_STEP = "dispatch";
export const TRANSLATED_REJECTED_STEP = "rejected";

/**
 * The `end.reason` prefixes that carry a target state's terminal classification.
 *
 * **These two strings keep their original spelling on purpose.** They are the *stored format* of workflow documents
 * already published: the document computer reads the target state back with `startsWith`, so renaming the prefix
 * without republishing would make every existing document unresolvable (it would answer "no target state" and every
 * transition on a live instance would fail). Renaming them is a data migration — re-translate and republish the estate
 * (`plan:aggregate-backfill --apply`) in the same operation — not a vocabulary edit. Recorded in the L34 ledger.
 */
export const TRANSLATED_REASON_PREFIX = {
  state: "machine-state:",
  final: "machine-final:",
} as const;

/**
 * The aggregate's context effect, as an expression: `context := { ...context, ...params }`.
 *
 * The engine's transition action is `assign(({context, event}) => ({...context, ...(event.params ?? {})}))`; this is
 * the same merge written in the vocabulary the runner can execute (`$merge` is left-to-right, later wins, and it
 * tolerates an absent `context`/`params` exactly as a spread of `undefined` does).
 */
export const TRANSLATED_EFFECT_EXPR = "$merge([input.context, input.params])";

/** The step id the effective guard parameters are stored under, for state `S`. */
export function translatedGuardStep(state: string): string {
  return `guard_${state}`;
}

/** The step id of the guard's decision point, for state `S`. */
export function translatedGateStep(state: string): string {
  return `gate_${state}`;
}

/**
 * The step id of the *evaluation* of an expression-shaped guard equivalence, for state `S`.
 *
 * A declarative condition is evaluated by the gate switch itself; an expression needs the runner's evaluator, so it
 * gets a transform of its own and the gate switches on its boolean result.
 */
export function translatedGuardCheckStep(state: string): string {
  return `check_${state}`;
}

/** The step id of a transition's effect, for source state `S`. */
export function translatedEffectStep(state: string): string {
  return `effect_${state}`;
}

/** The step id of the `end` that carries target state `T`'s terminal classification. */
export function translatedSettleStep(state: string): string {
  return `settle_${state}`;
}

/** The expression a rejected transition raises: the engine's own sentence, from the document. */
export function translatedRejectionExpr(event: string): string {
  return `$error("Event ${jsonataStringBody(event)} was rejected in state " & input.state)`;
}

/**
 * A state name becomes an **id suffix** and (for guard facts) a **fact path**, so it must satisfy the stricter of the
 * two charsets. Mangling a state would make the document and the definition disagree about the name an operator
 * reads, so a name outside this set is refused by name instead.
 */
export const TRANSLATION_STATE_RE = /^[a-z][a-z0-9_]{0,55}$/;

/** The document name an aggregate's event translates to (the grammar's `name` rule). */
export function translatedDocumentName(aggregateType: string, event: string): string {
  return `${slugOf(aggregateType)}-${slugOf(event)}`;
}

function slugOf(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function jsonataStringBody(value: string): string {
  // JSON's escape rules are a subset of JSONata's for a double-quoted literal, so one encoder serves both.
  return JSON.stringify(value).slice(1, -1);
}

/* -------------------------------------------------------------------------------------------------
 * Guard equivalences (the one thing the translator cannot derive, so the caller declares it)
 * ---------------------------------------------------------------------------------------------- */

/**
 * A declarative condition, **derived from the published grammar** rather than mirrored.
 *
 * The translator's declared guard equivalence is a `switch.when`, so its type is the grammar's own
 * (`workflowConditionSchema`, `document.ts`): a hand-written union here would be a second source of truth that could
 * accept a condition the publish gate refuses. Scope: `{ ...input, ...facts }` (**top-level** paths — `state`,
 * `context.amount`, `params.amount`, or a fact key such as `guard_x.limit`; not `input.state`).
 */
export type TranslatedConditionValue = WorkflowConditionValue;

export type TranslatedCondition = WorkflowCondition;

/**
 * How a named registered guard is expressed in the target model.
 *
 * - `condition` — a declarative condition, for the guards that are a comparison (no functions, no parsing);
 * - `expression` — a pure JSONata expression, for the rest (`$merge`, `$uppercase`, comparisons). Its boolean result
 *   is stored under `guard_<state>` and the gate switches on it.
 *
 * Either way the equivalence is **declared by the caller, never derived**: the guard is a server-side predicate and
 * the document is data, so "these are equal" is an assertion this module cannot prove. `unproven: true` marks a
 * declaration that approximates the predicate rather than mechanically restating it, and the report carries it.
 */
export type GuardEquivalence =
  | { kind: "condition"; condition: TranslatedCondition }
  | { kind: "expression"; expr: string };

export type GuardTranslation = GuardEquivalence & {
  /** The registered guard's `type`, exactly as the definition references it. */
  guard: string;
  /** True when the equivalence approximates the guard (a snapshot parser, a currency normaliser, …). */
  unproven?: boolean;
};

export interface TranslateOptions {
  /** The declared equivalences for the guards this definition references. */
  guards?: readonly GuardTranslation[];
}

/* -------------------------------------------------------------------------------------------------
 * The result
 * ---------------------------------------------------------------------------------------------- */

/** One semantic difference the translation cannot erase. Reported, never swallowed. */
export interface TranslationDifference {
  code: TranslationDifferenceCode;
  /** What differs, in one sentence, naming the construct where there is one. */
  detail: string;
}

export type TranslationDifferenceCode =
  | "run_per_transition"
  | "rejection_is_a_run_failure"
  | "context_effect_is_a_fact"
  | "terminal_state_in_end_reason"
  | "event_renamed"
  | "document_name_normalized"
  | "guard_declared_not_proven"
  | "self_transition_written_as_success"
  | "unreachable_state_not_translated"
  | "dead_end_state_not_flagged_final";

export interface TranslatedDocument {
  /** The aggregate event, exactly as the definition spells it. */
  event: string;
  /** The workflow event the document declares as its trigger (the grammar is lower-case). */
  workflowEvent: string;
  /**
   * The backfill identity: `<aggregate>/v<version>/<event>`. Stable across runs, so a dry-run backfill can tell "this
   * version was already translated" from "translate it".
   */
  identity: string;
  /** `fingerprintOf(document)` — the value the backfill compares to detect a re-translated document. */
  fingerprint: string;
  document: WorkflowDocument;
}

export interface TranslationReport {
  aggregate: string;
  /** The definition version the documents were translated from (preserved: a re-translation is a new version). */
  version: number;
  initial: string;
  /** Every declared state, sorted. */
  states: string[];
  /** The states flagged `final: true`, sorted. */
  finalStates: string[];
  /** Every event, with the workflow name it became. */
  events: { aggregate: string; workflow: string; renamed: boolean }[];
  /** How many `(state, event)` rows the documents carry. */
  transitionCount: number;
  /** How many of those rows are guarded. */
  guardCount: number;
  differences: TranslationDifference[];
}

export interface TranslatedAggregateType {
  documents: TranslatedDocument[];
  report: TranslationReport;
}

/* -------------------------------------------------------------------------------------------------
 * The typed error
 * ---------------------------------------------------------------------------------------------- */

export type AggregateTypeTranslationErrorCode =
  | "invalid_aggregate_type_definition"
  | "invalid_state_id"
  | "unsupported_state_actions"
  | "final_state_with_outgoing_transitions"
  | "unknown_initial_state"
  | "unknown_transition_target"
  | "unsupported_guard"
  | "invalid_guard_equivalence"
  | "unsupported_event_name"
  | "event_name_collision"
  | "document_name_collision"
  | "invalid_document_name"
  | "no_transitions"
  | "limit_exceeded"
  | "invalid_document";

/**
 * A construct the translation cannot express, **named**.
 *
 * This is the whole "never silently drop" rule: the translator has no partial mode. A definition it cannot translate
 * fails with a code and the list of constructs responsible, so a migration cannot proceed past an aggregate whose
 * meaning it would have quietly changed.
 */
export class AggregateTypeTranslationError extends Error {
  readonly code: AggregateTypeTranslationErrorCode;
  /** The constructs responsible, e.g. `["active.addToCart.guard: commerce.payment.matches-checkout"]`. */
  readonly constructs: readonly string[];

  constructor(
    code: AggregateTypeTranslationErrorCode,
    message: string,
    constructs: readonly string[] = [],
  ) {
    super(
      constructs.length > 0
        ? `${code}: ${message} — ${constructs.join("; ")}`
        : `${code}: ${message}`,
    );
    this.name = "AggregateTypeTranslationError";
    this.code = code;
    this.constructs = constructs;
  }
}

/* -------------------------------------------------------------------------------------------------
 * Reading the definition (one place that knows the shape both the engine and the target accept)
 * ---------------------------------------------------------------------------------------------- */

interface ReadTransition {
  event: string;
  target: string;
  guard: GuardDefinition | null;
}

interface ReadState {
  name: string;
  final: boolean;
  transitions: ReadTransition[];
}

interface ReadAggregateType {
  name: string;
  version: number;
  initial: string;
  states: ReadState[];
  events: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read and validate a definition, collecting **every** problem of one kind before throwing.
 *
 * The read is deliberately a second implementation of the engine's contract (`runtime/aggregate-type-definition.ts`) rather than an
 * import of it: `domains/runtime` is deleted by the next lane, and a translator that depends on the thing it
 * replaces cannot outlive it. Where the two differ, the difference is stated: this reader must also prove that the
 * *target* model can carry the construct (a state name that is not a step id is fine for XState and not for us).
 */
function readAggregateType(definition: AggregateTypeDefinition): ReadAggregateType {
  if (!isPlainObject(definition)) {
    throw new AggregateTypeTranslationError(
      "invalid_aggregate_type_definition",
      "an aggregate definition must be an object",
    );
  }
  const name = definition.name;
  const initial = definition.initial;
  const rawStates = definition.states;
  if (typeof name !== "string" || name.length === 0) {
    throw new AggregateTypeTranslationError(
      "invalid_aggregate_type_definition",
      "the definition has no name",
    );
  }
  if (typeof initial !== "string" || initial.length === 0) {
    throw new AggregateTypeTranslationError(
      "invalid_aggregate_type_definition",
      `"${name}" has no initial state`,
    );
  }
  if (!isPlainObject(rawStates)) {
    throw new AggregateTypeTranslationError(
      "invalid_aggregate_type_definition",
      `"${name}" has no states object`,
    );
  }
  const version = typeof definition.version === "number" ? definition.version : 1;

  const stateNames = Object.keys(rawStates).sort();
  // 1. A state name must survive as an id suffix and a fact path.
  const badNames = stateNames.filter((state) => !TRANSLATION_STATE_RE.test(state));
  if (badNames.length > 0) {
    throw new AggregateTypeTranslationError(
      "invalid_state_id",
      `state names must match ${TRANSLATION_STATE_RE.source} (lower-case, digits, underscores) because they become step ids and fact paths`,
      badNames,
    );
  }
  if (!stateNames.includes(initial)) {
    throw new AggregateTypeTranslationError(
      "unknown_initial_state",
      "the initial state is not declared",
      [initial],
    );
  }

  const states: ReadState[] = [];
  const actionProblems: string[] = [];
  const targetProblems: string[] = [];
  const finalWithTransitions: string[] = [];

  for (const stateName of stateNames) {
    const raw = rawStates[stateName] as unknown;
    if (!isPlainObject(raw)) {
      throw new AggregateTypeTranslationError(
        "invalid_aggregate_type_definition",
        "a state must be an object",
        [stateName],
      );
    }
    collectActions(raw.entry, `${stateName}.entry`, actionProblems);
    collectActions(raw.exit, `${stateName}.exit`, actionProblems);
    if (raw.final !== undefined && typeof raw.final !== "boolean") {
      throw new AggregateTypeTranslationError(
        "invalid_aggregate_type_definition",
        "`final` must be a boolean",
        [stateName],
      );
    }
    const rawOn = raw.on ?? {};
    if (!isPlainObject(rawOn)) {
      throw new AggregateTypeTranslationError(
        "invalid_aggregate_type_definition",
        "`on` must be an object",
        [stateName],
      );
    }
    const transitions: ReadTransition[] = [];
    for (const event of Object.keys(rawOn).sort()) {
      const transition = rawOn[event] as unknown;
      if (!isPlainObject(transition) || typeof transition.target !== "string") {
        throw new AggregateTypeTranslationError(
          "invalid_aggregate_type_definition",
          "a transition needs a target",
          [`${stateName}.${event}`],
        );
      }
      if (!stateNames.includes(transition.target)) {
        targetProblems.push(`${stateName}.${event} -> ${transition.target}`);
      }
      collectActions(transition.actions, `${stateName}.${event}.actions`, actionProblems);
      transitions.push({
        event,
        target: transition.target,
        guard: readGuard(transition.guard, `${stateName}.${event}`),
      });
    }
    if (raw.final === true && transitions.length > 0) {
      finalWithTransitions.push(stateName);
    }
    states.push({ name: stateName, final: raw.final === true, transitions });
  }

  if (actionProblems.length > 0) {
    // The engine refuses these too ("actions are not executed by this engine"), so a translator that dropped them
    // would migrate a definition the engine would have rejected — a silent widening of what the system accepts.
    throw new AggregateTypeTranslationError(
      "unsupported_state_actions",
      "entry/exit/transition actions have no execution path in either engine; dropping them would change the definition's intent",
      actionProblems,
    );
  }
  if (finalWithTransitions.length > 0) {
    // XState reaches a `type: "final"` state with `status: "done"` and then **ignores every event** on it (verified
    // against xstate v5: the aggregate builds, the transition is dead config). A document would happily take the edge, so
    // translating it would invent behaviour the running system does not have. Neither engine's answer is "the truth"
    // here — the definition contradicts itself — so it is refused rather than silently picked.
    throw new AggregateTypeTranslationError(
      "final_state_with_outgoing_transitions",
      "a state flagged `final: true` declares outgoing transitions; the engine ignores them once the actor is done, so a document would invent a transition the system cannot take",
      finalWithTransitions.map((state) => `${state} (final)`),
    );
  }
  if (targetProblems.length > 0) {
    throw new AggregateTypeTranslationError(
      "unknown_transition_target",
      "a transition points at a state that is not declared",
      targetProblems,
    );
  }

  const events = [
    ...new Set(states.flatMap((state) => state.transitions.map((transition) => transition.event))),
  ].sort();
  return { name, version, initial, states, events };
}

function collectActions(value: unknown, where: string, problems: string[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value) || value.length > 0) problems.push(where);
}

function readGuard(value: unknown, where: string): GuardDefinition | null {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value) || typeof value.type !== "string" || value.type.length === 0) {
    throw new AggregateTypeTranslationError(
      "invalid_aggregate_type_definition",
      "a guard needs a `type`",
      [where],
    );
  }
  if (value.params !== undefined && !isPlainObject(value.params)) {
    throw new AggregateTypeTranslationError(
      "invalid_aggregate_type_definition",
      "guard params must be an object",
      [where],
    );
  }
  return {
    type: value.type,
    ...(value.params ? { params: value.params as Record<string, unknown> } : {}),
  };
}

/* -------------------------------------------------------------------------------------------------
 * The translation
 * ---------------------------------------------------------------------------------------------- */

type SwitchStep = Extract<WorkflowStep, { kind: "switch" }>;
type SwitchCase = SwitchStep["params"][number];

interface EventName {
  aggregate: string;
  workflow: string;
  renamed: boolean;
}

/**
 * Translate a whole definition: one document per event, in canonical (sorted) order, plus the report.
 *
 * Throws `AggregateTypeTranslationError` — never returns a partial result — when a construct cannot be expressed.
 */
export function translateAggregateTypeDefinition(
  definition: AggregateTypeDefinition,
  options: TranslateOptions = {},
): TranslatedAggregateType {
  const aggregate = readAggregateType(definition);
  if (aggregate.events.length === 0) {
    throw new AggregateTypeTranslationError(
      "no_transitions",
      "a definition with no transition has no event to be triggered by, so a document could express nothing; the migration of such an aggregate is deletion, not translation",
      [aggregate.name],
    );
  }

  const guardTable = readGuardTable(options.guards ?? []);
  const eventNames = readEventNames(aggregate.events);
  // Every guarded transition must have a declared equivalence *before* a document is built: a document with a
  // silently missing edge would be the partial translation this module refuses to produce.
  const missingGuards = aggregate.states
    .flatMap((state) =>
      state.transitions
        .filter((transition) => transition.guard && !guardTable.has(transition.guard.type))
        .map((transition) => `${state.name}.${transition.event}.guard: ${transition.guard!.type}`),
    )
    .sort();
  if (missingGuards.length > 0) {
    throw new AggregateTypeTranslationError(
      "unsupported_guard",
      "a guard is a registered server-side predicate with no declarative equivalent; declare one in TranslateOptions.guards",
      missingGuards,
    );
  }

  for (const entry of eventNames)
    checkDocumentName(translatedDocumentName(aggregate.name, entry.aggregate));
  // Two events can slug to one document name (`a-b` and `a_b` both become `probe-a-b`). A name is the document's
  // identity in the definitions table, so a collision would silently overwrite one event with another.
  const byDocumentName = new Map<string, string[]>();
  for (const entry of eventNames) {
    const name = translatedDocumentName(aggregate.name, entry.aggregate);
    byDocumentName.set(name, [...(byDocumentName.get(name) ?? []), entry.aggregate]);
  }
  const nameCollisions = [...byDocumentName.entries()]
    .filter(([, events]) => events.length > 1)
    .map(([name, events]) => `${name} ← ${events.join(", ")}`);
  if (nameCollisions.length > 0) {
    throw new AggregateTypeTranslationError(
      "document_name_collision",
      "two events of this definition produce the same document name, so one would overwrite the other",
      nameCollisions,
    );
  }

  const differences: TranslationDifference[] = [
    {
      code: "run_per_transition",
      detail:
        "the aggregate holds one instance across every event; a translated document runs once per event and receives the current state as input.state",
    },
    {
      code: "rejection_is_a_run_failure",
      detail:
        "an unhandled event (or a failed guard) throws to the caller in the aggregate and fails the run here; neither changes the state",
    },
    {
      code: "context_effect_is_a_fact",
      detail: `the aggregate mutates context in place; the document records the merged context as the effect_<state> fact and the caller persists it (expr: ${TRANSLATED_EFFECT_EXPR})`,
    },
    {
      code: "terminal_state_in_end_reason",
      detail: `terminal classification travels in the end reason (${TRANSLATED_REASON_PREFIX.final}<state> / ${TRANSLATED_REASON_PREFIX.state}<state>), not as a typed flag on the state`,
    },
  ];

  const renamed = eventNames.filter((entry) => entry.renamed);
  if (renamed.length > 0) {
    differences.push({
      code: "event_renamed",
      detail: `the grammar's event names are lower-case, so ${renamed
        .map((entry) => `${entry.aggregate} → ${entry.workflow}`)
        .join(", ")}`,
    });
  }
  const normalised = aggregate.name !== slugOf(aggregate.name);
  if (normalised) {
    differences.push({
      code: "document_name_normalized",
      detail: `document names must match the grammar's name rule, so "${aggregate.name}" prefixes documents as "${slugOf(aggregate.name)}"`,
    });
  }

  const documents: TranslatedDocument[] = [];
  let transitionCount = 0;
  let guardCount = 0;

  for (const entry of eventNames) {
    const translated = translateEvent(aggregate, entry, guardTable);
    transitionCount += translated.transitionCount;
    guardCount += translated.guardCount;
    const validated = validateWorkflowDocument(translated.document);
    if (!validated.valid) {
      // The translator must not be able to emit a document the publish gate would refuse: if it can, the bug is here.
      throw new AggregateTypeTranslationError(
        "invalid_document",
        `the translated document for "${entry.aggregate}" is not valid`,
        validated.issues.map((issue) => `${issue.path}: ${issue.message}`),
      );
    }
    documents.push({
      event: entry.aggregate,
      workflowEvent: entry.workflow,
      identity: `${aggregate.name}/v${aggregate.version}/${entry.aggregate}`,
      fingerprint: fingerprintOf(validated.document),
      document: validated.document,
    });
  }

  // Reachability is a property of the aggregate, not of one event: report the states no document can lead to.
  const reachable = reachableStates(aggregate);
  const unreachable = aggregate.states
    .map((state) => state.name)
    .filter((name) => !reachable.has(name))
    .sort();
  if (unreachable.length > 0) {
    differences.push({
      code: "unreachable_state_not_translated",
      detail: `declared but unreachable from "${aggregate.initial}", so no document mentions them: ${unreachable.join(", ")}`,
    });
  }
  const deadEnds = aggregate.states
    .filter((state) => state.transitions.length === 0 && !state.final)
    .map((state) => state.name)
    .sort();
  if (deadEnds.length > 0) {
    differences.push({
      code: "dead_end_state_not_flagged_final",
      detail: `no outgoing transition but not flagged final; a document settles them like any other state: ${deadEnds.join(", ")}`,
    });
  }
  const selfTransitions = aggregate.states
    .filter((state) => state.transitions.some((transition) => transition.target === state.name))
    .map((state) => state.name)
    .sort();
  if (selfTransitions.length > 0) {
    differences.push({
      code: "self_transition_written_as_success",
      detail: `the engine reports a self-transition whose params change nothing as a rejection; a document always computes the target, and the caller's write path decides: ${selfTransitions.join(", ")}`,
    });
  }
  for (const entry of aggregate.states.flatMap((state) =>
    state.transitions
      .filter((transition) => transition.guard !== null)
      .map((transition) => ({
        state: state.name,
        event: transition.event,
        guard: transition.guard!,
      })),
  )) {
    if (guardTable.get(entry.guard.type)?.unproven === true) {
      differences.push({
        code: "guard_declared_not_proven",
        detail: `\`${entry.guard.type}\` at ${entry.state}.${entry.event} is declared equivalent, which this module cannot prove`,
      });
    }
  }

  return {
    documents,
    report: {
      aggregate: aggregate.name,
      version: aggregate.version,
      initial: aggregate.initial,
      states: aggregate.states.map((state) => state.name),
      finalStates: aggregate.states.filter((state) => state.final).map((state) => state.name),
      events: eventNames,
      transitionCount,
      guardCount,
      differences,
    },
  };
}

/**
 * Translate one event of a definition.
 *
 * Kept as its own entry point because the migration publishes **per-event** documents (one run per transition), and a
 * dry run must be able to ask "what would this event become" without translating the rest.
 */
export function translateAggregateTypeEvent(
  definition: AggregateTypeDefinition,
  event: string,
  options: TranslateOptions = {},
): TranslatedDocument {
  const translated = translateAggregateTypeDefinition(definition, options);
  const match = translated.documents.find((document) => document.event === event);
  if (!match) {
    throw new AggregateTypeTranslationError(
      "unsupported_event_name",
      "the definition has no such event",
      [event],
    );
  }
  return match;
}

function readEventNames(events: readonly string[]): EventName[] {
  const bad: string[] = [];
  const entries: EventName[] = events.map((event) => {
    const workflow = workflowEventName(event);
    if (!EVENT_NAME_PATTERN.test(workflow)) bad.push(`${event} → ${workflow}`);
    return { aggregate: event, workflow, renamed: workflow !== event };
  });
  if (bad.length > 0) {
    throw new AggregateTypeTranslationError(
      "unsupported_event_name",
      `an event name must become a valid workflow event (${EVENT_NAME_PATTERN.source})`,
      bad,
    );
  }
  const byWorkflow = new Map<string, string[]>();
  for (const entry of entries) {
    byWorkflow.set(entry.workflow, [...(byWorkflow.get(entry.workflow) ?? []), entry.aggregate]);
  }
  const collisions = [...byWorkflow.entries()]
    .filter(([, aggregateTypes]) => aggregateTypes.length > 1)
    .map(([workflow, aggregateTypes]) => `${workflow} ← ${aggregateTypes.join(", ")}`);
  if (collisions.length > 0) {
    // Two events collapsing into one workflow event would silently drop one of them.
    throw new AggregateTypeTranslationError(
      "event_name_collision",
      "two aggregate events translate to the same workflow event name",
      collisions,
    );
  }
  return entries;
}

function checkDocumentName(name: string): void {
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(name)) {
    throw new AggregateTypeTranslationError(
      "invalid_document_name",
      "the aggregate/event pair does not produce a valid workflow document name",
      [name],
    );
  }
}

/**
 * First path segments a **switch condition** must not use: they exist only in a `transform`'s scope
 * (`{ facts, input }`), never in a switch's (`{ ...input, ...facts }`). See `readGuardTable`.
 */
const RESERVED_CONDITION_PREFIXES = new Set(["input", "facts"]);

/**
 * Validate the declared guard equivalences **where they are declared**, so a typo is a named refusal of the guard
 * rather than a late `invalid_document` whose issues mention step paths ("the bug is here") and serialize the construct
 * as `[object Object]`.
 *
 * A condition is validated by the real grammar: it is put in a one-step probe document and the publish gate judges it. An
 * expression is validated by the same parser the runner compiles with (which also applies the determinism denylist).
 */
function readGuardTable(translations: readonly GuardTranslation[]): Map<string, GuardTranslation> {
  const table = new Map<string, GuardTranslation>();
  for (const translation of translations) {
    if (table.has(translation.guard)) {
      throw new AggregateTypeTranslationError(
        "invalid_guard_equivalence",
        "a guard is declared twice",
        [translation.guard],
      );
    }
    if (translation.kind === "expression") {
      if (typeof translation.expr !== "string" || translation.expr.trim().length === 0) {
        throw new AggregateTypeTranslationError(
          "invalid_guard_equivalence",
          "an expression equivalence needs an expr",
          [translation.guard],
        );
      }
      const problem = validateTransformExpression(translation.expr);
      if (problem) {
        throw new AggregateTypeTranslationError("invalid_guard_equivalence", problem, [
          translation.guard,
        ]);
      }
    } else {
      if (
        !isPlainObject(translation.condition) ||
        Object.keys(translation.condition).length === 0
      ) {
        throw new AggregateTypeTranslationError(
          "invalid_guard_equivalence",
          "a condition equivalence needs a condition",
          [translation.guard],
        );
      }
      const probe = validateWorkflowDocument({
        name: "guard-probe",
        trigger: { event: "guard.probe" },
        steps: [
          {
            id: "gate",
            kind: "switch",
            params: [{ when: translation.condition, goto: END_TARGET }, { goto: END_TARGET }],
          },
        ],
      });
      if (!probe.valid) {
        throw new AggregateTypeTranslationError(
          "invalid_guard_equivalence",
          `the declared condition is not a valid workflow condition: ${probe.issues
            .map((issue) => `${issue.path}: ${issue.message}`)
            .join("; ")}`,
          [translation.guard],
        );
      }
      // The grammar cannot catch a path that is *valid but in the wrong scope*: `input.state` is a legal fact path,
      // parses, saturates parity (the document carries the declaration verbatim) — and can never match, because a
      // switch's scope is `{ ...input, ...facts }` where the state is the top-level `state`. That is the round-3 P0
      // one level down, so the alias is refused by name here.
      const misplaced = Object.keys(translation.condition)
        .filter((path) => RESERVED_CONDITION_PREFIXES.has(path.split(".")[0] ?? ""))
        .map((path) => `${translation.guard}: ${path}`);
      if (misplaced.length > 0) {
        throw new AggregateTypeTranslationError(
          "invalid_guard_equivalence",
          "a switch condition is evaluated over `{ ...input, ...facts }`, so its paths are top-level: use `state`, `context.x`, `params.x`, or a fact key such as `guard_<state>.x` — an `input.`/`facts.` prefix belongs to a transform's scope and would never match here",
          misplaced,
        );
      }
    }
    table.set(translation.guard, translation);
  }
  return table;
}

function reachableStates(aggregate: ReadAggregateType): Set<string> {
  const seen = new Set([aggregate.initial]);
  const queue = [aggregate.initial];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    const state = aggregate.states.find((candidate) => candidate.name === current);
    for (const transition of state?.transitions ?? []) {
      if (!seen.has(transition.target)) {
        seen.add(transition.target);
        queue.push(transition.target);
      }
    }
  }
  return seen;
}

function translateEvent(
  aggregate: ReadAggregateType,
  name: EventName,
  guardTable: Map<string, GuardTranslation>,
): { document: WorkflowDocument; transitionCount: number; guardCount: number } {
  const sources = aggregate.states
    .filter((state) => state.transitions.some((transition) => transition.event === name.aggregate))
    .sort((left, right) => compareCodepoints(left.name, right.name));
  if (sources.length === 0) {
    // Unreachable by construction (events are collected from transitions), kept as a named failure rather than an
    // empty document: an empty `steps` array is not a valid workflow.
    throw new AggregateTypeTranslationError(
      "unsupported_event_name",
      "no state handles this event",
      [name.aggregate],
    );
  }

  const edgeSteps: WorkflowStep[] = [];
  const settleTargets = new Set<string>();
  const dispatchCases: SwitchCase[] = [];
  let guardCount = 0;

  for (const state of sources) {
    const transition = state.transitions.find((candidate) => candidate.event === name.aggregate);
    if (!transition) continue;
    settleTargets.add(transition.target);
    const effectId = translatedEffectStep(state.name);
    const settleId = translatedSettleStep(transition.target);

    let entry = effectId;
    if (transition.guard) {
      guardCount += 1;
      const declaration = guardTable.get(transition.guard.type);
      if (!declaration) {
        // Unreachable: `translateAggregateTypeDefinition` refuses an undeclared guard before any document is built.
        throw new AggregateTypeTranslationError(
          "unsupported_guard",
          "a guard has no declared equivalence",
          [`${state.name}.${name.aggregate}.guard: ${transition.guard.type}`],
        );
      }
      const guardId = translatedGuardStep(state.name);
      const checkId = translatedGuardCheckStep(state.name);
      const gateId = translatedGateStep(state.name);
      // The engine hands the guard `{...guard.params, ...event.params}`; the document materialises the same merge so
      // the declared equivalence reads exactly the parameters the predicate would have read.
      edgeSteps.push({
        id: guardId,
        kind: "transform",
        params: { expr: guardParamsExpr(transition.guard) },
        next: declaration.kind === "expression" ? checkId : gateId,
      });
      if (declaration.kind === "expression") {
        // An expression is evaluated by a transform (the runner's only pure evaluator); its boolean result becomes a
        // fact, and the gate switches on that fact — the same two steps a declarative condition collapses into one.
        edgeSteps.push({
          id: checkId,
          kind: "transform",
          params: { expr: declaration.expr },
          next: gateId,
        });
      }
      edgeSteps.push({
        id: gateId,
        kind: "switch",
        params:
          declaration.kind === "expression"
            ? [{ when: { [checkId]: true }, goto: effectId }, { goto: TRANSLATED_REJECTED_STEP }]
            : [{ when: declaration.condition, goto: effectId }, { goto: TRANSLATED_REJECTED_STEP }],
      });
      entry = guardId;
    }

    // The effect is always present: every successful transition merges the params into the context.
    edgeSteps.push({
      id: effectId,
      kind: "transform",
      params: { expr: TRANSLATED_EFFECT_EXPR },
      next: settleId,
    });
    // The switch executor builds its scope as `{ ...input, ...facts }` (runner.ts `executeSwitch`), so a condition
    // path is **top-level**: `state` reads `input.state`, not `input.state` under an `input.` field (round 3: the
    // emitted `"input.state"` selector never matched and every document fell through to its rejection step).
    dispatchCases.push({ when: { state: state.name }, goto: entry });
  }

  if (dispatchCases.length > WORKFLOW_LIMITS.maxSwitchCases - 1) {
    throw new AggregateTypeTranslationError(
      "limit_exceeded",
      `"${name.aggregate}" is handled by ${dispatchCases.length} states; a switch takes at most ${WORKFLOW_LIMITS.maxSwitchCases} cases including its default`,
      [name.aggregate],
    );
  }
  dispatchCases.push({ goto: TRANSLATED_REJECTED_STEP });

  const finalStates = new Set(
    aggregate.states.filter((state) => state.final).map((state) => state.name),
  );
  const settleSteps: WorkflowStep[] = [...settleTargets].sort().map((target) => ({
    id: translatedSettleStep(target),
    kind: "end",
    params: {
      reason: `${finalStates.has(target) ? TRANSLATED_REASON_PREFIX.final : TRANSLATED_REASON_PREFIX.state}${target}`,
    },
  }));

  const steps: WorkflowStep[] = [
    { id: TRANSLATED_DISPATCH_STEP, kind: "switch", params: dispatchCases },
    ...edgeSteps,
    ...settleSteps,
    {
      id: TRANSLATED_REJECTED_STEP,
      kind: "transform",
      params: { expr: translatedRejectionExpr(name.aggregate) },
      next: END_TARGET,
    },
  ];

  if (steps.length > WORKFLOW_LIMITS.maxSteps) {
    throw new AggregateTypeTranslationError(
      "limit_exceeded",
      `"${name.aggregate}" needs ${steps.length} steps; a document takes at most ${WORKFLOW_LIMITS.maxSteps}`,
      [name.aggregate],
    );
  }

  return {
    document: {
      name: translatedDocumentName(aggregate.name, name.aggregate),
      description: `Translated from aggregate definition "${aggregate.name}" v${aggregate.version} (initial: ${aggregate.initial}) for event "${name.aggregate}". Input: { state, params, context }; the merged context is the effect_<state> fact.`,
      trigger: { event: name.workflow },
      steps,
    },
    transitionCount: sources.length,
    guardCount,
  };
}

/**
 * The effective guard params: the engine merges the event's params over the guard's own (`{...guard.params,
 * ...event.params}`), so the document materialises the same object for the equivalence to read.
 *
 * `canonicalJson` sorts the keys, so two definitions that differ only in key order translate identically.
 */
function guardParamsExpr(guard: GuardDefinition): string {
  return `$merge([${canonicalJson(guard.params ?? {})}, input.params])`;
}
