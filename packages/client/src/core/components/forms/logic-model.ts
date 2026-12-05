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

/** The exact PUT body the panel sends. One builder, so the body cannot drift from the draft it came from. */
export function saveBody(draft: LogicDraft): Record<string, unknown> {
  const { title, description, ...rest } = draftDefinition(draft);
  return { title, description, ...rest };
}

/**
 * Adds an ending **before the default**, never after it.
 *
 * Appending would place a conditional ending after the fallback and break `default_ending_not_last` on the next
 * save — a click that produces a refused definition. The default stays last by construction.
 */
export function addEndingToDraft(draft: LogicDraft): LogicDraft {
  const ending = blankEnding(draft.endings, draft.fields);
  const defaultIndex = draft.endings.findIndex((candidate) => candidate.default === true);
  const endings =
    defaultIndex < 0
      ? [...draft.endings, ending]
      : [...draft.endings.slice(0, defaultIndex), ending, ...draft.endings.slice(defaultIndex)];
  return { ...draft, endings };
}

export interface AddStepResult {
  draft: LogicDraft;
  /** Set when no free field can form a valid step — the button explains rather than creating an invalid row. */
  problem: string | null;
}

/**
 * Adds a step containing the next **free** field, inserted where that field belongs in the declaration order.
 *
 * Two rules of the definition make the naive version wrong: a step needs a field (`invalid_step`), and steps must
 * follow `fields[]` order (`step_order`). A new step is therefore placed by its field's position rather than
 * appended, and when every field already belongs to a step nothing is created.
 */
export function addStepToDraft(draft: LogicDraft): AddStepResult {
  const assigned = new Set(draft.steps.flatMap((step) => step.fields));
  const free = draft.fields.find((field) => !assigned.has(field.key));
  if (!free) {
    return {
      draft,
      problem: "Every field already belongs to a step — add a field first.",
    };
  }
  const order = new Map(draft.fields.map((field, index) => [field.key, index]));
  const step: FormStepDto = {
    key: nextKey(
      "step",
      draft.steps.map((candidate) => candidate.key),
    ),
    title: "Step",
    fields: [free.key],
  };
  const insertedAt = draft.steps.findIndex(
    (candidate) =>
      Math.min(...candidate.fields.map((key) => order.get(key) ?? Number.MAX_SAFE_INTEGER)) >
      (order.get(free.key) ?? Number.MAX_SAFE_INTEGER),
  );
  const steps =
    insertedAt < 0
      ? [...draft.steps, step]
      : [...draft.steps.slice(0, insertedAt), step, ...draft.steps.slice(insertedAt)];
  return { draft: { ...draft, steps }, problem: null };
}

/**
 * Moves a field, keeping the step structure valid.
 *
 * Reordering `fields[]` reorders what a step's field list has to be and can invert the order of two steps, so the
 * steps are normalised in the same transition — the operator sorts questions, not step keys.
 */
export function moveFieldInDraft(draft: LogicDraft, index: number, direction: -1 | 1): LogicDraft {
  const target = index + direction;
  if (target < 0 || target >= draft.fields.length) return draft;
  const fields = [...draft.fields];
  const [moved] = fields.splice(index, 1);
  if (!moved) return draft;
  fields.splice(target, 0, moved);
  return { ...draft, fields, steps: normalizeSteps(draft.steps, fields) };
}

/** Sorts each step's fields and the steps themselves into declaration order. */
export function normalizeSteps(steps: FormStepDto[], fields: FormAdminFieldDto[]): FormStepDto[] {
  const order = new Map(fields.map((field, index) => [field.key, index]));
  const firstIndexOf = (step: FormStepDto): number =>
    step.fields.reduce(
      (first, key) => Math.min(first, order.get(key) ?? Number.MAX_SAFE_INTEGER),
      Number.MAX_SAFE_INTEGER,
    );
  return steps
    .map((step) => ({ ...step, fields: sortStepFields(step.fields, fields) }))
    .sort((left, right) => firstIndexOf(left) - firstIndexOf(right));
}
