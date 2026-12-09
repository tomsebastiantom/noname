import type { AggregateTypeDefinition } from "@noname/contracts";
import { noteSwallowed } from "../../platform/swallowed";
import { canonicalJson } from "./canonical";
import type { WorkflowDocument, WorkflowStep } from "./document";
import { compileTransformExpression } from "./expressions";
import {
  compareCodepoints,
  type GuardTranslation,
  TRANSLATED_DISPATCH_STEP,
  TRANSLATED_REASON_PREFIX,
  TRANSLATED_REJECTED_STEP,
  type TranslatedAggregateType,
  type TranslatedCondition,
  translatedGateStep,
  translatedGuardCheckStep,
  translatedGuardStep,
} from "./translate";

/**
 * RFC-WORKFLOW-006 — the **parity harness** (A5b, lane L28).
 *
 * A translator without this file is a rewrite wearing a translator's name. The harness answers one question — *does
 * the translated document set mean what the aggregate definition means?* — and it answers it from **three** reads, because
 * round 3 showed two were not enough:
 *
 * 1. `aggregateTypeTable(definition)` reads the source: the transition table, the guards (with their params), the terminal
 *    flags, reachability.
 * 2. `extractTranslatedTable(documents)` reads only the produced documents: it follows `dispatch → gate → effect →
 *    settle` and recovers (state, event) → target, which transitions are guarded, the effect expression and the
 *    terminal classification **from the JSON alone**. It never asks the translator what it meant.
 * 3. **The runner** (`translate-execution.test.ts`) executes the documents. This file cannot see a selector that
 *    matches nothing — the extractor reads the same literal the translator emitted — and rounds 1–2 shipped exactly
 *    that, with every structural check green. Execution is the read that judges *meaning*.
 *
 * `compareTranslation` diffs reads 1 and 2, row by row, and reports:
 *
 * - `rows` — the table: one row per check, each with the number of individual cases it compared;
 * - `assertions` — the number of individual comparisons (the *count*, so a harness that silently stopped comparing
 *   fails instead of passing);
 * - `differences` — every mismatch, named, with the row it belongs to. `ok` is true only when there are none.
 *
 * **The harness executes what it compares.** The effect expression and the guard-params expression are evaluated with
 * the runner's own JSONata compiler against probe inputs, and the results are compared with a merge computed in
 * JavaScript here; the expected event vocabulary is restated locally rather than imported. Comparing two string
 * constants would move both sides at once if the translator's constant changed — a tautology, not a check. The
 * declaration *is* the translator's input, so a condition is compared against the caller's declaration (that is the
 * property being verified: the document carries the declaration, not a rewrite of it).
 *
 * It is pure apart from JSONata evaluation (so it is `async`), and it is exported, because the same checks are the
 * acceptance gate for the L29 backfill/cutover: a document the harness rejects must not be published.
 */

/* -------------------------------------------------------------------------------------------------
 * The source side: the aggregate type's own semantics
 * ---------------------------------------------------------------------------------------------- */

/** One row of the source transition table. */
export interface AggregateTransitionRow {
  state: string;
  event: string;
  target: string;
  /** The guard the definition declares, with its params, or null when the row is unguarded. */
  guard: { type: string; params?: Record<string, unknown> } | null;
}

export interface AggregateTable {
  aggregate: string;
  version: number;
  initial: string;
  /** Every declared state, sorted by codepoint. */
  states: string[];
  /** Every state flagged `final: true`, sorted by codepoint. */
  finalStates: string[];
  /** States reachable from `initial`, sorted by codepoint. */
  reachable: string[];
  /** `(state, event) → target`, sorted by event then state (codepoint order). */
  transitions: AggregateTransitionRow[];
}

/**
 * Read the aggregate type's semantics from the definition.
 *
 * Independent of `translate.ts` on purpose: the two reads are the two sides of the comparison, so sharing a reader
 * would compare a thing to itself.
 */
export function aggregateTypeTable(definition: AggregateTypeDefinition): AggregateTable {
  const states = Object.keys(definition.states).sort();
  const transitions: AggregateTransitionRow[] = [];
  for (const state of states) {
    const node = definition.states[state];
    for (const event of Object.keys(node?.on ?? {}).sort()) {
      const transition = node?.on?.[event];
      if (!transition) continue;
      transitions.push({
        state,
        event,
        target: transition.target,
        guard: transition.guard
          ? {
              type: transition.guard.type,
              ...(transition.guard.params ? { params: transition.guard.params } : {}),
            }
          : null,
      });
    }
  }
  transitions.sort((left, right) =>
    left.event === right.event
      ? compareCodepoints(left.state, right.state)
      : compareCodepoints(left.event, right.event),
  );

  const reachable = new Set([definition.initial]);
  const queue = [definition.initial];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const transition of transitions.filter((row) => row.state === current)) {
      if (!reachable.has(transition.target)) {
        reachable.add(transition.target);
        queue.push(transition.target);
      }
    }
  }

  return {
    aggregate: definition.name,
    version: definition.version ?? 1,
    initial: definition.initial,
    states,
    finalStates: states.filter((state) => definition.states[state]?.final === true),
    reachable: [...reachable].sort(compareCodepoints),
    transitions,
  };
}

/* -------------------------------------------------------------------------------------------------
 * The target side: the documents alone
 * ---------------------------------------------------------------------------------------------- */

export interface ExtractedGuard {
  /** The expression stored under `guard_<state>` (the effective guard parameters). */
  paramsExpr: string | null;
  /** The expression stored under `check_<state>`, when the equivalence is an expression. */
  checkExpr: string | null;
  /** The gate's `when`, when the equivalence is a declarative condition. */
  condition: TranslatedCondition | null;
  /** The fact the gate switches on, when the equivalence is an expression (`check_<state>`). */
  fact: string | null;
  /** Whether the gate's fallback is the rejection step. */
  rejectsOnFalse: boolean;
}

export interface ExtractedTransitionRow {
  workflowEvent: string;
  state: string;
  /** The target the chain settles on; null when the chain does not resolve to a settle step. */
  target: string | null;
  /** Whether the settle reason marked the target final. */
  final: boolean;
  guard: ExtractedGuard | null;
  /** The expression of the `effect_<state>` step; null when the chain has no effect step. */
  effectExpr: string | null;
  /** The document's name, so a mismatch names where it came from. */
  document: string;
}

export interface ExtractedTable {
  /** The trigger events the documents declare, sorted by codepoint (the target-side event vocabulary). */
  events: string[];
  /** States seen in dispatch conditions or settle reasons, sorted by codepoint. */
  states: string[];
  /** States settled as final (a `machine-final:` reason), sorted by codepoint. */
  finalStates: string[];
  transitions: ExtractedTransitionRow[];
  /** Step ids a document declares that no dispatch → gate → effect → settle chain reaches (an added step). */
  unexpectedStepIds: string[];
  /** How many documents carried a rejection step with the expected expression. */
  rejectionSteps: number;
  /** How many documents' dispatch default points at the rejection step. */
  rejectionDefaults: number;
}

/** A document set the extractor cannot read as a translation at all (a structural failure, not a mismatch). */
export class ParityExtractionError extends Error {
  constructor(message: string) {
    super(`parity extraction: ${message}`);
    this.name = "ParityExtractionError";
  }
}

const REJECTION_EXPR = /^\$error\("Event .* was rejected in state " & input\.state\)$/;

function stepById(document: WorkflowDocument): Map<string, WorkflowStep> {
  const byId = new Map<string, WorkflowStep>();
  for (const step of document.steps) {
    if (byId.has(step.id)) {
      throw new ParityExtractionError(`"${document.name}" declares step id "${step.id}" twice`);
    }
    byId.set(step.id, step);
  }
  return byId;
}

function switchCases(step: WorkflowStep | undefined, context: string) {
  if (step?.kind !== "switch") {
    throw new ParityExtractionError(`${context} is not a switch step`);
  }
  return step.params;
}

/**
 * The state a dispatch case selects, or null when the case is the default.
 *
 * The path is `state`, not `input.state`: the runner's switch executor builds its scope as `{ ...input, ...facts }`
 * (`runner.ts` `executeSwitch`), so a condition path is top-level. This literal is the one place the extractor assumes
 * the emitted selector, and the execution tests (`translate-execution.test.ts`) are what prove the assumption holds —
 * a harness that only re-read its own literal is how round 2 shipped documents that matched nothing.
 */
function dispatchedState(when: unknown): string | null {
  if (when === undefined) return null;
  if (typeof when !== "object" || when === null || Array.isArray(when)) {
    throw new ParityExtractionError("a dispatch case's `when` is not an object");
  }
  const entries = Object.entries(when as Record<string, unknown>);
  const stateEntry = entries.find(([path]) => path === "state");
  if (entries.length !== 1 || !stateEntry) {
    throw new ParityExtractionError(
      `a dispatch case must select exactly "state", saw ${entries.map(([path]) => path).join(", ")}`,
    );
  }
  if (typeof stateEntry[1] !== "string") {
    throw new ParityExtractionError('a dispatch case\'s "state" is not a string');
  }
  return stateEntry[1];
}

/**
 * Recover the transition table from the documents.
 *
 * Structural surprises throw (`ParityExtractionError`) because the harness cannot compare a shape it cannot read;
 * *semantic* surprises are recorded as values (a missing `next`, an unexpected effect expression) so that
 * `compareTranslation` can report them as mismatches instead of the harness crashing on the first one. That
 * distinction is what lets the harness judge a *wrong* translation rather than only a well-formed one.
 *
 * Every step id a document declares is tracked: an id no chain reaches (a `send` someone added, a leftover `effect_`
 * of a state that no longer has the event) is reported as unexpected — a valid extra step was invisible before.
 */
export function extractTranslatedTable(documents: readonly WorkflowDocument[]): ExtractedTable {
  const events: string[] = [];
  const transitions: ExtractedTransitionRow[] = [];
  const states = new Set<string>();
  const finalStates = new Set<string>();
  const unexpectedStepIds: string[] = [];
  let rejectionSteps = 0;
  let rejectionDefaults = 0;

  for (const document of documents) {
    if (events.includes(document.trigger.event)) {
      throw new ParityExtractionError(
        `two documents declare the trigger "${document.trigger.event}"`,
      );
    }
    events.push(document.trigger.event);
    const byId = stepById(document);
    // Ids a chain reaches, plus the two entry points the shape documents (the dispatch and the rejection step).
    const reached = new Set<string>([TRANSLATED_DISPATCH_STEP, TRANSLATED_REJECTED_STEP]);

    const dispatch = byId.get(TRANSLATED_DISPATCH_STEP);
    const cases = switchCases(dispatch, `"${document.name}" dispatch`);
    const defaults = cases.filter((entry) => entry.when === undefined);
    if (defaults.length > 1) {
      throw new ParityExtractionError(`"${document.name}" has more than one dispatch default`);
    }
    if (defaults[0]?.goto === TRANSLATED_REJECTED_STEP) rejectionDefaults += 1;

    for (const entry of cases) {
      const state = dispatchedState(entry.when);
      if (state === null) continue;
      states.add(state);
      reached.add(entry.goto);
      const row: ExtractedTransitionRow = {
        workflowEvent: document.trigger.event,
        state,
        target: null,
        final: false,
        guard: null,
        effectExpr: null,
        document: document.name,
      };

      // 1. The guard chain: `guard_<state>` (the effective params), then `check_<state>` for an expression
      //    equivalence, then the `gate_<state>` switch that decides.
      let effectId = entry.goto;
      const guardStep = byId.get(translatedGuardStep(state));
      if (effectId === translatedGuardStep(state) && guardStep) {
        if (guardStep.kind !== "transform") {
          throw new ParityExtractionError(
            `"${document.name}" ${translatedGuardStep(state)} is not the guard-params transform`,
          );
        }
        reached.add(guardStep.id);
        const checkId = translatedGuardCheckStep(state);
        const checkStep = guardStep.next === checkId ? byId.get(checkId) : undefined;
        if (checkStep && checkStep.kind !== "transform") {
          throw new ParityExtractionError(
            `"${document.name}" ${checkId} is not the guard-evaluation transform`,
          );
        }
        if (checkStep) reached.add(checkStep.id);
        const gateId = translatedGateStep(state);
        reached.add(gateId);
        const gateCases = switchCases(byId.get(gateId), `"${document.name}" ${gateId}`);
        const gateDefault = gateCases.filter((candidate) => candidate.when === undefined);
        const gateWhen = gateCases.find((candidate) => candidate.when !== undefined);
        if (!gateWhen) {
          throw new ParityExtractionError(`"${document.name}" ${gateId} has no conditional case`);
        }
        const condition = gateWhen.when as TranslatedCondition;
        const conditions = Object.keys(condition);
        const single = conditions.length === 1 ? conditions[0] : undefined;
        row.guard = {
          paramsExpr: guardStep.params.expr,
          checkExpr: checkStep?.params.expr ?? null,
          condition: single === checkId ? null : condition,
          fact: single === checkId ? (single ?? null) : null,
          rejectsOnFalse: gateDefault.some(
            (candidate) => candidate.goto === TRANSLATED_REJECTED_STEP,
          ),
        };
        effectId = gateWhen.goto;
      }

      // 2. The effect: `effect_<state>` merge, whose `next` names the settle step.
      reached.add(effectId);
      const effectStep = byId.get(effectId);
      if (effectStep?.kind === "transform") {
        row.effectExpr = effectStep.params.expr;
        const settleId = effectStep.next;
        const settleStep = settleId ? byId.get(settleId) : undefined;
        if (settleStep?.kind === "end") {
          reached.add(settleStep.id);
          const reason = settleStep.params.reason ?? "";
          for (const [prefix, final] of [
            [TRANSLATED_REASON_PREFIX.final, true],
            [TRANSLATED_REASON_PREFIX.state, false],
          ] as const) {
            if (!reason.startsWith(prefix)) continue;
            row.target = reason.slice(prefix.length);
            row.final = final;
            states.add(row.target);
            if (final) finalStates.add(row.target);
            break;
          }
        }
      }

      transitions.push(row);
    }

    for (const step of document.steps) {
      if (step.id !== TRANSLATED_REJECTED_STEP) continue;
      if (step.kind === "transform" && REJECTION_EXPR.test(step.params.expr)) rejectionSteps += 1;
    }
    for (const step of document.steps) {
      if (!reached.has(step.id)) unexpectedStepIds.push(`${document.name}/${step.id}`);
    }
  }

  transitions.sort((left, right) =>
    left.workflowEvent === right.workflowEvent
      ? compareCodepoints(left.state, right.state)
      : compareCodepoints(left.workflowEvent, right.workflowEvent),
  );

  return {
    events: events.sort(compareCodepoints),
    states: [...states].sort(compareCodepoints),
    finalStates: [...finalStates].sort(compareCodepoints),
    transitions,
    unexpectedStepIds: unexpectedStepIds.sort(compareCodepoints),
    rejectionSteps,
    rejectionDefaults,
  };
}

/* -------------------------------------------------------------------------------------------------
 * The comparison
 * ---------------------------------------------------------------------------------------------- */

export type ParityCheck =
  | "event_names"
  | "transitions"
  | "guards"
  | "effects"
  | "step_shape"
  | "reachable_states"
  | "terminal_classification"
  | "rejection";

export interface ParityRow {
  check: ParityCheck;
  /** What the definition says. */
  expected: string;
  /** What the documents say. */
  actual: string;
  /** How many individual comparisons this row performed. */
  cases: number;
  ok: boolean;
}

export interface ParityDifference {
  code:
    | "event_missing"
    | "event_unexpected"
    | "transition_missing"
    | "transition_unexpected"
    | "transition_target"
    | "guard_missing"
    | "guard_unexpected"
    | "guard_equivalence"
    | "guard_params"
    | "effect_expression"
    | "step_unexpected"
    | "reachable_state_missing"
    | "reachable_state_unexpected"
    | "final_state_missing"
    | "final_state_unexpected"
    | "rejection_step"
    | "rejection_default";
  detail: string;
}

export interface ParityReport {
  aggregate: string;
  version: number;
  rows: ParityRow[];
  /** The translator's own account of what the embedding cannot carry, carried here so one artifact holds both. */
  declaredDifferences: TranslatedAggregateType["report"]["differences"];
  differences: ParityDifference[];
  /** The number of individual comparisons performed — asserted by the tests so a shrinking harness fails. */
  assertions: number;
  ok: boolean;
}

export interface CompareOptions {
  /** The declared guard equivalences the documents were built from (to check the gate carries the declaration). */
  guards?: readonly GuardTranslation[];
}

/** Probe inputs for the executed checks: a merge that adds, one that overrides, and the empty case. */
const EFFECT_PROBES: { context: Record<string, unknown>; params: Record<string, unknown> }[] = [
  { context: { total: 1, keep: true }, params: { total: 2, added: 3 } },
  { context: {}, params: {} },
];

/** Probe params for a guarded transition: one that only adds, one that overrides a guard param. */
const GUARD_PARAM_PROBES: Record<string, unknown>[] = [{ note: "x" }, { limit: 3 }];

/** Does `expr`, evaluated over `{ facts: {}, input: { context, params } }`, produce `{ ...context, ...params }`? */
async function expressionProducesMerge(
  expr: string,
  probe: { context: Record<string, unknown>; params: Record<string, unknown> },
): Promise<boolean> {
  try {
    const value = await compileTransformExpression(expr).evaluate({
      facts: {},
      input: { context: probe.context, params: probe.params },
    });
    return canonicalJson(value) === canonicalJson({ ...probe.context, ...probe.params });
  } catch (cause) {
    // A probe that cannot be evaluated is "not verified", and it is counted rather than silently read as a mismatch.
    noteSwallowed("workflows.translate-parity-probe", cause);
    return false;
  }
}

/** Does `expr` evaluate to the engine's `{ ...guard.params, ...event.params }` for this guard? */
async function expressionProducesGuardParams(
  expr: string,
  guardParams: Record<string, unknown> | undefined,
  probeParams: Record<string, unknown>,
): Promise<boolean> {
  try {
    const value = await compileTransformExpression(expr).evaluate({
      facts: {},
      input: { params: probeParams },
    });
    return canonicalJson(value) === canonicalJson({ ...(guardParams ?? {}), ...probeParams });
  } catch (cause) {
    noteSwallowed("workflows.translate-parity-guard-probe", cause);
    return false;
  }
}

/**
 * The documented event rule, **restated** here rather than imported.
 *
 * `workflowEventName` lives in `translate.ts`; importing it would mean a wrong rename moves the expectation and the
 * document together, which is a tautology. This is a second statement of RFC-006 §2.2 #6, and the two disagreeing is
 * exactly the bug the row exists to catch.
 */
function expectedWorkflowEvent(aggregateEvent: string): string {
  return aggregateEvent.trim().toLowerCase();
}

/** Compare a translation against its definition. Async because the executed checks compile JSONata. */
export async function compareTranslation(
  definition: AggregateTypeDefinition,
  translated: TranslatedAggregateType,
  options: CompareOptions = {},
): Promise<ParityReport> {
  const aggregate = aggregateTypeTable(definition);
  const extracted = extractTranslatedTable(translated.documents.map((entry) => entry.document));
  const rows: ParityRow[] = [];
  const differences: ParityDifference[] = [];

  // 1. The event vocabulary: one document per event, named by the documented lower-case rule.
  const expectedEvents = [...new Set(aggregate.transitions.map((row) => row.event))]
    .map((event) => expectedWorkflowEvent(event))
    .sort(compareCodepoints);
  const eventProblems: string[] = [];
  for (const event of expectedEvents) {
    if (!extracted.events.includes(event)) eventProblems.push(`missing document for "${event}"`);
  }
  for (const event of extracted.events) {
    if (!expectedEvents.includes(event)) eventProblems.push(`unexpected document for "${event}"`);
  }
  for (const problem of eventProblems) {
    differences.push({
      code: problem.startsWith("missing") ? "event_missing" : "event_unexpected",
      detail: problem,
    });
  }
  rows.push({
    check: "event_names",
    expected: expectedEvents.join(", "),
    actual: extracted.events.join(", "),
    cases: expectedEvents.length + extracted.events.length,
    ok: eventProblems.length === 0,
  });

  // 2. The transition table: `(event, state) → target`.
  const declared = new Map(
    aggregate.transitions.map((row) => [
      `${expectedWorkflowEvent(row.event)}\u0000${row.state}`,
      row,
    ]),
  );
  const actual = new Map(
    extracted.transitions.map((row) => [`${row.workflowEvent}\u0000${row.state}`, row]),
  );
  const transitionProblems: string[] = [];
  for (const [key, row] of declared) {
    const translatedRow = actual.get(key);
    const label = `${row.event} at ${row.state}`;
    if (!translatedRow) {
      transitionProblems.push(`${label}: no transition in the documents`);
      differences.push({ code: "transition_missing", detail: label });
      continue;
    }
    if (translatedRow.target !== row.target) {
      transitionProblems.push(
        `${label}: aggregate → ${row.target}, document → ${translatedRow.target ?? "unresolved"}`,
      );
      differences.push({
        code: "transition_target",
        detail: `${label}: aggregate → ${row.target}, document → ${translatedRow.target ?? "unresolved"}`,
      });
    }
  }
  for (const [key, row] of actual) {
    if (declared.has(key)) continue;
    const detail = `${row.workflowEvent} at ${row.state}: no such transition in the definition`;
    transitionProblems.push(detail);
    differences.push({ code: "transition_unexpected", detail });
  }
  rows.push({
    check: "transitions",
    expected: `${declared.size} rows`,
    actual: `${actual.size} rows`,
    cases: declared.size + actual.size,
    ok: transitionProblems.length === 0,
  });

  // 3. Guards: the same rows are guarded, the gate carries the declared equivalence, and the guard-params
  //    transform **executes** the engine's `{...guard.params, ...event.params}` precedence.
  const guardProblems: string[] = [];
  let guardCases = 0;
  for (const [key, row] of declared) {
    const translatedRow = actual.get(key);
    if (!translatedRow) continue;
    guardCases += 1;
    const label = `${row.event} at ${row.state}`;
    if (row.guard === null) {
      if (translatedRow.guard !== null) {
        guardProblems.push(`${label}: the aggregate is unguarded, the document gates it`);
        differences.push({ code: "guard_unexpected", detail: label });
      }
      continue;
    }
    if (translatedRow.guard === null) {
      guardProblems.push(
        `${label}: the aggregate is guarded by ${row.guard.type}, the document is not`,
      );
      differences.push({ code: "guard_missing", detail: `${label} (${row.guard.type})` });
      continue;
    }
    const declaration = options.guards?.find((entry) => entry.guard === row.guard!.type);
    if (!declaration) {
      guardProblems.push(
        `${label}: guarded by ${row.guard.type}, no declared equivalence to compare`,
      );
      differences.push({
        code: "guard_equivalence",
        detail: `${label}: ${row.guard.type} not declared`,
      });
      continue;
    }
    if (!translatedRow.guard.rejectsOnFalse) {
      guardProblems.push(`${label}: the gate does not reject on a failed guard`);
      differences.push({ code: "guard_equivalence", detail: `${label}: gate does not reject` });
    }
    if (declaration.kind === "condition") {
      if (
        !translatedRow.guard.condition ||
        canonicalJson(translatedRow.guard.condition) !== canonicalJson(declaration.condition)
      ) {
        guardProblems.push(`${label}: the gate's condition is not the declared equivalence`);
        differences.push({
          code: "guard_equivalence",
          detail: `${label}: condition differs from the declaration`,
        });
      }
      if (translatedRow.guard.checkExpr !== null) {
        guardProblems.push(`${label}: a condition equivalence was emitted as an expression`);
        differences.push({
          code: "guard_equivalence",
          detail: `${label}: condition equivalence emitted as an expression`,
        });
      }
    } else {
      if (translatedRow.guard.fact !== translatedGuardCheckStep(row.state)) {
        guardProblems.push(
          `${label}: the gate does not switch on ${translatedGuardCheckStep(row.state)}`,
        );
        differences.push({
          code: "guard_equivalence",
          detail: `${label}: gate fact is ${translatedRow.guard.fact ?? "absent"}`,
        });
      }
      if (translatedRow.guard.checkExpr !== declaration.expr) {
        guardProblems.push(`${label}: the evaluated expression is not the declared equivalence`);
        differences.push({
          code: "guard_equivalence",
          detail: `${label}: expression differs from the declaration`,
        });
      }
    }
    // The params transform is executable, so a document that drops the guard's own params fails here, not silently.
    const paramsExpr = translatedRow.guard.paramsExpr;
    if (paramsExpr === null) {
      guardProblems.push(`${label}: the effective guard params are not materialised`);
      differences.push({ code: "guard_params", detail: `${label}: no guard params transform` });
    } else {
      for (const probe of GUARD_PARAM_PROBES) {
        guardCases += 1;
        const ok = await expressionProducesGuardParams(paramsExpr, row.guard.params, probe);
        if (ok) continue;
        const detail = `${label}: the guard params transform does not produce { ...guard.params, ...input.params } for ${canonicalJson(probe)}`;
        guardProblems.push(detail);
        differences.push({ code: "guard_params", detail });
      }
    }
  }
  for (const [key, row] of actual) {
    const aggregateTypeRow = declared.get(key);
    if (aggregateTypeRow) continue;
    guardCases += 1;
    if (row.guard !== null) {
      guardProblems.push(
        `${row.workflowEvent} at ${row.state}: gated without an aggregate transition`,
      );
      differences.push({
        code: "guard_unexpected",
        detail: `${row.workflowEvent} at ${row.state}`,
      });
    }
  }
  rows.push({
    check: "guards",
    expected: `${[...declared.values()].filter((row) => row.guard !== null).length} guarded rows`,
    actual: `${[...actual.values()].filter((row) => row.guard !== null).length} gated rows`,
    cases: guardCases,
    ok: guardProblems.length === 0,
  });

  // 4. Effects: every row's expression is **evaluated** and must produce `{ ...context, ...params }`.
  const effectProblems: string[] = [];
  let effectCases = 0;
  for (const row of actual.values()) {
    const label = `${row.workflowEvent} at ${row.state}`;
    if (row.effectExpr === null) {
      effectCases += 1;
      const detail = `${label}: no effect step`;
      effectProblems.push(detail);
      differences.push({ code: "effect_expression", detail });
      continue;
    }
    for (const probe of EFFECT_PROBES) {
      effectCases += 1;
      const ok = await expressionProducesMerge(row.effectExpr, probe);
      if (ok) continue;
      const detail = `${label}: the effect expression does not produce { ...context, ...params } for ${canonicalJson(probe)}`;
      effectProblems.push(detail);
      differences.push({ code: "effect_expression", detail });
    }
  }
  rows.push({
    check: "effects",
    expected: `${declared.size} rows, each { ...context, ...params }`,
    actual: `${actual.size - effectProblems.length}/${actual.size} rows merge correctly`,
    cases: effectCases,
    ok: effectProblems.length === 0,
  });

  // 5. Step shape: every declared step is reached by a chain, so a valid extra step cannot hide.
  for (const stepId of extracted.unexpectedStepIds) {
    differences.push({ code: "step_unexpected", detail: `${stepId}: no chain reaches this step` });
  }
  const declaredStepCount = extracted.unexpectedStepIds.length + extracted.transitions.length;
  rows.push({
    check: "step_shape",
    expected: "every declared step belongs to a dispatch → gate → effect → settle chain",
    actual:
      extracted.unexpectedStepIds.length === 0
        ? "all steps accounted for"
        : `${extracted.unexpectedStepIds.length} unexpected: ${extracted.unexpectedStepIds.join(", ")}`,
    cases: declaredStepCount,
    ok: extracted.unexpectedStepIds.length === 0,
  });

  // 6. Reachable states: computed on each side from its own table, starting at the definition's initial state.
  const expectedReachable = aggregate.reachable;
  const actualReachable = reachableFrom(extracted.transitions, aggregate.initial);
  const reachProblems: string[] = [];
  for (const state of expectedReachable) {
    if (actualReachable.includes(state)) continue;
    const detail = `"${state}" is reachable in the aggregate and unreachable in the documents`;
    reachProblems.push(detail);
    differences.push({ code: "reachable_state_missing", detail });
  }
  for (const state of actualReachable) {
    if (expectedReachable.includes(state)) continue;
    const detail = `"${state}" is reachable in the documents and unreachable in the aggregate`;
    reachProblems.push(detail);
    differences.push({ code: "reachable_state_unexpected", detail });
  }
  rows.push({
    check: "reachable_states",
    expected: expectedReachable.join(", "),
    actual: actualReachable.join(", ") || "(none)",
    cases: expectedReachable.length + actualReachable.length,
    ok: reachProblems.length === 0,
  });

  // 7. Terminal classification, over **transition targets** on each side.
  //
  //    Filtering by reachability-from-initial was wrong: a final state reachable only from an *unreachable* state is
  //    still a transition target, and its document legitimately settles it as final. Reachability is row 6's job; a
  //    final flag can only be compared where a transition can land.
  const aggregateTargets = new Set(aggregate.transitions.map((row) => row.target));
  const documentTargets = new Set(
    extracted.transitions
      .map((row) => row.target)
      .filter((target): target is string => target !== null),
  );
  const expectedFinal = aggregate.finalStates.filter((state) => aggregateTargets.has(state));
  const actualFinal = extracted.finalStates.filter((state) => documentTargets.has(state));
  const finalProblems: string[] = [];
  for (const state of expectedFinal) {
    if (actualFinal.includes(state)) continue;
    const detail = `"${state}" is a final transition target and no document settles it as final`;
    finalProblems.push(detail);
    differences.push({ code: "final_state_missing", detail });
  }
  for (const state of actualFinal) {
    if (expectedFinal.includes(state)) continue;
    const detail = `"${state}" is settled as final by a document and is not a final transition target in the aggregate`;
    finalProblems.push(detail);
    differences.push({ code: "final_state_unexpected", detail });
  }
  rows.push({
    check: "terminal_classification",
    expected: expectedFinal.join(", ") || "(none)",
    actual: actualFinal.join(", ") || "(none)",
    cases: expectedFinal.length + actualFinal.length,
    ok: finalProblems.length === 0,
  });

  // 8. Rejection: every document can fail the run when its event does not apply.
  const guardedRows = [...declared.values()].filter((row) => row.guard !== null).length;
  const rejectionProblems: string[] = [];
  if (extracted.rejectionSteps !== extracted.events.length) {
    const detail = `${extracted.rejectionSteps} of ${extracted.events.length} documents carry the rejection step`;
    rejectionProblems.push(detail);
    differences.push({ code: "rejection_step", detail });
  }
  if (extracted.rejectionDefaults !== extracted.events.length) {
    const detail = `${extracted.rejectionDefaults} of ${extracted.events.length} dispatch defaults route to it`;
    rejectionProblems.push(detail);
    differences.push({ code: "rejection_default", detail });
  }
  rows.push({
    check: "rejection",
    expected: `${extracted.events.length} documents, ${guardedRows} guarded rows`,
    actual: `${extracted.rejectionSteps} rejection steps, ${extracted.rejectionDefaults} dispatch defaults`,
    cases: extracted.events.length * 2,
    ok: rejectionProblems.length === 0,
  });

  const assertions = rows.reduce((total, row) => total + row.cases, 0);
  return {
    aggregate: aggregate.aggregate,
    version: aggregate.version,
    rows,
    declaredDifferences: translated.report.differences,
    differences,
    assertions,
    ok: differences.length === 0,
  };
}

function reachableFrom(rows: readonly ExtractedTransitionRow[], initial: string): string[] {
  const seen = new Set([initial]);
  const queue = [initial];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const row of rows) {
      if (row.state !== current || row.target === null) continue;
      if (!seen.has(row.target)) {
        seen.add(row.target);
        queue.push(row.target);
      }
    }
  }
  return [...seen].sort(compareCodepoints);
}

/* -------------------------------------------------------------------------------------------------
 * Reporting
 * ---------------------------------------------------------------------------------------------- */

/** The parity table as markdown: the evidence a review reads, and what the progress ledger quotes. */
export function formatParityReport(reports: readonly ParityReport[]): string {
  const lines: string[] = [];
  for (const report of reports) {
    lines.push(
      `### ${report.aggregate} v${report.version} — ${report.ok ? "PARITY OK" : "PARITY FAILED"} (${report.assertions} assertions)`,
      "",
      "| Check | Definition says | Documents say | Cases | Verdict |",
      "|---|---|---|---|---|",
    );
    for (const row of report.rows) {
      lines.push(
        `| ${row.check} | ${row.expected} | ${row.actual} | ${row.cases} | ${row.ok ? "ok" : "**differs**"} |`,
      );
    }
    if (report.differences.length > 0) {
      lines.push("", "Mismatches:", "");
      for (const difference of report.differences) {
        lines.push(`- \`${difference.code}\` — ${difference.detail}`);
      }
    }
    if (report.declaredDifferences.length > 0) {
      lines.push("", "Declared model differences (what the embedding cannot carry):", "");
      for (const difference of report.declaredDifferences) {
        lines.push(`- \`${difference.code}\` — ${difference.detail}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
