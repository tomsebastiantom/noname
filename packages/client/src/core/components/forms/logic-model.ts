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
  runFormLogicTests,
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
 *   fail, which is the whole point of the test table.
 */

export type ConditionMode = "all" | "any";

export const CONDITION_OPERATOR_LABELS: Record<FormConditionClauseDto["operator"], string> = {
  equals: "is",
  notEquals: "is not",
  in: "is one of",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  exists: "is answered",
};

export const EXPRESSION_OPERATOR_LABELS: Record<string, string> = {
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
};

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

/** Parse what the operator typed into the value the field's type needs. */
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
    if (field && NUMERIC_TYPES.has(field.type)) return pieces.map((piece) => Number(piece));
    return pieces;
  }
  if (field?.type === "checkbox") return raw.trim().toLowerCase() === "true";
  if (field && NUMERIC_TYPES.has(field.type)) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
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

export function blankStep(existing: FormStepDto[]): FormStepDto {
  return {
    key: nextKey(
      "step",
      existing.map((step) => step.key),
    ),
    title: "Step",
    fields: [],
  };
}

export function blankEnding(existing: FormEndingDto[]): FormEndingDto {
  return {
    key: nextKey(
      "ending",
      existing.map((ending) => ending.key),
    ),
    title: "Thank you",
    default: existing.length === 0,
  };
}

/** Exactly one default, and it is last (RFC-FORM-002 §5.2) — enforced as a click, not as an error. */
export function withDefaultLast(endings: FormEndingDto[], key: string): FormEndingDto[] {
  const chosen = endings.find((ending) => ending.key === key);
  if (!chosen) return endings;
  const others = endings
    .filter((ending) => ending.key !== key)
    .map((ending) => ({ ...ending, default: undefined }));
  return [...others, { ...chosen, default: true, visibleIf: undefined }];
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
export function describeCaseData(data: Record<string, unknown>): string {
  const entries = Object.entries(data);
  if (entries.length === 0) return "(no answers)";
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
