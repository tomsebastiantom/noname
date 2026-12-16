import type {
  WorkflowCapabilitiesDto,
  WorkflowValidationIssueDto,
} from "@noname/contracts/workflows";
import { defaultValueFor, isJsonObject, type JsonSchema } from "./json-schema";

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
export const END_TARGET = "end";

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

/**
 * Retry bounds for the attempts field. The manifest's retry modifier schema is the primary source; the
 * manifest's `maxStepAttempts` limit is the fallback when a server omitted the bound (older manifests).
 */
export function retryBounds(capabilities: WorkflowCapabilitiesDto | null): {
  min?: number;
  max?: number;
} {
  const retry = capabilities?.modifiers.find((modifier) => modifier.name === "retry");
  const properties =
    retry && isJsonObject(retry.parameters.properties) ? retry.parameters.properties : {};
  const attempts = isJsonObject(properties.attempts) ? properties.attempts : undefined;
  const limit = capabilities?.limits.maxStepAttempts;
  const max =
    typeof attempts?.maximum === "number"
      ? attempts.maximum
      : typeof limit === "number"
        ? limit
        : undefined;
  return {
    ...(typeof attempts?.minimum === "number" ? { min: attempts.minimum } : {}),
    ...(max === undefined ? {} : { max }),
  };
}

/**
 * Whether the validator accepts an explicit `next` on this kind.
 *
 * Read from the manifest's published `allowsNext` trait, never from a client list: `switch` routes through its cases,
 * `foreach` continues to the following step and `end` terminates, so offering them a `next` control would be a click
 * that can only produce a publish error. An older manifest that does not publish the trait keeps the control (absent is
 * "not stated", not "forbidden").
 */
export function stepAllowsNext(
  capabilities: WorkflowCapabilitiesDto | null,
  kind: string,
): boolean {
  return capabilities?.steps.find((step) => step.type === kind)?.allowsNext ?? true;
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
          goto: typeof entry.goto === "string" && entry.goto ? entry.goto : END_TARGET,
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
  /** The new kind's published `allowsNext`; a kind that routes itself must not keep a stale explicit target. */
  allowsNext = true,
): DraftDocument {
  const step = draft.steps[index];
  if (!step) return draft;
  const defaults = defaultValueFor(schema) ?? {};
  const params = kind === "switch" ? withDefaultSwitchTargets(defaults) : defaults;
  const next: DraftStep = { ...step, kind, params };
  if (!allowsNext) delete next.next;
  return replaceStep(draft, index, next);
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

/**
 * Does this document need a `userId` to run?
 *
 * A `resolve from audience` reads membership for `input.userId` (or `facts.userId`); without one the step fails before
 * it can record a fact. The run form derives the requirement from the document it is about to start, rather than asking
 * for a user on every flow.
 */
export function documentNeedsUserId(document: Record<string, unknown>): boolean {
  return someStepNeedsUserId(Array.isArray(document.steps) ? document.steps : []);
}

function someStepNeedsUserId(steps: unknown[]): boolean {
  return steps.some((step) => {
    if (!isJsonObject(step)) return false;
    if (step.kind === "resolve" && isJsonObject(step.params) && step.params.from === "audience") {
      return true;
    }
    // A `resolve` nested in a foreach reads the same `input.userId` when the loop runs.
    const nested =
      isJsonObject(step.params) && Array.isArray(step.params.steps) ? step.params.steps : [];
    return someStepNeedsUserId(nested);
  });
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
 * The switch condition for "this person is in the audience": `<fact>.member === true`.
 *
 * The runner evaluates a switch against `{ ...input, ...facts }`, so the path is `<fact>.member` — the seed flow's own
 * spelling — not `facts.<fact>.member`, which parses but can never match. One builder, so the editor and the flow
 * cannot disagree.
 */
export function audienceCondition(fact: string): Record<string, unknown> {
  return { [`${fact}.member`]: true };
}

/** Every target a step may name: the reserved `end` plus the given step ids. */
export function targetOptionsFor(stepIds: readonly string[]): string[] {
  return [END_TARGET, ...stepIds];
}

/* -------------------------------------------------------------------------------------------------
 * Switch conditions
 * ---------------------------------------------------------------------------------------------- */

/**
 * How a `when` entry is represented in the editor.
 *
 * `value` is the grammar's plain equality (`"path": 3`); every other name is an operator-object key. `operators` and
 * `json` are fallbacks for shapes the row editor cannot model structurally (a multi-operator object, an unexpected
 * value): they are shown and written as JSON, exactly, rather than flattened to one operator.
 */
export interface ConditionRow {
  path: string;
  operator: string;
  text: string;
  valueType: "string" | "number" | "boolean";
  /** The exact stored value, kept so an untouched row is written back unchanged. */
  raw: unknown;
}

function valueTypeOf(value: unknown): ConditionRow["valueType"] {
  return typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string";
}

function scalarText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

/**
 * Read a stored `when` object into rows.
 *
 * Nothing is re-typed: `valueType` records the stored type, and `raw` keeps the exact value, so editing one row
 * cannot change another and a numeric-looking string stays a string (the runner compares strictly). A multi-operator
 * object is one `operators` row written as JSON, never reduced to its first key.
 */
export function conditionRows(when: unknown): ConditionRow[] {
  if (!isJsonObject(when)) return [];
  return Object.entries(when).map(([path, raw]) => {
    if (Array.isArray(raw)) {
      return { path, operator: "in", text: JSON.stringify(raw), valueType: "string", raw };
    }
    if (isJsonObject(raw)) {
      const operators = Object.keys(raw);
      if (operators.length === 1) {
        const [operator] = operators;
        const value = operator ? raw[operator] : undefined;
        if (operator === "in") {
          return {
            path,
            operator,
            text: JSON.stringify(Array.isArray(value) ? value : []),
            valueType: "string",
            raw,
          };
        }
        if (operator === "exists") {
          return {
            path,
            operator,
            text: value === false ? "false" : "true",
            valueType: "boolean",
            raw,
          };
        }
        if (operator) {
          return { path, operator, text: scalarText(value), valueType: valueTypeOf(value), raw };
        }
      }
      return { path, operator: "operators", text: JSON.stringify(raw), valueType: "string", raw };
    }
    return { path, operator: "value", text: scalarText(raw), valueType: valueTypeOf(raw), raw };
  });
}

function typedValue(row: ConditionRow): unknown {
  if (row.valueType === "number") {
    const number = Number(row.text);
    return row.text.trim() !== "" && Number.isFinite(number) ? number : row.text;
  }
  if (row.valueType === "boolean") return row.text.trim() === "true";
  return row.text;
}

/** Parse a JSON control, falling back to the stored value rather than corrupting it on invalid text. */
function jsonValue(text: string, fallback: unknown, guard: (value: unknown) => boolean): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return guard(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/** Rows back into the `when` record the runner evaluates. Only the edited text is interpreted; types are explicit. */
export function conditionFromRows(rows: ConditionRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const path = row.path.trim();
    if (!path) continue;
    if (row.operator === "value") {
      out[path] = typedValue(row);
    } else if (row.operator === "in") {
      out[path] = jsonValue(row.text, row.raw, Array.isArray);
    } else if (row.operator === "exists") {
      out[path] = { exists: row.text.trim() !== "false" };
    } else if (row.operator === "operators" || row.operator === "json") {
      out[path] = jsonValue(row.text, row.raw, isJsonObject);
    } else {
      out[path] = { [row.operator]: typedValue(row) };
    }
  }
  return out;
}

/** Change a row's operator representation, converting its text so the value survives the switch. */
export function setConditionOperator(row: ConditionRow, operator: string): ConditionRow {
  if (operator === row.operator) return row;
  if (operator === "in") {
    return { ...row, operator, text: JSON.stringify(Array.isArray(row.raw) ? row.raw : []) };
  }
  if (operator === "exists") {
    return { ...row, operator, text: "true", valueType: "boolean" };
  }
  if (operator === "operators") {
    return { ...row, operator, text: JSON.stringify(isJsonObject(row.raw) ? row.raw : {}) };
  }
  return { ...row, operator };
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
      goto: typeof entry.goto === "string" ? entry.goto : END_TARGET,
    });
  }
  return out;
}

/** The `params` array a switch step stores. One serialiser, so the editor cannot drift from the grammar. */
export function switchCasesToParams(cases: DraftSwitchCase[]): unknown[] {
  return cases.map((entry) => ({
    ...(entry.when === null ? {} : { when: entry.when }),
    goto: entry.goto,
  }));
}

/**
 * Insert a case before the trailing default, never after it.
 *
 * The validator refuses a default that is not last (`switch_default_not_last`); appending a new conditional case after
 * the default would be a click that produces a publish error. A new *default* case still goes last by definition.
 */
export function addSwitchCase(cases: DraftSwitchCase[], entry: DraftSwitchCase): DraftSwitchCase[] {
  if (entry.when === null) {
    // At most one default; a second is refused by the validator (`multiple_switch_defaults`).
    return cases.some((candidate) => candidate.when === null) ? cases : [...cases, entry];
  }
  const defaultIndex = cases.findIndex((candidate) => candidate.when === null);
  if (defaultIndex < 0) return [...cases, entry];
  return [...cases.slice(0, defaultIndex), entry, ...cases.slice(defaultIndex)];
}
