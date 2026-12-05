import type {
  WorkflowCapabilitiesDto,
  WorkflowValidationIssueDto,
} from "@noname/contracts/workflows";
import {
  coerceScalar,
  defaultValueFor,
  isJsonObject,
  type JsonSchema,
  readSchema,
} from "./json-schema";

/**
 * The workflow builder's model: every decision an operator's click makes, as a pure function.
 *
 * The surface is a thin shell over this module so the rules are testable without a DOM. The module has **no step
 * grammar**: the kinds, their parameter schemas and their legal nesting all come from the capability manifest the
 * server derives from its own validator (`capabilities.ts` → `document.ts`), and the verdict comes from
 * `POST /api/workflows/validate`. What lives here is document *structure* — add, remove, reorder, edit, serialise —
 * and the mapping from the server's issue paths back to the control that produced them.
 *
 * **Round-trip identity** is a stated property (P4's `document → render → edit → serialise` gate): a definition's
 * document loaded into a draft and serialised with no edit is deep-equal to the original. That is why the draft copies
 * every step field it knows verbatim and omits absent optional fields, rather than normalising defaults into the
 * document.
 */

/** A step as the editor holds it. The fields are the grammar's envelope; their values are not validated here. */
export interface DraftStep {
  id: string;
  kind: string;
  /** An object for most kinds; `switch` stores an array (its params *is* the case list). */
  params: unknown;
  next?: string;
  catch?: string;
  retry?: { attempts: number };
}

export interface DraftDocument {
  name: string;
  description?: string;
  trigger: { event: string };
  steps: DraftStep[];
}

/** The smallest document the server's grammar can be asked about; the operator fills it in. */
export function emptyDocument(): DraftDocument {
  return { name: "new-flow", trigger: { event: "" }, steps: [] };
}

/**
 * Load a stored document into a draft.
 *
 * A document read from the server is already valid (publish validated it), so this copies what is there. Anything
 * malformed falls back to an empty value rather than throwing: a definition served with a shape the client does not
 * know must stay editable so the operator can fix it, not blank the panel.
 */
export function documentFromDefinition(document: Record<string, unknown>): DraftDocument {
  const name = typeof document.name === "string" ? document.name : emptyDocument().name;
  const description = typeof document.description === "string" ? document.description : undefined;
  const trigger = isJsonObject(document.trigger) ? document.trigger : {};
  const event = typeof trigger.event === "string" ? trigger.event : "";
  const rawSteps = Array.isArray(document.steps) ? document.steps : [];
  const steps: DraftStep[] = [];
  for (const raw of rawSteps) {
    if (!isJsonObject(raw)) continue;
    const id = typeof raw.id === "string" ? raw.id : "";
    const kind = typeof raw.kind === "string" ? raw.kind : "";
    const params =
      isJsonObject(raw.params) || Array.isArray(raw.params) ? structuredClone(raw.params) : {};
    const step: DraftStep = { id, kind, params };
    if (typeof raw.next === "string") step.next = raw.next;
    if (typeof raw.catch === "string") step.catch = raw.catch;
    if (isJsonObject(raw.retry) && typeof raw.retry.attempts === "number") {
      step.retry = { attempts: raw.retry.attempts };
    }
    steps.push(step);
  }
  return {
    name,
    ...(description === undefined ? {} : { description }),
    trigger: { event },
    steps,
  };
}

/**
 * The document the builder sends.
 *
 * The body is `{ document }`, exactly what `POST /api/workflows/definitions` reads. One builder, so the body cannot
 * drift from the draft it came from.
 */
export function documentBody(draft: DraftDocument): { document: Record<string, unknown> } {
  return { document: serializeDocument(draft) };
}

export function serializeDocument(draft: DraftDocument): Record<string, unknown> {
  const document: Record<string, unknown> = {
    name: draft.name,
    ...(draft.description === undefined ? {} : { description: draft.description }),
    trigger: { event: draft.trigger.event },
    steps: draft.steps.map((step) => {
      const out: Record<string, unknown> = {
        id: step.id,
        kind: step.kind,
        params: structuredClone(step.params),
      };
      if (step.next !== undefined) out.next = step.next;
      if (step.catch !== undefined) out.catch = step.catch;
      if (step.retry !== undefined) out.retry = { attempts: step.retry.attempts };
      return out;
    }),
  };
  return document;
}

/** The parameter schema for a kind, from the manifest — never a local table. */
export function stepParameters(
  capabilities: WorkflowCapabilitiesDto | null,
  kind: string,
): JsonSchema | undefined {
  return capabilities?.steps.find((step) => step.type === kind)?.parameters;
}

/** A step kind's `blocks the run` trait, used only to explain a park in the UI. */
export function stepIsBlocking(
  capabilities: WorkflowCapabilitiesDto | null,
  kind: string,
): boolean {
  return capabilities?.steps.find((step) => step.type === kind)?.blocking ?? false;
}

/** The nested kinds a `foreach` may run, read from the schema's own step union. */
export function nestedStepKinds(schema: JsonSchema | undefined): string[] {
  const shape = readSchema(schema);
  if (shape.kind === "stepUnion") return shape.branches.map((branch) => branch.kind);
  // The caller usually has the `steps` array schema; its items are the union.
  if (shape.kind === "array") {
    const item = readSchema(shape.item);
    return item.kind === "stepUnion" ? item.branches.map((branch) => branch.kind) : [];
  }
  return [];
}

/** A step's parameters as an object. `switch` stores an array, so callers that read named fields use this. */
export function stepParamsObject(step: DraftStep | undefined): Record<string, unknown> {
  return step && isJsonObject(step.params) ? step.params : {};
}

function takenIds(steps: DraftStep[]): Set<string> {
  return new Set(steps.map((step) => step.id));
}

/** A step id from the kind: `send`, `send-2`, … — the grammar's own id pattern. */
export function nextStepId(kind: string, steps: DraftStep[]): string {
  const taken = takenIds(steps);
  if (!taken.has(kind)) return kind;
  let index = 2;
  while (taken.has(`${kind}-${index}`)) index += 1;
  return `${kind}-${index}`;
}

/**
 * A switch's cases always need a target, and an empty string is never one.
 *
 * The schema can say "a string matching the step-id pattern" but not "the reserved `end` is the natural default", so a
 * freshly added switch would otherwise start with `goto: ""` — an instant, self-inflicted validation error on the
 * first click. This supplies the only sensible placeholder; it is a default, not a rule.
 */
function withDefaultSwitchTargets(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((entry) =>
    isJsonObject(entry)
      ? {
          ...entry,
          goto: typeof entry.goto === "string" && entry.goto ? entry.goto : "end",
        }
      : entry,
  );
}

/**
 * Add a step, optionally after `afterIndex`, with the schema's minimal required parameters.
 *
 * Returns the new draft and the index of the added step so the panel can select it. No legality check happens here:
 * a blank `send` (empty trigger) is a document the server will refuse, and the inline verdict is where that is said.
 */
export function addStep(
  draft: DraftDocument,
  kind: string,
  schema: JsonSchema | undefined,
  afterIndex?: number,
): { draft: DraftDocument; index: number } {
  const defaults = defaultValueFor(schema) ?? {};
  const step: DraftStep = {
    id: nextStepId(kind, draft.steps),
    kind,
    params: kind === "switch" ? withDefaultSwitchTargets(defaults) : defaults,
  };
  const index = afterIndex === undefined ? draft.steps.length : afterIndex + 1;
  const steps = [...draft.steps.slice(0, index), step, ...draft.steps.slice(index)];
  return { draft: { ...draft, steps }, index };
}

export function removeStep(draft: DraftDocument, index: number): DraftDocument {
  if (index < 0 || index >= draft.steps.length) return draft;
  return { ...draft, steps: draft.steps.filter((_, current) => current !== index) };
}

/** Move a step one place up (-1) or down (+1). Explicit `next` targets are ids, so they survive the move. */
export function moveStep(draft: DraftDocument, index: number, delta: -1 | 1): DraftDocument {
  const target = index + delta;
  if (index < 0 || index >= draft.steps.length || target < 0 || target >= draft.steps.length) {
    return draft;
  }
  const steps = [...draft.steps];
  const [moved] = steps.splice(index, 1);
  if (!moved) return draft;
  steps.splice(target, 0, moved);
  return { ...draft, steps };
}

/**
 * Change a step's kind and reset its parameters to that kind's minimum.
 *
 * Carrying the old parameters across would leave a document the server rejects with messages about fields the operator
 * can no longer see. Reset is the only honest shape: the kind changed, so the parameters belong to the old kind.
 */
export function setStepKind(
  draft: DraftDocument,
  index: number,
  kind: string,
  schema: JsonSchema | undefined,
): DraftDocument {
  const step = draft.steps[index];
  if (!step) return draft;
  const defaults = defaultValueFor(schema) ?? {};
  const params = kind === "switch" ? withDefaultSwitchTargets(defaults) : defaults;
  return replaceStep(draft, index, { ...step, kind, params });
}

function replaceStep(draft: DraftDocument, index: number, step: DraftStep): DraftDocument {
  return { ...draft, steps: draft.steps.map((current, at) => (at === index ? step : current)) };
}

export function setStepParams(draft: DraftDocument, index: number, params: unknown): DraftDocument {
  const step = draft.steps[index];
  return step ? replaceStep(draft, index, { ...step, params }) : draft;
}

/** Set (or clear) an explicit successor / catch target. */
export function setStepTarget(
  draft: DraftDocument,
  index: number,
  field: "next" | "catch",
  target: string | null,
): DraftDocument {
  const step = draft.steps[index];
  if (!step) return draft;
  const next = { ...step };
  if (target === null || target === "") delete next[field];
  else next[field] = target;
  return replaceStep(draft, index, next);
}

export function setStepRetry(
  draft: DraftDocument,
  index: number,
  attempts: number | null,
): DraftDocument {
  const step = draft.steps[index];
  if (!step) return draft;
  const next = { ...step };
  if (attempts === null) delete next.retry;
  else next.retry = { attempts };
  return replaceStep(draft, index, next);
}

export function setDraftName(draft: DraftDocument, name: string): DraftDocument {
  return { ...draft, name };
}

export function setDraftDescription(draft: DraftDocument, description: string): DraftDocument {
  return { ...draft, description };
}

export function setDraftEvent(draft: DraftDocument, event: string): DraftDocument {
  return { ...draft, trigger: { event } };
}

/** Every target a step may name: the step ids plus the reserved `end`. */
export function targetOptions(draft: DraftDocument): string[] {
  return [...draft.steps.map((step) => step.id), "end"];
}

/* -------------------------------------------------------------------------------------------------
 * Validation verdicts → the control that produced them
 * ---------------------------------------------------------------------------------------------- */

export interface IssuePoint {
  /** Index into `steps`, or null for a document-level issue (name, trigger, an unreachable step list). */
  stepIndex: number | null;
  /** The remainder of the path, for display (`params.trigger`). */
  field: string;
}

/** Map a server issue path (`steps[2].params.trigger`) onto the step it belongs to. */
export function issuePoint(path: string): IssuePoint {
  const match = /^steps\[(\d+)\](?:\.(.*))?$/.exec(path);
  if (!match) return { stepIndex: null, field: path };
  return { stepIndex: Number(match[1]), field: match[2] ?? "" };
}

/** Document-level issues: everything the document itself said, not a step. */
export function documentIssues(issues: WorkflowValidationIssueDto[]): WorkflowValidationIssueDto[] {
  return issues.filter((issue) => issuePoint(issue.path).stepIndex === null);
}

export function issuesForStep(
  issues: WorkflowValidationIssueDto[],
  index: number,
): WorkflowValidationIssueDto[] {
  return issues.filter((issue) => issuePoint(issue.path).stepIndex === index);
}

/** The issue for one parameter path inside a step (used to put a message under the field). */
export function issuesForField(
  issues: WorkflowValidationIssueDto[],
  index: number,
  field: string,
): WorkflowValidationIssueDto[] {
  return issues.filter((issue) => {
    const point = issuePoint(issue.path);
    return point.stepIndex === index && point.field.startsWith(field);
  });
}

/** The verdict, tagged with the draft revision it judged, so a stale answer can never enable Save. */
export interface DraftVerdict {
  revision: number;
  valid: boolean;
  issues: WorkflowValidationIssueDto[];
}

export function verdictFor(
  revision: number,
  result: { valid: boolean; issues: WorkflowValidationIssueDto[] },
): DraftVerdict {
  return { revision, valid: result.valid, issues: result.issues };
}

export function verdictIsCurrent(verdict: DraftVerdict | null, revision: number): boolean {
  return verdict !== null && verdict.revision === revision;
}

/**
 * Save/Publish are enabled only on a verdict that judged *this* draft and said yes.
 *
 * A stale verdict (the draft changed after the answer) is not a verdict: the click would send a document the server
 * was never asked about. The issues themselves are displayed next to their control, so a disabled button is never the
 * only explanation.
 */
export function canSave(verdict: DraftVerdict | null, revision: number): boolean {
  return verdict !== null && verdict.revision === revision && verdict.valid === true;
}

/* -------------------------------------------------------------------------------------------------
 * Audiences
 * ---------------------------------------------------------------------------------------------- */

export interface AudienceOption {
  key: string;
  status: "draft" | "active" | "disabled" | "archived";
  activeVersion: number | null;
}

/** `repeat-buyers` → `repeatBuyers`, a fact name the grammar accepts. */
export function factNameFromAudienceKey(key: string): string {
  const parts = key.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (parts.length === 0) return "member";
  const [first, ...rest] = parts;
  const name = [
    (first ?? "member").toLowerCase(),
    ...rest.map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`),
  ].join("");
  return /^[a-z][a-zA-Z0-9_]{0,63}$/.test(name) ? name : `a${name}`.slice(0, 64);
}

/** The `resolve` steps that read a given audience, and the fact each records. */
export function resolveStepsForAudience(
  draft: DraftDocument,
  audienceKey: string,
): Array<{ index: number; fact: string }> {
  const out: Array<{ index: number; fact: string }> = [];
  draft.steps.forEach((step, index) => {
    if (step.kind !== "resolve") return;
    const params = stepParamsObject(step);
    const { from, key, fact } = params;
    if (from !== "audience" || key !== audienceKey || typeof fact !== "string") return;
    out.push({ index, fact });
  });
  return out;
}

/**
 * What a `switch` case's `when` can test for "this person is in the audience".
 *
 * It is a condition over the fact a `resolve` step already recorded — the runner evaluates a switch against
 * `{ ...input, ...facts }`, so the path is `<fact>.member`, not `facts.<fact>.member` (the seed flow's own spelling).
 * That is the runner's shape, not a second audience rule. Without a matching resolve step there is nothing to test, so
 * the picker refuses and says which step to add; inventing a condition would build a branch that can never match.
 */
export function audienceSwitchCondition(
  draft: DraftDocument,
  audienceKey: string,
):
  | { condition: Record<string, unknown>; fact: string; stepIndex: number }
  | {
      condition: null;
      reason: string;
    } {
  const resolves = resolveStepsForAudience(draft, audienceKey);
  const [first] = resolves;
  if (!first) {
    return {
      condition: null,
      reason: `No resolve step reads "${audienceKey}" yet. Add a resolve step for that audience first; a switch can only test a fact that exists.`,
    };
  }
  return {
    condition: { [`${first.fact}.member`]: true },
    fact: first.fact,
    stepIndex: first.index,
  };
}

/* -------------------------------------------------------------------------------------------------
 * Switch conditions
 * ---------------------------------------------------------------------------------------------- */

export type ConditionOperator =
  | "equals"
  | "notEquals"
  | "in"
  | "exists"
  | "gt"
  | "gte"
  | "lt"
  | "lte";

export interface ConditionRow {
  path: string;
  operator: ConditionOperator;
  /** The text the operator typed. `in` is a comma-separated list; `exists` is true/false. */
  value: string;
}

export const CONDITION_OPERATORS: readonly ConditionOperator[] = [
  "equals",
  "notEquals",
  "in",
  "exists",
  "gt",
  "gte",
  "lt",
  "lte",
];

/** Read a stored `when` object into rows the operator edits. Unknown shapes are shown as an `equals` of their JSON. */
export function conditionRows(when: unknown): ConditionRow[] {
  if (!isJsonObject(when)) return [];
  return Object.entries(when).map(([path, value]) => {
    if (typeof value === "boolean" && path !== "") {
      // A boolean operator object (`{exists: true}`) arrives inside the value, not here; a bare boolean is equality.
      return { path, operator: "equals", value: String(value) };
    }
    if (Array.isArray(value)) {
      return { path, operator: "in", value: value.map((entry) => String(entry)).join(", ") };
    }
    if (isJsonObject(value)) {
      const [operator] = Object.keys(value);
      if (operator && isConditionOperator(operator)) {
        const raw = value[operator];
        if (operator === "in" && Array.isArray(raw)) {
          return { path, operator, value: raw.map((entry) => String(entry)).join(", ") };
        }
        return { path, operator, value: raw === undefined ? "" : String(raw) };
      }
      return { path, operator: "equals", value: JSON.stringify(value) };
    }
    return { path, operator: "equals", value: value === undefined ? "" : String(value) };
  });
}

function isConditionOperator(value: string): value is ConditionOperator {
  return (CONDITION_OPERATORS as readonly string[]).includes(value);
}

/** Rows back into the `when` record the runner evaluates. Empty paths are dropped, not emitted as a broken rule. */
export function conditionFromRows(rows: ConditionRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const path = row.path.trim();
    if (!path) continue;
    if (row.operator === "in") {
      out[path] = row.value
        .split(",")
        .map((entry) => coerceScalar(entry.trim()))
        .filter((entry) => entry !== "");
    } else if (row.operator === "exists") {
      out[path] = { exists: row.value.trim() !== "false" };
    } else if (row.operator === "equals") {
      // A plain value is equality in the grammar; using the operator object for it would still be legal but the
      // stored document reads less like what it means.
      out[path] = coerceScalar(row.value);
    } else {
      out[path] = { [row.operator]: coerceScalar(row.value) };
    }
  }
  return out;
}

/**
 * A switch case as the editor holds it.
 *
 * `when: null` is the grammar's default case (no `when` at all); `when: {}` is a case whose condition the operator
 * has not filled in yet — it matches everything, which is why the editor warns rather than silently treating it as
 * the default. The two are not the same case and the document must not conflate them.
 */
export interface DraftSwitchCase {
  when: Record<string, unknown> | null;
  goto: string;
}

/** Read a switch step's `params` array as cases without deciding whether they are valid. */
export function switchCases(params: unknown): DraftSwitchCase[] {
  if (!Array.isArray(params)) return [];
  const out: DraftSwitchCase[] = [];
  for (const entry of params) {
    if (!isJsonObject(entry)) continue;
    out.push({
      when: isJsonObject(entry.when) ? structuredClone(entry.when) : null,
      goto: typeof entry.goto === "string" ? entry.goto : "end",
    });
  }
  return out;
}

export function setSwitchCases(
  draft: DraftDocument,
  index: number,
  cases: DraftSwitchCase[],
): DraftDocument {
  const step = draft.steps[index];
  if (!step) return draft;
  const params = cases.map((entry) => ({
    ...(entry.when === null ? {} : { when: entry.when }),
    goto: entry.goto,
  }));
  return replaceStep(draft, index, { ...step, params });
}
