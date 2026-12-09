import type {
  FormAdminFieldDto,
  FormComputedDto,
  FormConditionClauseDto,
  FormConditionDto,
  FormDefinitionDto,
  FormEndingDto,
  FormExpressionDto,
  FormLogicTestDto,
  FormStepDto,
} from "@noname/contracts";
import {
  describeCondition,
  describeExpression,
  evaluateForm,
  labelOf,
  resolveFieldLabel,
  runFormLogicTests,
  validateFormDefinition,
} from "@noname/documents";

/**
 * The logic builder's model — every decision an operator's click makes, as a pure function.
 *
 * The UI is a thin shell over this module so the rules that matter are testable without a DOM, and so the builder
 * cannot send a definition the server will refuse:
 *
 * - a condition is only ever offered **earlier** fields, which is how the forward-reference rule is felt as a UI
 *   constraint rather than as a publish error (RFC-FORM-002 §9);
 * - an empty group is `undefined`, never `{all: []}` — the entrance to the condition builder must not create an
 *   invalid draft;
 * - a fixture records what the definition does *now*, so editing the logic and leaving the fixture makes publish
 *   fail, which is the whole point of the test table;
 * - "what would the server refuse" is answered by **the server's own validator** (`draftProblems`), so Save is
 *   disabled exactly when the same definition would be rejected — one grammar, not a second set of rules.
 */

export type ConditionMode = "all" | "any";

/**
 * Every user-visible string the builder renders.
 *
 * They live here, not in the JSX, because the catalogue owns copy: `FormsAdmin` accepts a `labels` bag (a catalogue
 * handoff while `packages/catalog` is out of this lane's scope) and these are its defaults.
 */
export interface LogicLabels {
  policyHeading: string;
  policyHint: string;
  policyReject: string;
  policyDrop: string;
  visibilityHeading: string;
  visibilityHint: string;
  showOnlyWhen: string;
  requiredOnlyWhen: string;
  firstFieldHint: string;
  addCondition: string;
  clearCondition: string;
  alwaysShown: string;
  allOf: string;
  anyOf: string;
  remove: string;
  value: string;
  valueList: string;
  chooseAnswer: string;
  computedHeading: string;
  computedHint: string;
  addValue: string;
  key: string;
  label: string;
  showToVisitor: string;
  stepsHeading: string;
  stepsHint: string;
  addStep: string;
  stepTitle: string;
  stepShowOnlyWhen: string;
  removeStep: string;
  endingsHeading: string;
  endingsHint: string;
  addEnding: string;
  redirect: string;
  message: string;
  messagePlaceholder: string;
  pipingHint: string;
  makeDefault: string;
  defaultLastHint: string;
  reachWhen: string;
  removeEnding: string;
  casesHeading: string;
  casesHint: string;
  caseName: string;
  caseAnswers: string;
  caseExpected: string;
  caseResult: string;
  casePass: string;
  caseFail: string;
  recordCase: string;
  noCases: string;
  noAnswers: string;
  booleanTrue: string;
  booleanFalse: string;
  addTerm: string;
  unsupportedHere: string;
  problemsHeading: string;
  /** Example in the lookup-table input (a score/price table). */
  mapExample: string;
  /** Example in the redirect input. */
  redirectExample: string;
  operators: Record<string, string>;
  expressions: Record<string, string>;
}

export const LOGIC_LABELS: LogicLabels = {
  policyHeading: "An answer to a hidden question",
  policyHint:
    "Visibility is re-derived from the submitted answers. The default is to reject the submission: an answer to a question the visitor was not shown means a stale tab or a hand-rolled request.",
  policyReject: "Reject the submission",
  policyDrop: "Discard the answer and accept",
  visibilityHeading: "Visibility and required",
  visibilityHint:
    "A condition may only read fields declared above the field it controls — that is what keeps the form acyclic.",
  showOnlyWhen: "Show only when",
  requiredOnlyWhen: "Required only when",
  firstFieldHint: "The first field cannot be conditional — there is nothing above it to read.",
  addCondition: "Add condition",
  clearCondition: "Clear",
  alwaysShown: "Always shown.",
  allOf: "all of",
  anyOf: "any of",
  remove: "Remove",
  value: "value",
  valueList: "a, b, c",
  chooseAnswer: "choose an answer…",
  computedHeading: "Calculated values",
  computedHint:
    "The server computes these on submit and stores them beside the answers. The visitor sees a live preview of the same expression; the stored value is the server's.",
  addValue: "Add value",
  key: "Key",
  label: "Label",
  showToVisitor: "show to visitor",
  stepsHeading: "Steps",
  stepsHint:
    "Steps are presentation: a field belongs to at most one step, and a skipped step's fields are not required. Fields in no step render before step 1.",
  addStep: "Add step",
  stepTitle: "Title",
  stepShowOnlyWhen: "Show this step only when",
  removeStep: "Remove step",
  endingsHeading: "Endings",
  endingsHint:
    'The first matching ending wins and exactly one default is last. The chosen ending is stored with the submission, so "which outcome did they reach" is reportable after any later edit.',
  addEnding: "Add ending",
  redirect: "Redirect (optional)",
  message: "Message",
  messagePlaceholder: "Thanks ${/form/name}, we'll call you at ${/form/phone}.",
  pipingHint: "Piping: ${/form/name}",
  makeDefault: "default (last)",
  defaultLastHint: "The default ending always matches last.",
  reachWhen: "Reach this ending when",
  removeEnding: "Remove ending",
  casesHeading: "Logic test cases",
  casesHint:
    "A row records what this form does for one set of answers. Publishing re-runs every row, so a later edit that changes a branch cannot ship unnoticed.",
  caseName: "Case name",
  caseAnswers: "Answers",
  caseExpected: "Expected",
  caseResult: "Result",
  casePass: "pass",
  caseFail: "does not match",
  recordCase: "Record case",
  noCases: "No cases yet.",
  noAnswers: "(no answers)",
  booleanTrue: "true",
  booleanFalse: "false",
  addTerm: "Add term",
  unsupportedHere: "Author this branch in the visibility builder.",
  problemsHeading: "This draft cannot be saved yet",
  mapExample: "yes=2, no=0",
  redirectExample: "/tuition",
  operators: {
    equals: "is",
    notEquals: "is not",
    in: "is one of",
    gt: "is greater than",
    gte: "is at least",
    lt: "is less than",
    lte: "is at most",
    exists: "is answered",
  },
  expressions: {
    const: "number",
    field: "answer",
    add: "add",
    sub: "subtract",
    mul: "multiply",
    div: "divide",
    sum: "sum",
    min: "minimum",
    max: "maximum",
    avg: "average",
    round: "round",
    count: "count answered",
    length: "text length",
    map: "lookup table",
    if: "if / then / else",
  },
};

/** The catalogue's `labels` prop merged over the defaults. */
export function resolveLabels(overrides?: Partial<LogicLabels> | null): LogicLabels {
  if (!overrides) return LOGIC_LABELS;
  return {
    ...LOGIC_LABELS,
    ...overrides,
    operators: { ...LOGIC_LABELS.operators, ...(overrides.operators ?? {}) },
    expressions: { ...LOGIC_LABELS.expressions, ...(overrides.expressions ?? {}) },
  };
}

const NUMERIC_TYPES = new Set(["number", "rating"]);

/** The operator set a field type can use. `exists` is always available; `in` needs declared options. */
export function operatorsForField(
  field: FormAdminFieldDto | undefined,
): FormConditionClauseDto["operator"][] {
  const base: FormConditionClauseDto["operator"][] = ["equals", "notEquals", "exists"];
  if (!field) return base;
  if (NUMERIC_TYPES.has(field.type)) return [...base, "gt", "gte", "lt", "lte"];
  if (field.type === "date") return [...base, "gt", "gte", "lt", "lte"];
  if (
    (field.type === "select" || field.type === "multiselect") &&
    (field.options?.length ?? 0) > 0
  ) {
    return [...base, "in"];
  }
  return base;
}

/** The fields a condition on `fields[index]` may reference: strictly earlier ones. */
export function earlierFields(fields: FormAdminFieldDto[], index: number): FormAdminFieldDto[] {
  return fields.slice(0, Math.max(index, 0));
}

/**
 * Computed values as answer-shaped choices, so an ending's condition can express an outcome band (`score >= 80`).
 * Endings are evaluated after the computation, which is why they — and only they — may read one.
 */
export function computedChoices(computed: FormComputedDto[]): FormAdminFieldDto[] {
  return computed.map((entry) => ({
    key: entry.key,
    type: "number",
    label: entry.label,
  }));
}

export function conditionMode(condition: FormConditionDto): ConditionMode {
  return "any" in condition ? "any" : "all";
}

export function conditionClauses(condition: FormConditionDto): FormConditionDto[] {
  if ("all" in condition) return condition.all;
  if ("any" in condition) return condition.any;
  return [condition];
}

/** A condition as `{all|any: clauses}`; an empty list becomes `undefined` so it is never sent. */
export function withClauses(
  mode: ConditionMode,
  clauses: FormConditionDto[],
): FormConditionDto | undefined {
  if (clauses.length === 0) return undefined;
  return mode === "any" ? { any: clauses } : { all: clauses };
}

export function defaultClause(field: FormAdminFieldDto): FormConditionClauseDto {
  if (field.type === "checkbox") {
    return { field: field.key, operator: "equals", value: true };
  }
  const options = field.options ?? [];
  if (field.type === "select" && options.length > 0) {
    return { field: field.key, operator: "equals", value: options[0]?.value ?? "" };
  }
  if (field.type === "multiselect" && options.length > 0) {
    return { field: field.key, operator: "in", value: [options[0]?.value ?? ""] };
  }
  if (NUMERIC_TYPES.has(field.type)) return { field: field.key, operator: "equals", value: 0 };
  if (field.type === "date") return { field: field.key, operator: "exists" };
  return { field: field.key, operator: "equals", value: "" };
}

/**
 * Parse what the operator typed into the value the field's type needs.
 *
 * A non-numeric entry stays the string the operator typed; it is never coerced to `0`. A silent zero becomes a rule
 * ("amount is greater than 0") nobody wrote.
 */
export function parseClauseValue(
  field: FormAdminFieldDto | undefined,
  operator: FormConditionClauseDto["operator"],
  raw: string,
): FormConditionClauseDto["value"] {
  if (operator === "exists") return undefined;
  const pieces = raw
    .split(",")
    .map((piece) => piece.trim())
    .filter(Boolean);
  if (operator === "in") {
    if (field && NUMERIC_TYPES.has(field.type)) {
      return pieces.map((piece) => {
        const value = Number(piece);
        return Number.isFinite(value) ? value : piece;
      });
    }
    return pieces;
  }
  if (field?.type === "checkbox") return raw.trim().toLowerCase() === "true";
  if (field && NUMERIC_TYPES.has(field.type)) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : raw;
  }
  return raw;
}

/** The value as it appears in the input. */
export function formatClauseValue(value: FormConditionClauseDto["value"]): string {
  if (value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
  return String(value);
}

/** One sentence for the card, so an operator reads logic rather than a tree. */
export function describeFieldCondition(
  condition: FormConditionDto | undefined,
  fields: FormAdminFieldDto[],
): string {
  if (!condition) return "";
  const labels: Record<string, string> = {};
  for (const field of fields) labels[field.key] = labelOf(field);
  return describeCondition(condition, labels);
}

export function describeComputed(
  computed: FormComputedDto,
  fields: FormAdminFieldDto[],
  allComputed: FormComputedDto[] = [],
): string {
  const labels: Record<string, string> = {};
  for (const field of fields) labels[field.key] = labelOf(field);
  const computedLabels: Record<string, string> = {};
  for (const entry of allComputed) computedLabels[entry.key] = labelOf(entry);
  return describeExpression(computed.expression, labels, computedLabels);
}

export function blankComputed(
  existing: FormComputedDto[],
  fields: FormAdminFieldDto[],
): FormComputedDto {
  const numeric = fields.find((field) => NUMERIC_TYPES.has(field.type));
  return {
    key: nextKey(
      "total",
      existing.map((entry) => entry.key),
    ),
    label: "Total",
    expression: numeric ? { field: numeric.key } : { const: 0 },
    showToRespondent: true,
  };
}

/**
 * A new step starts with a field, not empty.
 *
 * A step with no field is already an invalid definition, so starting there would greet the operator with a Save that
 * is disabled for a field they never removed. It takes the first field that is not in another step.
 */
export function blankStep(existing: FormStepDto[], fields: FormAdminFieldDto[]): FormStepDto {
  const assigned = new Set(existing.flatMap((step) => step.fields));
  const free = fields.find((field) => !assigned.has(field.key));
  return {
    key: nextKey(
      "step",
      existing.map((step) => step.key),
    ),
    title: "Step",
    fields: free ? [free.key] : [],
  };
}

/**
 * A new ending is **valid on arrival**.
 *
 * The first one is the default; every later one needs a condition (an unconditioned ending would swallow every
 * ending after it), so it starts with a starter clause on the first field — a real condition the operator edits,
 * not an invalid row they have to repair before Save works.
 */
export function blankEnding(existing: FormEndingDto[], fields: FormAdminFieldDto[]): FormEndingDto {
  const key = nextKey(
    "ending",
    existing.map((ending) => ending.key),
  );
  const decided = existing.some((ending) => ending.default === true);
  if (!decided) return { key, title: "Thank you", default: true };
  const starter = fields[0];
  return {
    key,
    title: "Next step",
    ...(starter
      ? {
          visibleIf: {
            all: [{ field: starter.key, operator: "exists" }],
          } as FormConditionDto,
        }
      : {}),
  };
}

export interface PromoteDefaultResult {
  endings: FormEndingDto[];
  /** Set when the promotion cannot produce a savable draft — no field to write a starter condition on. */
  problem: string | null;
}

/**
 * Promotes an ending to the fallback.
 *
 * A default never carries a condition, so demoting the current one would leave an **unconditional non-default
 * ending**: it always matches, which is the exact draft the validator refuses. The demoted ending is therefore
 * given a starter condition (on the first field) that the operator then edits — a visible, savable rule, not a
 * silently invalid row and not a Save button that stops working for something they did not touch.
 */
export function promoteDefault(
  endings: FormEndingDto[],
  key: string,
  fields: FormAdminFieldDto[],
): PromoteDefaultResult {
  const chosen = endings.find((ending) => ending.key === key);
  if (!chosen) return { endings, problem: null };
  const starter = fields[0];
  const demotedNeedsCondition = endings.some(
    (ending) => ending.default === true && ending.key !== key && ending.visibleIf === undefined,
  );
  if (demotedNeedsCondition && !starter) {
    return {
      endings,
      problem: `"${resolveFieldLabel(chosen.title, undefined)}" cannot become the fallback: the ending it replaces needs a condition, and this form has no field to build one on.`,
    };
  }
  return {
    endings: [
      ...endings
        .filter((ending) => ending.key !== key)
        .map((ending) => {
          const withoutDefault = { ...ending, default: undefined };
          if (ending.default !== true || ending.visibleIf !== undefined || !starter) {
            return withoutDefault;
          }
          return {
            ...withoutDefault,
            visibleIf: { all: [{ field: starter.key, operator: "exists" }] } as FormConditionDto,
          };
        }),
      { ...chosen, default: true, visibleIf: undefined },
    ],
    problem: null,
  };
}

/**
 * Steps are presented in field order: the checkbox list is clickable in any order, but the definition's rules are
 * positional (`step_order`), so a remove-then-re-add must not produce an out-of-order step.
 */
export function sortStepFields(stepFields: string[], fields: FormAdminFieldDto[]): string[] {
  const order = new Map(fields.map((field, index) => [field.key, index]));
  return [...stepFields].sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0));
}

/**
 * Why the draft cannot be saved — answered by the same validator the server runs, so Save is disabled exactly when
 * the request would be refused and the operator sees the server's own message.
 */
export function draftProblems(draft: FormDefinitionDto): string[] {
  const result = validateFormDefinition(draft);
  if (result.valid) return [];
  return result.errors.map((error) =>
    error.field ? `${error.field}: ${error.message}` : error.message,
  );
}

/**
 * Records what the definition does for this data, as a fixture.
 *
 * The expectation is snapshotted from the evaluator rather than typed by hand: an operator builds the case they care
 * about, and the table becomes a regression test of exactly the behaviour they saw.
 */
export function recordExpectation(
  definition: FormDefinitionDto,
  name: string,
  data: Record<string, unknown>,
): FormLogicTestDto {
  const result = evaluateForm({ definition, data, mode: "preview" });
  return {
    name,
    data,
    expect: { visible: result.visible, ending: result.ending, computed: result.computed },
  };
}

export interface LogicCaseResult {
  name: string;
  passed: boolean;
  expected: { visible: string[]; ending: string | null };
  actual: { visible: string[]; ending: string | null };
}

/** Re-runs the table against the current draft, so the editor shows the same verdict publish will. */
export function runCases(definition: FormDefinitionDto): LogicCaseResult[] {
  return runFormLogicTests(definition).map((result) => ({
    name: result.name,
    passed: result.passed,
    expected: { visible: result.expected.visible, ending: result.expected.ending },
    actual: { visible: result.actual.visible, ending: result.actual.ending },
  }));
}

/** The fixture's data as `field=value` lines, which is how an operator reads it. */
export function describeCaseData(
  data: Record<string, unknown>,
  emptyLabel = "(no answers)",
): string {
  const entries = Object.entries(data);
  if (entries.length === 0) return emptyLabel;
  return entries
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join("/") : String(value)}`)
    .join(", ");
}

/** Expression operands an operator may pick from: numeric answers and earlier computed values. */
export function expressionFields(
  fields: FormAdminFieldDto[],
  computed: FormComputedDto[],
  currentKey: string,
): { field: FormAdminFieldDto[]; computed: FormComputedDto[] } {
  const index = computed.findIndex((entry) => entry.key === currentKey);
  return {
    field: fields,
    computed: index < 0 ? computed : computed.slice(0, index),
  };
}

function nextKey(prefix: string, taken: string[]): string {
  let index = taken.length + 1;
  let candidate = `${prefix}_${index}`;
  while (taken.includes(candidate)) {
    index += 1;
    candidate = `${prefix}_${index}`;
  }
  return candidate;
}

export type { FormExpressionDto };

/**
 * The draft the panel edits — the whole definition plus the form's id.
 *
 * It lives in the model, not the component, so every transition below is testable as a sequence of operator clicks
 * rather than as JSX.
 */
export interface LogicDraft {
  id: string;
  title: string;
  description: string;
  fields: FormAdminFieldDto[];
  settings: FormDefinitionDto["settings"] & Record<string, unknown>;
  steps: FormStepDto[];
  endings: FormEndingDto[];
  computed: FormComputedDto[];
  logicTests: FormLogicTestDto[];
}

/** The draft as a definition the validators can judge. */
export function draftDefinition(draft: LogicDraft): FormDefinitionDto {
  return {
    title: draft.title,
    description: draft.description.trim() ? draft.description : null,
    fields: draft.fields,
    settings: draft.settings,
    steps: draft.steps,
    endings: draft.endings,
    computed: draft.computed,
    logicTests: draft.logicTests,
  };
}

/**
 * The exact save/publish body the panel sends: the draft's `id` **plus** its definition.
 *
 * The id belongs in this body, not beside it. `saveFormAdmin` destructures it to build the path
 * (`PUT /api/forms/:id`) and `publishFormAdmin` uses it for both its save-first `PUT` and its publish `POST`, so this
 * one value addresses the write *and* names the row. A body without it is not a neutral omission: `String(undefined)`
 * becomes the empty path segment (`/api/forms/`, a 404) and the publish path's `if (!id) return` turns the click into a
 * silent no-op — which is what shipped when `draftBody` became a model builder that only knew `draftDefinition`, whose
 * type excludes the id by construction (walk-b DEF-WB-2, regression from `d79252fe`).
 *
 * Keeping the id in the draft — the object the editor actually renders and every transition spreads — is what makes
 * this the single source of truth: a separate `activeForm.id` argument could disagree with the body it travels in.
 */
export function saveBody(draft: LogicDraft): Record<string, unknown> {
  const { title, description, ...rest } = draftDefinition(draft);
  return { id: draft.id, title, description, ...rest };
}

/**
 * The result of one builder click.
 *
 * `problem` is set when the click was refused; the draft is then the **original** object, so the panel can keep
 * showing exactly what the operator had and explain why nothing happened.
 */
export interface TransitionResult {
  draft: LogicDraft;
  problem: string | null;
}

/** A transition's body: it may refuse on its own, or hand back a candidate draft for the gate to judge. */
type TransitionBody = (draft: LogicDraft) => LogicDraft | TransitionResult;

/**
 * The gate every builder click goes through — the invariant, by construction.
 *
 * A transition is *proposed*, then **the server's own validator judges it**. If the result is not valid, the click is
 * refused: the original draft comes back untouched with the validator's first new problem. That is what makes "a
 * valid draft in yields a valid draft or an explicit refusal out" true by construction — it covers condition scoping
 * (a question moved above the one its condition reads), dangling references, step order, endings and the fixture
 * table, without the model having to enumerate those rules one by one.
 *
 * A draft that is *already* invalid (an operator mid-way through typing a key, or a condition they have not fixed
 * yet) stays editable: the click is allowed as long as it introduces no **new** problem. Refusing everything on an
 * invalid draft would trap the operator in the state they are fixing.
 */
export function applyTransition(draft: LogicDraft, body: TransitionBody): TransitionResult {
  const proposed = body(draft);
  if ("problem" in proposed) {
    return proposed.problem
      ? { draft, problem: proposed.problem }
      : { draft: proposed.draft, problem: null };
  }
  const existing = new Set(draftProblems(draftDefinition(draft)));
  const introduced = draftProblems(draftDefinition(proposed)).filter(
    (problem) => !existing.has(problem),
  );
  if (introduced.length > 0) {
    return { draft, problem: introduced[0] ?? "this change is not valid" };
  }
  return { draft: proposed, problem: null };
}

/**
 * Adds an ending **before the default**, never after it.
 *
 * Appending would place a conditional ending after the fallback and break `default_ending_not_last` on the next
 * save — a click that produces a refused definition. The default stays last by construction.
 */
export function addEndingToDraft(draft: LogicDraft): TransitionResult {
  return applyTransition(draft, (current) => {
    const ending = blankEnding(current.endings, current.fields);
    const defaultIndex = current.endings.findIndex((candidate) => candidate.default === true);
    const endings =
      defaultIndex < 0
        ? [...current.endings, ending]
        : [
            ...current.endings.slice(0, defaultIndex),
            ending,
            ...current.endings.slice(defaultIndex),
          ];
    return { ...current, endings };
  });
}

/**
 * Adds a step containing the next **free** field, or refuses.
 *
 * The definition's rule is stronger than "a step needs a field, and steps are in order": read the steps in order and
 * their fields must be **globally non-decreasing** in `fields[]`. That means a free field lying *inside another
 * step's span* (a step may legitimately own a non-adjacent subset, e.g. `[a, c]`) cannot become a step of its own —
 * `[a, c]` then `[b]` is out of order and no reordering of the step list fixes it. That case is refused with an
 * explanation instead of producing a draft Save has to reject.
 */
export function addStepToDraft(draft: LogicDraft): TransitionResult {
  return applyTransition(draft, (current) => {
    const assigned = new Set(current.steps.flatMap((step) => step.fields));
    const free = current.fields.find((field) => !assigned.has(field.key));
    if (!free) {
      return {
        draft: current,
        problem: "Every field already belongs to a step - add a field first.",
      };
    }
    const order = new Map(current.fields.map((field, index) => [field.key, index]));
    const freeIndex = order.get(free.key) ?? 0;
    const straddling = current.steps.find((step) => {
      const positions = step.fields.map((key) => order.get(key) ?? -1);
      return (
        positions.length > 0 &&
        Math.min(...positions) < freeIndex &&
        freeIndex < Math.max(...positions)
      );
    });
    if (straddling) {
      return {
        draft: current,
        problem: `"${free.key}" sits between questions that already belong to the step "${straddling.key}" - a step may only cover a contiguous span of questions. Move it past that step's questions, or put it in the step.`,
      };
    }
    const step: FormStepDto = {
      key: nextKey(
        "step",
        current.steps.map((candidate) => candidate.key),
      ),
      title: "Step",
      fields: [free.key],
    };
    const steps = orderedSteps([...current.steps, step], current.fields);
    if (!steps) {
      return {
        draft: current,
        problem:
          "That question cannot start a step without reordering the questions - move it first.",
      };
    }
    return { ...current, steps };
  });
}

/**
 * Moves a field, or refuses when the move would produce a definition the server rejects.
 *
 * Two things can go wrong and the gate catches both: a move that slides a question *between* two questions of one
 * step interleaves the spans (no ordering of the step list fixes it), and a move above a question that its own
 * condition reads breaks the forward-reference rule (`name.visibleIf = amount exists`, then `name` moved above
 * `amount`). Reassigning questions between steps, or silently dropping a condition, would be a structural change the
 * operator did not ask for.
 */
export function moveFieldInDraft(
  draft: LogicDraft,
  index: number,
  direction: -1 | 1,
): TransitionResult {
  return applyTransition(draft, (current) => {
    const target = index + direction;
    if (target < 0 || target >= current.fields.length) return current;
    const fields = [...current.fields];
    const [moved] = fields.splice(index, 1);
    if (!moved) return current;
    fields.splice(target, 0, moved);
    const steps = orderedSteps(current.steps, fields);
    if (!steps) {
      return {
        draft: current,
        problem: `Moving "${moved.key}" there would interleave the questions of two steps - move every question of a step together, or edit the step membership first.`,
      };
    }
    return { ...current, fields, steps };
  });
}

/**
 * Removes a field, pruning its step membership.
 *
 * A step that loses its last question is removed too: an empty step is `invalid_step`, and keeping it would leave
 * the operator with a Save that refuses for a row they just emptied.
 *
 * **A logic reference to the removed key is refused, not rewritten.** Deleting a question that a condition, an
 * ending or a total reads would silently change what the form decides, so the gate returns the validator's message
 * naming the reference; the operator removes the clause first. That is a deliberate decision, stated here because
 * the alternative (pruning every citation) is exactly the kind of silent semantic edit the RFC forbids.
 */
export function removeFieldInDraft(draft: LogicDraft, index: number): TransitionResult {
  return applyTransition(draft, (current) => {
    const removed = current.fields[index];
    if (!removed) return current;
    const fields = current.fields.filter((_, position) => position !== index);
    const pruned = current.steps
      .map((step) => ({ ...step, fields: step.fields.filter((key) => key !== removed.key) }))
      .filter((step) => step.fields.length > 0);
    return { ...current, fields, steps: orderedSteps(pruned, fields) ?? pruned };
  });
}

/**
 * Renames a field key, rewriting every reference in the same transition.
 *
 * Steps and conditions name fields by key, so a rename that only edits `fields[]` turns every reference into
 * `unknown_field`. The references are rewritten in one place - step membership, field/step/ending conditions,
 * computed expressions (**both operands of every binary operator**) and the recorded fixtures' answers and expected
 * visible set - so the operator renames a question instead of hunting its citations.
 *
 * A rename onto a key that already exists is refused before anything is written: merging two questions is not a
 * rename, and `duplicate_key` would arrive against a typo rather than an intent.
 */
export function renameFieldKeyInDraft(
  draft: LogicDraft,
  index: number,
  nextKey: string,
): TransitionResult {
  return applyTransition(draft, (current) => {
    const renamed = current.fields[index];
    if (!renamed || renamed.key === nextKey) return current;
    if (current.fields.some((field, position) => position !== index && field.key === nextKey)) {
      return {
        draft: current,
        problem: `"${nextKey}" is already a question on this form - a rename cannot merge two questions.`,
      };
    }
    const from = renamed.key;
    const fields = current.fields.map((field, position) =>
      position === index ? { ...field, key: nextKey } : field,
    );
    const steps = current.steps.map((step) => ({
      ...step,
      fields: sortStepFields(
        step.fields.map((key) => (key === from ? nextKey : key)),
        fields,
      ),
      ...(step.visibleIf === undefined
        ? {}
        : { visibleIf: renameInCondition(step.visibleIf, from, nextKey) }),
    }));
    return {
      ...current,
      fields: fields.map((field) => ({
        ...field,
        ...(field.visibleIf === undefined
          ? {}
          : { visibleIf: renameInCondition(field.visibleIf, from, nextKey) }),
        ...(field.requiredIf === undefined
          ? {}
          : { requiredIf: renameInCondition(field.requiredIf, from, nextKey) }),
      })),
      steps: orderedSteps(steps, fields) ?? steps,
      computed: current.computed.map((entry) => ({
        ...entry,
        expression: renameInExpression(entry.expression, from, nextKey),
      })),
      endings: current.endings.map((ending) => ({
        ...ending,
        ...(ending.visibleIf === undefined
          ? {}
          : { visibleIf: renameInCondition(ending.visibleIf, from, nextKey) }),
      })),
      logicTests: current.logicTests.map((test) => ({
        ...test,
        data: Object.fromEntries(
          Object.entries(test.data).map(([key, value]) => [key === from ? nextKey : key, value]),
        ),
        expect: {
          ...test.expect,
          ...(test.expect.visible === undefined
            ? {}
            : { visible: test.expect.visible.map((key) => (key === from ? nextKey : key)) }),
        },
      })),
    };
  });
}
function renameInCondition(node: FormConditionDto, from: string, to: string): FormConditionDto {
  if ("all" in node) return { all: node.all.map((child) => renameInCondition(child, from, to)) };
  if ("any" in node) return { any: node.any.map((child) => renameInCondition(child, from, to)) };
  const clause = node as { field: string; operator: string; value?: unknown };
  return { ...clause, field: clause.field === from ? to : clause.field } as FormConditionDto;
}

function renameInExpression(
  expression: FormExpressionDto,
  from: string,
  to: string,
): FormExpressionDto {
  if (typeof expression === "number") return expression;
  const operator = Object.keys(expression)[0];
  const argument = (expression as Record<string, unknown>)[operator ?? ""];
  const renameKey = (key: unknown) => (key === from ? to : key);
  switch (operator) {
    case "field":
    case "count":
    case "length":
      return { [operator]: renameKey(argument) } as FormExpressionDto;
    case "map": {
      const lookup = argument as { field: string; table: Record<string, number> };
      return { map: { ...lookup, field: lookup.field === from ? to : lookup.field } };
    }
    case "add":
    case "sub":
    case "mul":
    case "div": {
      // Both operands are expressions — the editor offers a field/nested expression on either side, so renaming
      // only the left one leaves the right one dangling (`total = add(amount, fee)`, rename `fee`).
      const [left, right] = argument as [FormExpressionDto, FormExpressionDto];
      return {
        [operator]: [renameInExpression(left, from, to), renameInExpression(right, from, to)],
      } as FormExpressionDto;
    }
    case "round": {
      // `round(x, places)`: the second operand is a literal place count, not an expression.
      const [value, places] = argument as [FormExpressionDto, number];
      return { round: [renameInExpression(value, from, to), places] };
    }
    case "sum":
    case "min":
    case "max":
    case "avg":
      return {
        [operator]: (argument as FormExpressionDto[]).map((child) =>
          renameInExpression(child, from, to),
        ),
      } as FormExpressionDto;
    case "if": {
      const [condition, thenBranch, elseBranch] = argument as [
        FormConditionDto,
        FormExpressionDto,
        FormExpressionDto,
      ];
      return {
        if: [
          renameInCondition(condition, from, to),
          renameInExpression(thenBranch, from, to),
          renameInExpression(elseBranch, from, to),
        ],
      };
    }
    default:
      return expression;
  }
}

/**
 * Sorts each step's fields and the steps themselves, and returns `null` when the spans **interleave**.
 *
 * The validator walks the steps in order and requires every field position to be greater than the previous one, so
 * a step owning a non-adjacent subset (`[a, c]`) makes the *next* step's `[b]` invalid. Sorting cannot fix that;
 * the caller must repair membership or refuse the action.
 */
export function orderedSteps(
  steps: FormStepDto[],
  fields: FormAdminFieldDto[],
): FormStepDto[] | null {
  const order = new Map(fields.map((field, index) => [field.key, index]));
  const sorted = steps
    .map((step) => ({ ...step, fields: sortStepFields(step.fields, fields) }))
    .sort((left, right) => firstIndex(left, order) - firstIndex(right, order));
  let last = -1;
  for (const step of sorted) {
    for (const key of step.fields) {
      const position = order.get(key);
      if (position === undefined) return null;
      if (position < last) return null;
      last = position;
    }
  }
  return sorted;
}

function firstIndex(step: FormStepDto, order: Map<string, number>): number {
  return step.fields.reduce(
    (first, key) => Math.min(first, order.get(key) ?? Number.MAX_SAFE_INTEGER),
    Number.MAX_SAFE_INTEGER,
  );
}

/** Sorts each step's fields and the steps themselves into declaration order (best effort; see `orderedSteps`). */
export function normalizeSteps(steps: FormStepDto[], fields: FormAdminFieldDto[]): FormStepDto[] {
  return orderedSteps(steps, fields) ?? steps;
}
