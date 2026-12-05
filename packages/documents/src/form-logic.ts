/**
 * Form logic and computation — one declarative language, evaluated identically on both sides.
 *
 * This module is the *only* implementation of "what would this respondent see, what is required, what does the
 * arithmetic say, and which outcome did they reach" (RFC-FORM-002). The submit handler is the authority and calls it
 * before the insert; the renderer calls it for progressive show/hide, live totals and step navigation. There is no
 * second implementation to drift from, and nothing here touches the DOM, the network or the clock: the result is a
 * function of `(definition, data)` alone.
 *
 * Two closed languages, both validated completely at publish:
 *
 * 1. **Conditions** (`visibleIf`, `requiredIf`, a step's `visibleIf`, an ending's `visibleIf`) reuse the audience
 *    engine's node shape and operator set (`domains/audiences/rules.ts`), so an operator who has built an audience
 *    rule recognises a form rule. One scope difference: a clause may only name a field declared **earlier**, which
 *    makes the field graph acyclic *by construction* — no cycle detection, no topological sort, and a single linear
 *    pass over `fields[]` is a complete evaluation.
 * 2. **Expressions** (a computed value) are a closed AST — `const/field/add/sub/mul/div/sum/min/max/avg/round/`
 *    `count/length/map/if`. Never `eval`, never `new Function`, never a JS-subset interpreter: an escape hatch on a
 *    public write path is a remote-code-execution review (RFC-FORM-002 §4, §7 option C).
 *
 * @see docs/2026-11-23/RFC-FORM-002-LOGIC-AND-COMPUTE.md
 */

import { type LocalizedText, labelOf } from "./form-text";

// ---------------------------------------------------------------------------
// CONDITIONS — the audience vocabulary, form-scoped
// ---------------------------------------------------------------------------

export const FORM_CONDITION_OPERATORS = [
  "equals",
  "notEquals",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
] as const;

export type FormConditionOperator = (typeof FORM_CONDITION_OPERATORS)[number];

export type FormConditionScalar = string | number | boolean;

export interface FormConditionClause {
  /** A field declared earlier in `fields[]` (enforced at publish). */
  field: string;
  operator: FormConditionOperator;
  /** Absent for `exists`. An array for `in`. */
  value?: FormConditionScalar | FormConditionScalar[];
}

export interface FormConditionGroup {
  all?: FormConditionNode[];
  any?: FormConditionNode[];
}

export type FormConditionNode = FormConditionClause | FormConditionGroup;

/** Limits copied from the audience engine so an operator meets the same shape twice. */
export const MAX_CONDITION_DEPTH = 8;
export const MAX_CONDITION_NODES = 64;
export const MAX_CLAUSES_PER_GROUP = 32;
export const MAX_IN_VALUES = 100;

// ---------------------------------------------------------------------------
// COMPUTATION — the closed AST
// ---------------------------------------------------------------------------

export interface FormMapLookup {
  field: string;
  /** Literal lookup table: answer → number (score tables, price tables). */
  table: Record<string, number>;
}

/**
 * A bare number is accepted wherever an operand is expected — the RFC's own example is
 * `{ "mul": [ { "field": "amount" }, 0.25 ] }`, and rejecting the literal form would push authors towards
 * `{"const": 0.25}` for no gain.
 */
export type FormExpression =
  | number
  | { const: number }
  | { field: string }
  /** `add`, `sub`, `mul`, `div` are binary arithmetic. */
  | { add: [FormExpression, FormExpression] }
  | { sub: [FormExpression, FormExpression] }
  | { mul: [FormExpression, FormExpression] }
  | { div: [FormExpression, FormExpression] }
  /** Aggregates over numbers. */
  | { sum: FormExpression[] }
  | { min: FormExpression[] }
  | { max: FormExpression[] }
  | { avg: FormExpression[] }
  /** `round(x, places)`, places 0–4. */
  | { round: [FormExpression, number] }
  /** Number of answered items in a visible multiselect/array field. */
  | { count: string }
  /** Trimmed string length. */
  | { length: string }
  | { map: FormMapLookup }
  /** `if(condition, then, else)`. */
  | { if: [FormConditionNode, FormExpression, FormExpression] };

/** Alias kept for the call sites that read "an operand" rather than "an expression". */
export type FormExpressionOperand = FormExpression;

export const EXPRESSION_OPERATORS = [
  "const",
  "field",
  "add",
  "sub",
  "mul",
  "div",
  "sum",
  "min",
  "max",
  "avg",
  "round",
  "count",
  "length",
  "map",
  "if",
] as const;

export type FormExpressionOperator = (typeof EXPRESSION_OPERATORS)[number];

export const MAX_COMPUTED_VALUES = 20;
export const MAX_EXPRESSION_DEPTH = 10;
export const MAX_ROUND_PLACES = 4;
export const MAX_AGGREGATE_OPERANDS = 50;

export interface FormComputedFormat {
  type: "number" | "money" | "percent";
  /** A field holding the ISO currency code, for `money`. */
  currencyField?: string;
  places?: number;
}

export interface FormComputedValue {
  key: string;
  label: LocalizedText;
  expression: FormExpression;
  format?: FormComputedFormat;
  /** Whether the visitor sees it. It is stored on the row either way — derived, never an input. */
  showToRespondent?: boolean;
}

// ---------------------------------------------------------------------------
// STEPS, ENDINGS, TEST CASES
// ---------------------------------------------------------------------------

export const MAX_STEPS = 20;
export const MAX_ENDINGS = 20;
export const MAX_LOGIC_TESTS = 25;

export interface FormStep {
  key: string;
  title: LocalizedText;
  /** Field keys in this step. A field belongs to at most one step. */
  fields: string[];
  /** A skipped step is removed from the visit and its fields are not required (RFC-FORM-002 §5.1). */
  visibleIf?: FormConditionNode;
}

export interface FormEnding {
  key: string;
  title: LocalizedText;
  /** Message shown on the success screen; piping (`${/form/key}`) is presentation and resolved client-side. */
  body?: LocalizedText;
  visibleIf?: FormConditionNode;
  default?: boolean;
  redirectPath?: string;
}

/** A fixture: `{data → expected visible/ending}`. Add-only, run at publish and in the admin panel. */
export interface FormLogicTestCase {
  name: string;
  data: Record<string, unknown>;
  expect: {
    visible?: string[];
    ending?: string | null;
    computed?: Record<string, number>;
  };
}

export type HiddenFieldPolicy = "reject" | "drop";

/** The settings the evaluator reads. `FormSettings` in `forms.ts` extends this. */
export interface FormLogicSettings {
  /**
   * What a submit does with an answer to a field that is not visible under the submitted data.
   * `reject` (default) is RFC-FORM-002 §3 row 1; `drop` is the tolerated-tenant policy (§10.1).
   */
  hiddenFieldPolicy?: HiddenFieldPolicy;
}

/** The logic-facing part of a form definition. `FormDefinition` in `forms.ts` extends this. */
export interface FormLogicDefinition {
  fields: LogicField[];
  steps?: FormStep[];
  endings?: FormEnding[];
  computed?: FormComputedValue[];
  logicTests?: FormLogicTestCase[];
  settings?: FormLogicSettings;
}

/** The fields the evaluator needs. `FormField` in `forms.ts` adds the type-specific members. */
export interface LogicField {
  key: string;
  /** Kept as `string` so this module does not depend on the field-type union (which lives in `forms.ts`). */
  type: string;
  label: LocalizedText;
  required?: boolean;
  visibleIf?: FormConditionNode;
  requiredIf?: FormConditionNode;
}

// ---------------------------------------------------------------------------
// CONDITION VALIDATION (publish gate)
// ---------------------------------------------------------------------------

export interface LogicValidation {
  valid: boolean;
  errors: LogicError[];
}

export interface LogicError {
  field: string;
  code: string;
  message: string;
}

function logicError(field: string, code: string, message: string): LogicError {
  return { field, code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGroup(node: unknown): node is FormConditionGroup {
  if (!isRecord(node)) return false;
  const hasAll = Array.isArray(node.all);
  const hasAny = Array.isArray(node.any);
  return (hasAll || hasAny) && (!hasAll || !hasAny);
}

function isClause(node: unknown): node is FormConditionClause {
  return isRecord(node) && typeof node.field === "string" && typeof node.operator === "string";
}

/**
 * Validates a condition tree against the form's own field order.
 *
 * `allowed` is the set of field keys a clause may name — the fields declared **before** the node's owner. A key that
 * exists later in `fields[]` is a forward reference; a key that does not exist at all is unknown. Both are rejected
 * here, at publish, which is what removes the cycle problem from the evaluator entirely.
 */
export function validateConditionNode(
  node: unknown,
  options: { allowed: ReadonlySet<string>; known: ReadonlySet<string>; owner: string },
): LogicError[] {
  const errors: LogicError[] = [];
  let nodes = 0;

  const visit = (candidate: unknown, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_CONDITION_NODES) {
      errors.push(
        logicError(options.owner, "condition_too_large", "a condition may have at most 64 nodes"),
      );
      return;
    }
    if (depth > MAX_CONDITION_DEPTH) {
      errors.push(
        logicError(
          options.owner,
          "condition_too_deep",
          `a condition may nest at most ${MAX_CONDITION_DEPTH} levels`,
        ),
      );
      return;
    }
    if (isGroup(candidate)) {
      const group = candidate as FormConditionGroup;
      const clauses = (group.all ?? group.any) as unknown[];
      if (clauses.length < 1 || clauses.length > MAX_CLAUSES_PER_GROUP) {
        errors.push(
          logicError(
            options.owner,
            "invalid_condition",
            `a condition group needs 1-${MAX_CLAUSES_PER_GROUP} clauses`,
          ),
        );
        return;
      }
      for (const child of clauses) visit(child, depth + 1);
      return;
    }
    if (!isClause(candidate)) {
      errors.push(logicError(options.owner, "invalid_condition", "invalid condition node"));
      return;
    }
    const clause = candidate as FormConditionClause;
    const unknownKeys = Object.keys(candidate).filter(
      (entry) => !["field", "operator", "value"].includes(entry),
    );
    if (unknownKeys.length > 0) {
      errors.push(
        logicError(options.owner, "invalid_condition", `unknown condition key '${unknownKeys[0]}'`),
      );
    }
    if (!options.known.has(clause.field)) {
      errors.push(
        logicError(
          options.owner,
          "unknown_field",
          `condition references unknown field '${clause.field}'`,
        ),
      );
      return;
    }
    if (!options.allowed.has(clause.field)) {
      errors.push(
        logicError(
          options.owner,
          "forward_reference",
          clause.field === options.owner
            ? `a condition on '${clause.field}' cannot reference itself`
            : `condition may only reference fields declared before it; '${clause.field}' is declared later`,
        ),
      );
      return;
    }
    if (!FORM_CONDITION_OPERATORS.includes(clause.operator)) {
      errors.push(
        logicError(
          options.owner,
          "invalid_operator",
          `unsupported condition operator '${String(clause.operator)}'`,
        ),
      );
      return;
    }
    if (clause.operator === "exists") {
      if ("value" in clause && clause.value !== undefined) {
        errors.push(
          logicError(
            options.owner,
            "invalid_condition",
            "the exists operator does not accept a value",
          ),
        );
      }
      return;
    }
    if (!("value" in clause) || clause.value === undefined) {
      errors.push(logicError(options.owner, "invalid_condition", "a condition value is required"));
      return;
    }
    if (clause.operator === "in") {
      const list = clause.value;
      if (
        !Array.isArray(list) ||
        list.length < 1 ||
        list.length > MAX_IN_VALUES ||
        !list.every(isScalar)
      ) {
        errors.push(
          logicError(
            options.owner,
            "invalid_condition",
            `the in operator needs 1-${MAX_IN_VALUES} scalar values`,
          ),
        );
        return;
      }
      if (list.some(isBlankComparison)) {
        errors.push(logicError(options.owner, "invalid_condition", BLANK_COMPARISON_MESSAGE));
      }
      return;
    }
    if (Array.isArray(clause.value) || !isScalar(clause.value)) {
      errors.push(logicError(options.owner, "invalid_condition", "invalid condition value"));
      return;
    }
    if (isBlankComparison(clause.value)) {
      errors.push(logicError(options.owner, "invalid_condition", BLANK_COMPARISON_MESSAGE));
    }
  };

  visit(node, 0);
  return errors;
}

/**
 * A blank comparison is refused rather than silently dead.
 *
 * Answers are trimmed and a blank string is *not answered*, so `equals ""` can never match anything and
 * `notEquals ""` is always true — two rules that read as conditions and do nothing. "Not answered" is the `exists`
 * operator, and the message says so rather than leaving an operator to discover it at runtime.
 */
const BLANK_COMPARISON_MESSAGE =
  'a blank value never matches an answer — use the "exists" operator for "not answered"';

function isBlankComparison(value: FormConditionScalar): boolean {
  return typeof value === "string" && value.trim().length === 0;
}

function isScalar(value: unknown): value is FormConditionScalar {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

// ---------------------------------------------------------------------------
// EXPRESSION VALIDATION (publish gate)
// ---------------------------------------------------------------------------

const AGGREGATES = ["sum", "min", "max", "avg"] as const;
const BINARY = ["add", "sub", "mul", "div"] as const;

interface ExpressionScope {
  fieldKeys: ReadonlySet<string>;
  /** Computed keys declared earlier than the one being validated (forward references are rejected). */
  earlierComputed: ReadonlySet<string>;
}

/** Maximum nesting depth of an expression node (a node counts as one level). */
export function expressionDepth(expression: unknown, depth = 0): number {
  if (!isRecord(expression)) return depth;
  let deepest = depth + 1;
  for (const value of Object.values(expression)) {
    deepest = Math.max(deepest, walkDepth(value, depth + 1));
  }
  return deepest;
}

function walkDepth(value: unknown, depth: number): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((max, item) => Math.max(max, walkDepth(item, depth)), depth);
  }
  if (isRecord(value)) return expressionDepth(value, depth);
  return depth;
}

export function validateExpression(
  expression: unknown,
  scope: ExpressionScope,
  owner: string,
): LogicError[] {
  const errors: LogicError[] = [];
  if (expressionDepth(expression) > MAX_EXPRESSION_DEPTH) {
    errors.push(
      logicError(
        owner,
        "expression_too_deep",
        `a computed expression may nest at most ${MAX_EXPRESSION_DEPTH} levels`,
      ),
    );
    return errors;
  }

  const visit = (node: unknown): void => {
    if (typeof node === "number") {
      if (!Number.isFinite(node)) {
        errors.push(logicError(owner, "invalid_expression", "an operand must be a finite number"));
      }
      return;
    }
    if (!isRecord(node)) {
      errors.push(logicError(owner, "invalid_expression", "invalid computed expression"));
      return;
    }
    const keys = Object.keys(node);
    if (keys.length !== 1) {
      errors.push(
        logicError(owner, "invalid_expression", "an expression node takes exactly one operator"),
      );
      return;
    }
    const operator = keys[0] as string;
    const argument = node[operator];

    if ((BINARY as readonly string[]).includes(operator)) {
      if (!Array.isArray(argument) || argument.length !== 2) {
        errors.push(
          logicError(owner, "invalid_expression", `${operator} takes exactly two operands`),
        );
        return;
      }
      if (operator === "div") {
        const divisor = argument[1];
        const literal =
          typeof divisor === "number" ? divisor : isRecord(divisor) ? divisor.const : undefined;
        if (literal === 0) {
          errors.push(logicError(owner, "division_by_zero", "cannot divide by a literal zero"));
        }
      }
      for (const child of argument) visit(child);
      return;
    }
    if ((AGGREGATES as readonly string[]).includes(operator)) {
      if (
        !Array.isArray(argument) ||
        argument.length < 1 ||
        argument.length > MAX_AGGREGATE_OPERANDS
      ) {
        errors.push(
          logicError(
            owner,
            "invalid_expression",
            `${operator} takes 1-${MAX_AGGREGATE_OPERANDS} operands`,
          ),
        );
        return;
      }
      for (const child of argument) visit(child);
      return;
    }
    switch (operator) {
      case "const": {
        if (typeof argument !== "number" || !Number.isFinite(argument)) {
          errors.push(
            logicError(owner, "invalid_expression", "a constant must be a finite number"),
          );
        }
        return;
      }
      case "field": {
        visitFieldReference(argument, errors, scope, owner);
        return;
      }
      case "round": {
        if (!Array.isArray(argument) || argument.length !== 2) {
          errors.push(
            logicError(owner, "invalid_expression", "round takes a value and a place count"),
          );
          return;
        }
        const places = argument[1];
        if (
          typeof places !== "number" ||
          !Number.isInteger(places) ||
          places < 0 ||
          places > MAX_ROUND_PLACES
        ) {
          errors.push(
            logicError(owner, "invalid_expression", `round places must be 0-${MAX_ROUND_PLACES}`),
          );
        }
        visit(argument[0]);
        return;
      }
      case "count":
      case "length": {
        if (typeof argument !== "string") {
          errors.push(logicError(owner, "invalid_expression", `${operator} takes a field key`));
          return;
        }
        if (!scope.fieldKeys.has(argument)) {
          errors.push(
            logicError(
              owner,
              "unknown_field",
              `${operator} references unknown field '${argument}'`,
            ),
          );
        }
        return;
      }
      case "map": {
        if (
          !isRecord(argument) ||
          typeof argument.field !== "string" ||
          !isRecord(argument.table)
        ) {
          errors.push(
            logicError(owner, "invalid_expression", "map takes a field and a literal table"),
          );
          return;
        }
        if (!scope.fieldKeys.has(argument.field)) {
          errors.push(
            logicError(owner, "unknown_field", `map references unknown field '${argument.field}'`),
          );
          return;
        }
        const entries = Object.entries(argument.table);
        if (entries.length === 0 || entries.length > 100) {
          errors.push(logicError(owner, "invalid_expression", "a map table needs 1-100 entries"));
          return;
        }
        for (const [, value] of entries) {
          if (typeof value !== "number" || !Number.isFinite(value)) {
            errors.push(
              logicError(
                owner,
                "invalid_expression",
                "every map table value must be a finite number",
              ),
            );
            return;
          }
        }
        return;
      }
      case "if": {
        if (!Array.isArray(argument) || argument.length !== 3) {
          errors.push(
            logicError(owner, "invalid_expression", "if takes a condition and two branches"),
          );
          return;
        }
        // An `if` inside a computed value may read answers and **earlier** computed values — the same reference
        // rule as the `field` node — which is what makes a banded value ("score over 80") expressible.
        const readable = new Set<string>([...scope.fieldKeys, ...scope.earlierComputed]);
        for (const error of validateConditionNode(argument[0], {
          allowed: readable,
          known: readable,
          owner,
        })) {
          errors.push(error);
        }
        visit(argument[1]);
        visit(argument[2]);
        return;
      }
      default:
        errors.push(
          logicError(owner, "invalid_expression", `unsupported expression operator '${operator}'`),
        );
    }
  };

  visit(expression);
  return errors;
}

function visitFieldReference(
  reference: unknown,
  errors: LogicError[],
  scope: ExpressionScope,
  owner: string,
): void {
  if (typeof reference !== "string") {
    errors.push(logicError(owner, "invalid_expression", "field takes a field key"));
    return;
  }
  if (scope.fieldKeys.has(reference) || scope.earlierComputed.has(reference)) return;
  errors.push(
    logicError(
      owner,
      "unknown_field",
      `expression references '${reference}', which is neither a form field nor an earlier computed value`,
    ),
  );
}

// ---------------------------------------------------------------------------
// DEFINITION VALIDATION — one grammar, called by `validateFormDefinition`
// ---------------------------------------------------------------------------

/**
 * Validates the logic half of a form definition: conditions (shape, limits, forward references), computed values
 * (shape, limits, arithmetic, reference order), steps (partition and order), endings (one default, last) and the
 * declared test fixtures (they must pass against this definition).
 *
 * Called from `validateFormDefinition`, so an invalid definition can never be stored — and again at publish, which
 * is where RFC-FORM-002 asks for the forward-reference rule.
 */
export function validateFormLogic(definition: FormLogicDefinition): LogicValidation {
  const errors: LogicError[] = [];
  const fields = Array.isArray(definition.fields) ? definition.fields : [];
  const fieldKeys = new Set<string>();
  for (const field of fields) if (field && typeof field.key === "string") fieldKeys.add(field.key);

  const preceding = new Set<string>();
  for (const field of fields) {
    const owner = field?.key ?? "";
    if (field?.visibleIf !== undefined) {
      errors.push(
        ...validateConditionNode(field.visibleIf, {
          allowed: preceding,
          known: fieldKeys,
          owner,
        }),
      );
    }
    if (field?.requiredIf !== undefined) {
      errors.push(
        ...validateConditionNode(field.requiredIf, {
          allowed: preceding,
          known: fieldKeys,
          owner,
        }),
      );
    }
    if (typeof field?.key === "string") preceding.add(field.key);
  }

  // Endings are evaluated after every computed value, so an outcome band may name one (`score >= 80`). The set is
  // derived from the declaration, not from validation order, so it is available here.
  const computedKeys = new Set<string>(
    (definition.computed ?? [])
      .map((entry) => entry?.key)
      .filter((key): key is string => typeof key === "string"),
  );
  errors.push(...validateSteps(definition, fieldKeys));
  errors.push(...validateEndings(definition, fieldKeys, computedKeys));
  errors.push(...validateComputed(definition, fieldKeys));

  const policy = definition.settings?.hiddenFieldPolicy;
  if (policy !== undefined && policy !== "reject" && policy !== "drop") {
    errors.push(
      logicError(
        "settings.hiddenFieldPolicy",
        "invalid_policy",
        "hiddenFieldPolicy must be reject or drop",
      ),
    );
  }

  if (errors.length === 0) errors.push(...validateLogicTests(definition));
  return { valid: errors.length === 0, errors };
}

function validateComputed(
  definition: FormLogicDefinition,
  fieldKeys: ReadonlySet<string>,
): LogicError[] {
  const errors: LogicError[] = [];
  const computed = definition.computed ?? [];
  if (!Array.isArray(computed)) {
    return [logicError("computed", "invalid_expression", "computed must be a list")];
  }
  if (computed.length > MAX_COMPUTED_VALUES) {
    errors.push(
      logicError(
        "computed",
        "too_many_computed",
        `a form may declare at most ${MAX_COMPUTED_VALUES} computed values`,
      ),
    );
  }
  const seen = new Set<string>();
  const earlier = new Set<string>();
  computed.forEach((entry, index) => {
    const owner = `computed[${index}]`;
    if (!isRecord(entry) || typeof entry.key !== "string") {
      errors.push(logicError(owner, "invalid_computed", "a computed value needs a key"));
      return;
    }
    if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(entry.key)) {
      errors.push(
        logicError(
          entry.key,
          "invalid_key",
          "computed key must start with a lowercase letter and use letters, digits and underscore",
        ),
      );
    }
    if (seen.has(entry.key)) {
      errors.push(logicError(entry.key, "duplicate_key", `duplicate computed key '${entry.key}'`));
    }
    if (fieldKeys.has(entry.key)) {
      errors.push(
        logicError(
          entry.key,
          "duplicate_key",
          `computed key '${entry.key}' collides with a field key`,
        ),
      );
    }
    seen.add(entry.key);
    if (entry.label === undefined || !isValidLocalizedText(entry.label)) {
      errors.push(logicError(entry.key, "required", "computed value label is required"));
    }
    if (entry.format !== undefined) {
      if (
        !isRecord(entry.format) ||
        !["number", "money", "percent"].includes(String(entry.format.type))
      ) {
        errors.push(
          logicError(entry.key, "invalid_computed", "format.type must be number, money or percent"),
        );
      } else if (
        entry.format.type === "money" &&
        entry.format.currencyField !== undefined &&
        !fieldKeys.has(String(entry.format.currencyField))
      ) {
        errors.push(
          logicError(entry.key, "unknown_field", "format.currencyField must name a form field"),
        );
      }
    }
    errors.push(
      ...validateExpression(
        entry.expression,
        { fieldKeys, earlierComputed: new Set(earlier) },
        entry.key,
      ),
    );
    earlier.add(entry.key);
  });
  return errors;
}

function validateSteps(
  definition: FormLogicDefinition,
  fieldKeys: ReadonlySet<string>,
): LogicError[] {
  const errors: LogicError[] = [];
  const steps = definition.steps;
  if (steps === undefined) return errors;
  if (!Array.isArray(steps)) {
    return [logicError("steps", "invalid_step", "steps must be a list")];
  }
  if (steps.length > MAX_STEPS) {
    errors.push(
      logicError("steps", "too_many_steps", `a form may have at most ${MAX_STEPS} steps`),
    );
  }
  const fieldOrder = new Map<string, number>();
  definition.fields.forEach((field, index) => {
    if (typeof field?.key === "string") fieldOrder.set(field.key, index);
  });
  const stepKeys = new Set<string>();
  const assigned = new Map<string, number>();
  let lastFieldIndex = -1;

  steps.forEach((step, index) => {
    const owner = `steps[${index}]`;
    if (!isRecord(step) || typeof step.key !== "string" || step.key.length === 0) {
      errors.push(logicError(owner, "invalid_step", "a step needs a key"));
      return;
    }
    if (stepKeys.has(step.key)) {
      errors.push(logicError(step.key, "duplicate_key", `duplicate step key '${step.key}'`));
    }
    stepKeys.add(step.key);
    if (!isValidLocalizedText(step.title)) {
      errors.push(logicError(step.key, "required", "step title is required"));
    }
    const stepFields = Array.isArray(step.fields) ? step.fields : [];
    if (stepFields.length === 0) {
      errors.push(logicError(step.key, "invalid_step", "a step needs at least one field"));
    }
    let firstIndex = Number.POSITIVE_INFINITY;
    for (const key of stepFields) {
      if (typeof key !== "string" || !fieldKeys.has(key)) {
        errors.push(
          logicError(
            step.key,
            "step_field_unknown",
            `step references unknown field '${String(key)}'`,
          ),
        );
        continue;
      }
      if (assigned.has(key)) {
        errors.push(
          logicError(key, "step_field_repeated", `field '${key}' belongs to more than one step`),
        );
      }
      assigned.set(key, index);
      const position = fieldOrder.get(key) ?? -1;
      firstIndex = Math.min(firstIndex, position);
      if (position < lastFieldIndex) {
        errors.push(
          logicError(
            step.key,
            "step_order",
            `step fields must follow the declaration order of fields[] ('${key}' is out of order)`,
          ),
        );
      }
      lastFieldIndex = Math.max(lastFieldIndex, position);
    }
    // A step condition may only reference fields declared before the step's first field, so a single pass over
    // fields[] is still a complete evaluation.
    const allowed = new Set<string>();
    const cutoff = Number.isFinite(firstIndex) ? firstIndex : Number.POSITIVE_INFINITY;
    for (const [key, position] of fieldOrder) if (position < cutoff) allowed.add(key);
    if (step.visibleIf !== undefined) {
      errors.push(
        ...validateConditionNode(step.visibleIf, { allowed, known: fieldKeys, owner: step.key }),
      );
    }
  });

  return errors;
}

/**
 * A redirect a form may take a visitor to: a **same-origin path**.
 *
 * An ending's `redirectPath` is authored by an operator and followed by an anonymous visitor's browser, so an
 * absolute URL, a protocol-relative `//host`, a backslash normalised to `/`, or an embedded control character is
 * refused at publish *and* re-checked before navigating — `javascript:` and open-redirect payloads both start with
 * a value that would otherwise look like a path.
 */
export function isSafeRedirect(target: string): boolean {
  if (typeof target !== "string" || target.length === 0) return false;
  if (!target.startsWith("/")) return false;
  if (target.startsWith("//")) return false;
  if (target.includes("\\")) return false;
  // Browsers strip tabs/newlines out of a URL, so `/<\t>/host` can become `//host`.
  for (const char of target) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Endings: an optional feature, so **an empty list means "none"**, exactly like an absent one.
 *
 * The admin normalises an untouched draft to `endings: []` (it is how "delete every ending" is expressed), and a
 * form authored before endings existed has the same shape. Refusing `[]` made every such form unsavable the moment
 * the editor opened — the list is a container, not a requirement.
 */
function validateEndings(
  definition: FormLogicDefinition,
  fieldKeys: ReadonlySet<string>,
  computedKeys: ReadonlySet<string>,
): LogicError[] {
  const errors: LogicError[] = [];
  const endings = definition.endings;
  if (endings === undefined) return errors;
  if (!Array.isArray(endings)) {
    return [logicError("endings", "invalid_ending", "endings must be a list")];
  }
  if (endings.length === 0) return errors;
  if (endings.length > MAX_ENDINGS) {
    errors.push(
      logicError("endings", "too_many_endings", `a form may have at most ${MAX_ENDINGS} endings`),
    );
  }
  const keys = new Set<string>();
  let defaults = 0;
  endings.forEach((ending, index) => {
    const owner = `endings[${index}]`;
    if (!isRecord(ending) || typeof ending.key !== "string" || ending.key.length === 0) {
      errors.push(logicError(owner, "invalid_ending", "an ending needs a key"));
      return;
    }
    if (keys.has(ending.key)) {
      errors.push(logicError(ending.key, "duplicate_key", `duplicate ending key '${ending.key}'`));
    }
    keys.add(ending.key);
    if (!isValidLocalizedText(ending.title)) {
      errors.push(logicError(ending.key, "required", "ending title is required"));
    }
    if (ending.default === true) {
      defaults += 1;
      if (index !== endings.length - 1) {
        errors.push(
          logicError(ending.key, "default_ending_not_last", "the default ending must be last"),
        );
      }
      if (ending.visibleIf !== undefined) {
        errors.push(
          logicError(ending.key, "invalid_ending", "the default ending does not take a condition"),
        );
      }
    } else if (ending.visibleIf === undefined) {
      errors.push(
        logicError(
          ending.key,
          "invalid_ending",
          "a non-default ending needs a condition (else it would swallow every later ending)",
        ),
      );
    }
    if (ending.redirectPath !== undefined) {
      if (typeof ending.redirectPath !== "string" || !isSafeRedirect(ending.redirectPath)) {
        errors.push(
          logicError(
            ending.key,
            "invalid_redirect",
            "redirectPath must be a same-origin path (/tuition), not an absolute or protocol-relative URL",
          ),
        );
      }
    }
    if (ending.visibleIf !== undefined) {
      // Endings are evaluated after the whole field pass *and* after every computed value, so any field and any
      // computed value is referenceable — that is what "score → outcome bands" needs (`score at least 80`).
      const readable = new Set<string>([...fieldKeys, ...computedKeys]);
      errors.push(
        ...validateConditionNode(ending.visibleIf, {
          allowed: readable,
          known: readable,
          owner: ending.key,
        }),
      );
    }
  });
  if (defaults !== 1) {
    errors.push(
      logicError("endings", "default_ending_required", "exactly one ending must be the default"),
    );
  }
  return errors;
}

function validateLogicTests(definition: FormLogicDefinition): LogicError[] {
  const errors: LogicError[] = [];
  const tests = definition.logicTests;
  if (tests === undefined) return errors;
  if (!Array.isArray(tests)) {
    return [logicError("logicTests", "invalid_logic_test", "logicTests must be a list")];
  }
  if (tests.length > MAX_LOGIC_TESTS) {
    errors.push(
      logicError("logicTests", "invalid_logic_test", `at most ${MAX_LOGIC_TESTS} test cases`),
    );
  }
  tests.forEach((test, index) => {
    const owner = `logicTests[${index}]`;
    if (
      !isRecord(test) ||
      typeof test.name !== "string" ||
      test.name.trim().length === 0 ||
      !isRecord(test.data) ||
      !isRecord(test.expect)
    ) {
      errors.push(
        logicError(owner, "invalid_logic_test", "a test case needs a name, data and expectations"),
      );
    }
  });
  if (errors.length > 0) return errors;
  for (const result of runFormLogicTests(definition)) {
    if (result.passed) continue;
    errors.push(
      logicError(
        `logicTests:${result.name}`,
        "logic_test_failed",
        `test '${result.name}' did not match: expected ${describeExpectation(result.expected)}, got ${describeExpectation(result.actual)}`,
      ),
    );
  }
  return errors;
}

function describeExpectation(value: {
  visible: string[];
  ending: string | null;
  computed: Record<string, number>;
}): string {
  return `visible=[${value.visible.join(", ")}] ending=${value.ending ?? "none"} computed=${JSON.stringify(value.computed)}`;
}

function isValidLocalizedText(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (!isRecord(value)) return false;
  const entries = Object.values(value);
  return (
    entries.length > 0 &&
    entries.every((entry) => typeof entry === "string") &&
    entries.some((entry) => (entry as string).trim().length > 0)
  );
}

// ---------------------------------------------------------------------------
// EVALUATION
// ---------------------------------------------------------------------------

export interface EvaluateFormInput {
  definition: FormLogicDefinition;
  data: Record<string, unknown>;
  /**
   * `validate` is the submit handler's mode: completeness and hidden-answer rules are enforced.
   * `preview` answers "what would this visitor see" for partial data, and reports no errors — the renderer and the
   * admin fixture runner use it.
   */
  mode?: "validate" | "preview";
}

export interface EvaluateFormResult {
  /** Field keys the respondent saw, in declaration order. Derived, never trusted from the client. */
  visible: string[];
  /**
   * The fields that are required *under these answers* — `required`, a consent block on screen, or a `requiredIf`
   * whose condition holds. The renderer marks these; the submit path is the authority for the same predicate.
   */
  required: string[];
  errors: LogicError[];
  /** Server-evaluated numbers. A value that cannot be computed is absent, never zero. */
  computed: Record<string, number>;
  /** First matching ending, else the default. `null` when the form declares no endings. */
  ending: string | null;
  /** Index into `steps` of the first visible step that is still missing a required answer; null when complete. */
  nextStep: number | null;
  /** Indices of the steps in the visit, in order. A step with no visible field is skipped. */
  visibleSteps: number[];
}

/** A blank string, `null` or `undefined` is "not answered" — the same rule the field validator uses. */
export function isAnswered(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * The one evaluation: visibility, required-when-visible, computed values, step progress and the ending.
 *
 * **The pass is closed over what the visitor could see**, not over the raw payload. A condition may only reference
 * earlier fields (enforced at publish), so by the time a field is reached every answer it can read has already
 * been classified: the pass keeps a `seen` map of the answers on *visible* fields and evaluates each condition
 * against that map. This is what makes the derivation reproducible from the stored row — a hidden answer cannot
 * reveal another field (`drop` policy, RFC-FORM-002 §10.1) and cannot enter a total, so re-running the evaluator
 * over `(definition, stored data)` returns the same numbers the response returned.
 *
 * A step's condition is evaluated when the pass reaches the step's first field, which is the first moment all the
 * fields it may read have been classified.
 */
export function evaluateForm(input: EvaluateFormInput): EvaluateFormResult {
  const definition = input.definition;
  const data = isRecord(input.data) ? input.data : {};
  const mode = input.mode ?? "validate";
  const fields = Array.isArray(definition.fields) ? definition.fields : [];
  const fieldTypes = new Map<string, string>();
  const byKey = new Map<string, LogicField>();
  const fieldIndex = new Map<string, number>();
  for (const [index, field] of fields.entries()) {
    if (!field?.key) continue;
    fieldTypes.set(field.key, field.type);
    byKey.set(field.key, field);
    fieldIndex.set(field.key, index);
  }

  const steps = definition.steps ?? [];
  // A step's first field is where its condition becomes decidable.
  const stepAtField = new Map<number, number>();
  steps.forEach((step, stepIndex) => {
    let first = Number.POSITIVE_INFINITY;
    for (const key of step.fields)
      first = Math.min(first, fieldIndex.get(key) ?? Number.POSITIVE_INFINITY);
    if (Number.isFinite(first) && !stepAtField.has(first)) stepAtField.set(first, stepIndex);
  });
  const skippedFields = new Set<string>();

  /** Answers on fields the visitor has been shown, in declaration order — the evaluator's whole input. */
  const seen: Record<string, unknown> = {};

  // One definition of "required under these answers", used by the field pass, by step progress and by the renderer's
  // markers. Two predicates that disagree is exactly how a step says "not complete" while validation says "fine".
  const requiredWhenVisible = (field: LogicField): boolean =>
    field.required === true ||
    field.type === "consent" ||
    (field.requiredIf !== undefined &&
      evaluateConditionNode(field.requiredIf, { data: seen, fieldTypes }));

  const isVisible = new Map<string, boolean>();
  const visible: string[] = [];
  const required: string[] = [];
  const errors: LogicError[] = [];

  for (const [index, field] of fields.entries()) {
    if (!field || typeof field.key !== "string") continue;

    const stepIndex = stepAtField.get(index);
    if (stepIndex !== undefined) {
      const step = steps[stepIndex];
      if (
        step?.visibleIf !== undefined &&
        !evaluateConditionNode(step.visibleIf, { data: seen, fieldTypes })
      ) {
        for (const key of step.fields) skippedFields.add(key);
      }
    }

    const condition = field.visibleIf;
    const shown =
      !skippedFields.has(field.key) &&
      (condition === undefined || evaluateConditionNode(condition, { data: seen, fieldTypes }));
    isVisible.set(field.key, shown);
    if (!shown) continue;
    visible.push(field.key);
    if (isAnswered(data[field.key])) seen[field.key] = data[field.key];

    // `required` means required *when visible*: a hidden field is never required, and a consent field keeps the
    // base rule (always decisive) only while it is on screen.
    if (!requiredWhenVisible(field)) continue;
    required.push(field.key);
    if (mode !== "validate") continue;
    if (!isAnswered(seen[field.key])) {
      errors.push({
        field: field.key,
        code: "required",
        message: `${labelOf(field)} is required`,
      });
    }
  }

  if (mode === "validate" && definition.settings?.hiddenFieldPolicy !== "drop") {
    for (const [key, value] of Object.entries(data)) {
      if (!fieldTypes.has(key)) continue;
      if (isVisible.get(key) === true) continue;
      if (!isAnswered(value)) continue;
      errors.push({
        field: key,
        code: "hidden_field_answered",
        message: `'${key}' is not shown under the submitted answers, so it cannot be answered`,
      });
    }
  }

  if (mode === "validate") {
    // An answer to a question that is not part of this version at all. Reported here because the caller only hands
    // the *visible* answers to the field validator, so an unknown key would otherwise be filtered out silently.
    for (const key of Object.keys(data)) {
      if (fieldTypes.has(key)) continue;
      errors.push({
        field: key,
        code: "unknown_field",
        message: `field '${key}' is not part of this form`,
      });
    }
  }

  const computed: Record<string, number> = {};
  const computedSoFar = new Map<string, number | null>();
  for (const entry of definition.computed ?? []) {
    const value = evaluateExpression(entry.expression, {
      data: seen,
      fieldTypes,
      visible: new Set(visible),
      computed: computedSoFar,
    });
    const key: string = entry.key;
    computedSoFar.set(key, value);
    if (typeof value === "number" && Number.isFinite(value)) computed[key] = value;
  }

  const visibleSet = new Set(visible);
  const visibleSteps: number[] = [];
  steps.forEach((step, index) => {
    if (!step.fields.some((key) => visibleSet.has(key))) return;
    visibleSteps.push(index);
  });

  let nextStep: number | null = null;
  if (mode === "validate") {
    for (const index of visibleSteps) {
      const step = steps[index];
      if (!step) continue;
      const incomplete = step.fields.some((key) => {
        const field = byKey.get(key);
        if (!field || !visibleSet.has(key)) return false;
        if (!requiredWhenVisible(field)) return false;
        return !isAnswered(data[key]);
      });
      if (incomplete) {
        nextStep = index;
        break;
      }
    }
  }

  let ending: string | null = null;
  for (const candidate of definition.endings ?? []) {
    if (candidate.visibleIf !== undefined) {
      // Endings are evaluated after every computed value, so an outcome band may read one (`score >= 80`).
      if (
        !evaluateConditionNode(candidate.visibleIf, {
          data: seen,
          fieldTypes,
          computed: computedSoFar,
        })
      ) {
        continue;
      }
      ending = candidate.key;
      break;
    }
    if (candidate.default === true) {
      ending = candidate.key;
      break;
    }
  }

  return { visible, required, errors, computed, ending, nextStep, visibleSteps };
}

export interface ConditionContext {
  data: Record<string, unknown>;
  fieldTypes?: Map<string, string>;
  /**
   * Computed values a condition may read — only endings and the `if` node of a computed value pass this, because
   * those are evaluated after the computation. A field condition never sees it: fields are evaluated first, which
   * is what keeps a score from deciding the visibility of the question that produced it.
   */
  computed?: ReadonlyMap<string, number | null>;
}

/**
 * Evaluates a condition tree against the answers.
 *
 * Semantics copied from the audience engine's `compare`, with two form-specific rules:
 * - a multiselect answer is a list, so `equals` means "contains" and `in` means "contains any of";
 * - `exists` means *answered* by the form validator's own rule (a blank string is not an answer).
 */
export function evaluateConditionNode(node: FormConditionNode, context: ConditionContext): boolean {
  if (isGroup(node)) {
    const group = node as FormConditionGroup;
    if (group.all) return group.all.every((child) => evaluateConditionNode(child, context));
    if (group.any) return group.any.some((child) => evaluateConditionNode(child, context));
    return false;
  }
  const clause = node as FormConditionClause;
  // A computed value is readable where the context offers it (endings, `if` branches): outcome bands are just
  // conditions over a score — "score at least 80" — rather than a new operator.
  const fromComputed = context.computed?.has(clause.field) === true;
  const actual = fromComputed
    ? (context.computed?.get(clause.field) ?? null)
    : context.data[clause.field];
  const fieldType = fromComputed ? "number" : context.fieldTypes?.get(clause.field);
  if (clause.operator === "exists") return isAnswered(actual);
  if (Array.isArray(actual)) {
    const expected = Array.isArray(clause.value) ? clause.value : [clause.value];
    const contains = expected.some((value) =>
      actual.some((item) => compareValues(item, value, fieldType) === 0),
    );
    return clause.operator === "notEquals" ? !contains : contains;
  }
  if (clause.operator === "in") {
    const expected = Array.isArray(clause.value) ? clause.value : [clause.value];
    return expected.some((value) => compareValues(actual, value, fieldType) === 0);
  }
  const expected = Array.isArray(clause.value) ? clause.value[0] : clause.value;
  const comparison = compareValues(actual, expected, fieldType);
  switch (clause.operator) {
    case "equals":
      return comparison === 0;
    case "notEquals":
      return comparison !== 0;
    case "gt":
      return comparison > 0;
    case "gte":
      return comparison >= 0;
    case "lt":
      return comparison < 0;
    case "lte":
      return comparison <= 0;
    default:
      return false;
  }
}

function compareValues(actual: unknown, expected: unknown, fieldType?: string): number {
  if (actual === undefined || actual === null) {
    // "not answered" equals nothing, including another unanswered field.
    return -1;
  }
  if (typeof actual === "string" && typeof expected === "string") {
    if (fieldType === "date") {
      const left = Date.parse(actual);
      const right = Date.parse(expected);
      if (!Number.isNaN(left) && !Number.isNaN(right))
        return left === right ? 0 : left < right ? -1 : 1;
    }
    return actual === expected ? 0 : actual < expected ? -1 : 1;
  }
  if (typeof actual === "number" && typeof expected === "number") {
    return actual === expected ? 0 : actual < expected ? -1 : 1;
  }
  if (typeof actual === "boolean" && typeof expected === "boolean") {
    return actual === expected ? 0 : actual ? 1 : -1;
  }
  // A number answer posted as a string ("2400" from a text input) compares numerically when both sides are numeric.
  if (
    (typeof actual === "string" || typeof actual === "number") &&
    (typeof expected === "string" || typeof expected === "number")
  ) {
    const left = typeof actual === "number" ? actual : Number(actual);
    const right = typeof expected === "number" ? expected : Number(expected);
    if (Number.isFinite(left) && Number.isFinite(right) && actual !== "" && expected !== "") {
      return left === right ? 0 : left < right ? -1 : 1;
    }
  }
  return -1;
}

export interface ExpressionContext extends ConditionContext {
  /** Field keys currently visible. A hidden field is not an input (RFC-FORM-002 §4, `field` node). */
  visible: ReadonlySet<string>;
  computed: ReadonlyMap<string, number | null>;
}

/**
 * Evaluates one expression. Anything that cannot be computed — a hidden field, a non-numeric answer, a division by
 * zero at runtime, an unknown map key — yields `null`, which propagates. The caller stores only finite numbers, so
 * a total that could not be computed is absent from `computed`, never zero.
 *
 * **Aggregate policy, stated once.** An aggregate folds its non-null operands — a score of one map hit plus an
 * unanswered bonus still scores — and returns `null` when **no** operand is computable. `sum` is not special: an
 * uncomputable total is *unknown*, and a stored `0` is a figure the visitor would be quoted and the operator would
 * export as a real answer (RFC-FORM-002 §1 problem 4).
 *
 * **Any operator that reads a field the visitor was not shown returns `null`** — `field`, `length`, `count` and
 * `map` alike. `count` of a *visible* unanswered multiselect is `0` (that is the RFC's "number of visible answered
 * items"), but a hidden field contributes no input at all rather than a silent zero.
 */
export function evaluateExpression(
  expression: FormExpressionOperand,
  context: ExpressionContext,
): number | null {
  if (typeof expression === "number") return Number.isFinite(expression) ? expression : null;
  if (!isRecord(expression)) return null;
  const operator = Object.keys(expression)[0] as string | undefined;
  if (!operator) return null;
  const argument = (expression as Record<string, unknown>)[operator];

  switch (operator) {
    case "const":
      return typeof argument === "number" && Number.isFinite(argument) ? argument : null;
    case "field": {
      if (typeof argument !== "string") return null;
      if (context.computed.has(argument)) return context.computed.get(argument) ?? null;
      if (!context.visible.has(argument)) return null;
      return numericAnswer(context.data[argument]);
    }
    case "add":
    case "sub":
    case "mul":
    case "div": {
      const [leftExpression, rightExpression] =
        (argument as [FormExpression, FormExpression]) ?? [];
      const left = evaluateExpression(leftExpression, context);
      const right = evaluateExpression(rightExpression, context);
      if (left === null || right === null) return null;
      if (operator === "add") return left + right;
      if (operator === "sub") return left - right;
      if (operator === "mul") return left * right;
      if (right === 0) return null;
      return left / right;
    }
    case "sum":
    case "min":
    case "max":
    case "avg": {
      const operands = ((argument as FormExpressionOperand[]) ?? []).map((child) =>
        evaluateExpression(child, context),
      );
      const numbers = operands.filter((value): value is number => value !== null);
      if (numbers.length === 0) return null;
      if (operator === "sum") return numbers.reduce((total, value) => total + value, 0);
      if (operator === "min") return Math.min(...numbers);
      if (operator === "max") return Math.max(...numbers);
      return numbers.reduce((total, value) => total + value, 0) / numbers.length;
    }
    case "round": {
      const [valueExpression, places] = (argument as [FormExpressionOperand, number]) ?? [];
      const value = evaluateExpression(valueExpression, context);
      if (value === null || typeof places !== "number" || !Number.isInteger(places)) return null;
      const factor = 10 ** Math.min(Math.max(places, 0), MAX_ROUND_PLACES);
      return Math.round(value * factor) / factor;
    }
    case "count": {
      if (typeof argument !== "string" || !context.visible.has(argument)) return null;
      const value = context.data[argument];
      if (Array.isArray(value)) return value.filter((item) => isAnswered(item)).length;
      return isAnswered(value) ? 1 : 0;
    }
    case "length": {
      if (typeof argument !== "string" || !context.visible.has(argument)) return null;
      const value = context.data[argument];
      return typeof value === "string" ? value.trim().length : null;
    }
    case "map": {
      if (!isRecord(argument)) return null;
      const lookup = argument as unknown as FormMapLookup;
      if (typeof lookup.field !== "string" || !context.visible.has(lookup.field)) return null;
      const value = context.data[lookup.field];
      if (typeof value !== "string") return null;
      const mapped = lookup.table[value];
      return typeof mapped === "number" && Number.isFinite(mapped) ? mapped : null;
    }
    case "if": {
      const [condition, thenExpression, elseExpression] =
        (argument as [FormConditionNode, FormExpressionOperand, FormExpressionOperand]) ?? [];
      if (!condition) return null;
      const branch = evaluateConditionNode(condition, {
        data: context.data,
        computed: context.computed,
        ...(context.fieldTypes ? { fieldTypes: context.fieldTypes } : {}),
      })
        ? thenExpression
        : elseExpression;
      return evaluateExpression(branch, context);
    }
    default:
      return null;
  }
}

function numericAnswer(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** The answers a submission may store: only fields the respondent was shown. */
export function visibleAnswers(
  data: Record<string, unknown>,
  visible: readonly string[],
): Record<string, unknown> {
  const allowed = new Set(visible);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) if (allowed.has(key)) out[key] = value;
  return out;
}

// ---------------------------------------------------------------------------
// TEST CASES (RFC-FORM-002 acceptance 7)
// ---------------------------------------------------------------------------

export interface FormLogicTestResult {
  name: string;
  passed: boolean;
  expected: { visible: string[]; ending: string | null; computed: Record<string, number> };
  actual: { visible: string[]; ending: string | null; computed: Record<string, number> };
}

/**
 * Runs the definition's declared fixtures against itself, in `preview` mode (a fixture is data → what is seen, not a
 * claim that the data is complete). Runs at publish, which is what makes "the test table passes for both versions"
 * true: each version's fixtures were checked against that version when it was frozen.
 */
export function runFormLogicTests(definition: FormLogicDefinition): FormLogicTestResult[] {
  const tests = Array.isArray(definition.logicTests) ? definition.logicTests : [];
  return tests.map((test) => {
    const result = evaluateForm({ definition, data: test.data ?? {}, mode: "preview" });
    const expectedVisible = [...(test.expect?.visible ?? [])].sort();
    const actualVisible = [...result.visible].sort();
    const expectedComputed = test.expect?.computed ?? {};
    const computedMatches = Object.keys(expectedComputed).every(
      (key) =>
        typeof result.computed[key] === "number" &&
        Math.abs((result.computed[key] as number) - (expectedComputed[key] as number)) < 1e-9,
    );
    const endingMatches = test.expect?.ending === undefined || test.expect.ending === result.ending;
    const visibleMatches =
      test.expect?.visible === undefined ||
      (expectedVisible.length === actualVisible.length &&
        expectedVisible.every((key, index) => key === actualVisible[index]));
    return {
      name: test.name,
      passed: visibleMatches && endingMatches && computedMatches,
      expected: {
        visible: expectedVisible,
        ending: test.expect?.ending ?? null,
        computed: expectedComputed,
      },
      actual: {
        visible: actualVisible,
        ending: result.ending,
        computed: Object.fromEntries(
          Object.keys(expectedComputed).map((key) => [key, result.computed[key] ?? Number.NaN]),
        ),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// PRESENTATION HELPERS — shared so the admin and the renderer describe the same logic the same way
// ---------------------------------------------------------------------------

const OPERATOR_TEXT: Record<FormConditionOperator, string> = {
  equals: "is",
  notEquals: "is not",
  in: "is one of",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  exists: "is answered",
};

/** A condition as one sentence, so an operator reads logic rather than a tree (RFC-FORM-002 §9 mitigation). */
export function describeCondition(
  node: FormConditionNode,
  fieldLabels: Record<string, string>,
  depth = 0,
): string {
  const label = (key: string) => fieldLabels[key] ?? key;
  if (isGroup(node)) {
    const group = node as FormConditionGroup;
    const clauses = group.all ?? group.any ?? [];
    const joiner = group.all ? " and " : " or ";
    const text = clauses
      .map((child) => describeCondition(child, fieldLabels, depth + 1))
      .join(joiner);
    return clauses.length > 1 && depth > 0 ? `(${text})` : text;
  }
  const clause = node as FormConditionClause;
  const expected = Array.isArray(clause.value)
    ? clause.value.map((value) => String(value)).join(", ")
    : clause.value === undefined
      ? ""
      : String(clause.value);
  return `${label(clause.field)} ${OPERATOR_TEXT[clause.operator] ?? clause.operator}${expected ? ` ${expected}` : ""}`;
}

/** A computed expression as one sentence, for the builder's summary line. */
export function describeExpression(
  expression: FormExpression,
  labels: Record<string, string> = {},
  computedLabels: Record<string, string> = {},
): string {
  if (!isRecord(expression)) return "?";
  const operator = Object.keys(expression)[0] as string;
  const argument = (expression as Record<string, unknown>)[operator];
  const label = (key: string) => labels[key] ?? computedLabels[key] ?? key;
  const inner = (value: unknown) =>
    typeof value === "number"
      ? String(value)
      : describeExpression(value as FormExpression, labels, computedLabels);
  switch (operator) {
    case "const":
      return String(argument);
    case "field":
      return label(String(argument));
    case "add":
    case "sub":
    case "mul":
    case "div": {
      const [left, right] = argument as FormExpression[];
      const symbols: Record<string, string> = { add: "+", sub: "−", mul: "×", div: "÷" };
      const symbol = symbols[operator] ?? operator;
      return `(${inner(left)} ${symbol} ${inner(right)})`;
    }
    case "sum":
    case "min":
    case "max":
    case "avg":
      return `${operator}(${((argument as FormExpression[]) ?? []).map(inner).join(", ")})`;
    case "round":
      return `round(${inner((argument as [FormExpression, number])[0])}, ${
        (argument as [FormExpression, number])[1]
      })`;
    case "count":
      return `count of ${label(String(argument))}`;
    case "length":
      return `length of ${label(String(argument))}`;
    case "map": {
      const lookup = argument as FormMapLookup;
      return `map ${label(lookup.field)} (${Object.keys(lookup.table ?? {}).length} entries)`;
    }
    case "if":
      return `if (…) then ${inner((argument as [unknown, FormExpression, FormExpression])[1])} else ${inner(
        (argument as [unknown, FormExpression, FormExpression])[2],
      )}`;
    default:
      return operator;
  }
}

/**
 * Formats a computed value for display. Presentation only: the number the server stored is the number.
 */
export function formatComputedValue(
  value: number,
  format: FormComputedFormat | undefined,
  data: Record<string, unknown>,
  locale?: string,
): string {
  const places = format?.places ?? 2;
  try {
    if (format?.type === "money") {
      const currency =
        format.currencyField && typeof data[format.currencyField] === "string"
          ? (data[format.currencyField] as string).trim().toUpperCase()
          : "";
      if (/^[A-Z]{3}$/.test(currency)) {
        return new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);
      }
      return value.toFixed(places);
    }
    if (format?.type === "percent") return `${value.toFixed(places)}%`;
    return format?.places === undefined ? String(value) : value.toFixed(places);
  } catch {
    return String(value);
  }
}

/** Placeholders that may be piped into copy. Piping is presentation: it reads answered values and trusts none. */
const PIPING_PATTERN = /\$\{\/(?:form|answer)\/([a-zA-Z0-9_]+)\}/g;

/** Resolves `${/form/<key>}` in copy from the answers. An unanswered path renders empty (RFC-FORM-002 §5.3). */
export function pipeAnswers(template: string, data: Record<string, unknown>): string {
  return template.replace(PIPING_PATTERN, (_match, key: string) => {
    const value = data[key];
    if (value === undefined || value === null) return "";
    if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
    if (typeof value === "object") return "";
    return String(value);
  });
}
