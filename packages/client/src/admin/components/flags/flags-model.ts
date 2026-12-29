import type { FlagRow, FlagUpdateInput } from "../../../data/flags";

export type FlagTargetingRule = FlagRow["targeting"][number];
export type FlagValueMode = "boolean" | "json";
export type PropertyOperator = "eq" | "neq" | "in" | "gt" | "lt";

export const PROPERTY_OPERATORS = ["eq", "neq", "in", "gt", "lt"] as const;

export const FLAG_CONDITION_TYPES = [
  "always",
  "audience",
  "audience_group",
  "percentage",
  "property_match",
  "expression",
] as const;

export type FlagConditionType = (typeof FLAG_CONDITION_TYPES)[number];

export type FlagConditionDraft =
  | { type: "always" }
  | { type: "audience"; key: string }
  | { type: "audience_group"; keys: string }
  | { type: "percentage"; percent: string; seed: string }
  | { type: "property_match"; property: string; operator: PropertyOperator; value: string }
  | { type: "expression"; expr: string }
  | { type: "unsupported"; raw: string };

export type FlagValueDraft = {
  mode: FlagValueMode;
  input: string;
};

export type FlagRuleDraft = {
  key: string;
  priority: string;
  condition: FlagConditionDraft;
  value: FlagValueDraft;
};

export type FlagDraft = {
  description: string;
  defaultValue: FlagValueDraft;
  variantId: string;
  schemaId: string;
  rules: FlagRuleDraft[];
};

export type FlagDraftError =
  | "invalidPriority"
  | "invalidPercentage"
  | "invalidCondition"
  | "invalidJsonValue"
  | "invalidScopeId"
  | "legacyRule";

export type FlagDraftUpdate = {
  description: string;
  defaultValue: unknown;
  targeting: FlagRow["targeting"];
  schemaId: string | null;
  variantId: string | null;
};

export type BuildFlagUpdateResult =
  { ok: true; update: FlagDraftUpdate } | { ok: false; error: FlagDraftError };

export type FlagValueSummary =
  { kind: "value"; value: unknown } | { kind: "targeted" } | { kind: "inactive" };

let draftRuleSequence = 0;

function nextRuleKey(): string {
  draftRuleSequence += 1;
  return `rule-${draftRuleSequence}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value ?? null) ?? "null";
  } catch {
    return "null";
  }
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

function isPropertyOperator(value: unknown): value is PropertyOperator {
  return typeof value === "string" && (PROPERTY_OPERATORS as readonly string[]).includes(value);
}

/** The condition discriminator of a stored targeting rule, or null when it is not a typed object. */
export function conditionTypeOf(condition: unknown): string | null {
  const record = asRecord(condition);
  return record && typeof record.type === "string" ? record.type : null;
}

export function conditionToDraft(condition: unknown): FlagConditionDraft {
  const record = asRecord(condition);
  switch (conditionTypeOf(condition)) {
    case "always":
      return { type: "always" };
    case "audience":
      return { type: "audience", key: stringValue(record?.key) };
    case "audience_group":
      return {
        type: "audience_group",
        keys: Array.isArray(record?.keys)
          ? record.keys.filter((key): key is string => typeof key === "string").join(", ")
          : "",
      };
    case "percentage":
      return {
        type: "percentage",
        percent: numberText(record?.percent),
        seed: stringValue(record?.seed),
      };
    case "property_match":
      return {
        type: "property_match",
        property: stringValue(record?.property),
        operator: isPropertyOperator(record?.operator) ? record.operator : "eq",
        value: jsonText(record?.value),
      };
    case "expression":
      return { type: "expression", expr: stringValue(record?.expr) };
    default:
      return { type: "unsupported", raw: jsonText(condition) };
  }
}

export function newConditionDraft(type: FlagConditionType): FlagConditionDraft {
  switch (type) {
    case "always":
      return { type: "always" };
    case "audience":
      return { type: "audience", key: "" };
    case "audience_group":
      return { type: "audience_group", keys: "" };
    case "percentage":
      return { type: "percentage", percent: "0", seed: "" };
    case "property_match":
      return { type: "property_match", property: "", operator: "eq", value: "" };
    case "expression":
      return { type: "expression", expr: "" };
  }
}

export function valueDraftFromValue(type: FlagRow["type"], value: unknown): FlagValueDraft {
  const booleanLike = type === "boolean" || type === "percentage";
  if (booleanLike && typeof value === "boolean") {
    return { mode: "boolean", input: value ? "true" : "false" };
  }
  return { mode: "json", input: jsonText(value) };
}

function parseValueDraft(draft: FlagValueDraft): { ok: true; value: unknown } | { ok: false } {
  if (draft.mode === "boolean") {
    if (draft.input === "true") return { ok: true, value: true };
    if (draft.input === "false") return { ok: true, value: false };
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(draft.input) as unknown };
  } catch {
    return { ok: false };
  }
}

export function draftFromFlag(flag: FlagRow): FlagDraft {
  const sorted = [...flag.targeting].sort((left, right) => left.priority - right.priority);
  return {
    description: flag.description,
    defaultValue: valueDraftFromValue(flag.type, flag.defaultValue),
    variantId: flag.variantId ?? "",
    schemaId: flag.schemaId ?? "",
    rules: sorted.map((rule) => ({
      key: nextRuleKey(),
      priority: String(rule.priority),
      condition: conditionToDraft(rule.condition),
      value: valueDraftFromValue(flag.type, rule.value),
    })),
  };
}

export function newRuleDraft(
  type: FlagRow["type"],
  value: unknown,
  priority: number,
): FlagRuleDraft {
  return {
    key: nextRuleKey(),
    priority: String(priority),
    condition: { type: "always" },
    value: valueDraftFromValue(type, value),
  };
}

/** Append after the highest currently-valid priority; no rule means priority 0. */
export function nextRulePriority(rules: readonly FlagRuleDraft[]): number {
  let highest = -1;
  for (const rule of rules) {
    const priority = Number(rule.priority);
    if (Number.isInteger(priority) && priority > highest) highest = priority;
  }
  return highest + 1;
}

function parseConditionDraft(
  draft: FlagConditionDraft,
): { ok: true; condition: unknown } | { ok: false; error: FlagDraftError } {
  switch (draft.type) {
    case "always":
      return { ok: true, condition: { type: "always" } };
    case "audience": {
      const key = draft.key.trim();
      if (!key) return { ok: false, error: "invalidCondition" };
      return { ok: true, condition: { type: "audience", key } };
    }
    case "audience_group": {
      const keys = draft.keys
        .split(",")
        .map((key) => key.trim())
        .filter((key) => key.length > 0);
      if (keys.length === 0) return { ok: false, error: "invalidCondition" };
      return { ok: true, condition: { type: "audience_group", keys } };
    }
    case "percentage": {
      const percent = Number(draft.percent);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
        return { ok: false, error: "invalidPercentage" };
      }
      const seed = draft.seed.trim();
      return {
        ok: true,
        condition: { type: "percentage", percent, ...(seed ? { seed } : {}) },
      };
    }
    case "property_match": {
      const property = draft.property.trim();
      if (!property) return { ok: false, error: "invalidCondition" };
      let value: unknown;
      try {
        value = JSON.parse(draft.value) as unknown;
      } catch {
        return { ok: false, error: "invalidCondition" };
      }
      if (draft.operator === "in" && !Array.isArray(value)) {
        return { ok: false, error: "invalidCondition" };
      }
      return {
        ok: true,
        condition: { type: "property_match", property, operator: draft.operator, value },
      };
    }
    case "expression":
      return { ok: true, condition: { type: "expression", expr: draft.expr } };
    case "unsupported": {
      // The server rejects legacy/unknown conditions before writing. Preserve the raw rule in the
      // editor so the operator can see it, but never send it back as a valid update.
      return { ok: false, error: "legacyRule" };
    }
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseScopeId(
  raw: string,
): { ok: true; value: string | null } | { ok: false; error: FlagDraftError } {
  const value = raw.trim();
  if (!value) return { ok: true, value: null };
  if (!UUID_RE.test(value)) return { ok: false, error: "invalidScopeId" };
  return { ok: true, value };
}

function parseRuleDraft(
  draft: FlagRuleDraft,
): { ok: true; rule: FlagTargetingRule } | { ok: false; error: FlagDraftError } {
  const priority = Number(draft.priority);
  if (!Number.isInteger(priority) || priority < 0) {
    return { ok: false, error: "invalidPriority" };
  }
  const condition = parseConditionDraft(draft.condition);
  if (!condition.ok) return condition;
  const value = parseValueDraft(draft.value);
  if (!value.ok) return { ok: false, error: "invalidJsonValue" };
  return {
    ok: true,
    rule: { priority, condition: condition.condition, value: value.value },
  };
}

/**
 * Build the complete update payload for a flag.
 *
 * Every rule the operator sees is sent back in priority order, together with the default value and
 * scope ids. The stored targeting is never replaced by a single synthesised `always` rule.
 */
export function buildFlagUpdate(flag: FlagRow, draft: FlagDraft): BuildFlagUpdateResult {
  const defaultValue = parseValueDraft(draft.defaultValue);
  if (!defaultValue.ok) return { ok: false, error: "invalidJsonValue" };

  const targeting: FlagTargetingRule[] = [];
  for (const ruleDraft of draft.rules) {
    const parsed = parseRuleDraft(ruleDraft);
    if (!parsed.ok) return parsed;
    targeting.push(parsed.rule);
  }
  targeting.sort((left, right) => left.priority - right.priority);

  const variantId = parseScopeId(draft.variantId);
  if (!variantId.ok) return variantId;
  const schemaId = parseScopeId(draft.schemaId);
  if (!schemaId.ok) return schemaId;

  return {
    ok: true,
    update: {
      description: draft.description,
      defaultValue: defaultValue.value,
      targeting,
      schemaId: schemaId.value,
      variantId: variantId.value,
    },
  };
}

/**
 * A quick toggle is safe only for an active boolean flag with no schema/variant scope and a
 * boolean default: targeting is empty (default only) or one `always` rule with a boolean value.
 * Anything else may only be edited explicitly.
 */
export function canQuickToggle(flag: FlagRow): boolean {
  if (flag.status !== "active" || flag.type !== "boolean") return false;
  if (flag.variantId !== null || flag.schemaId !== null) return false;
  if (typeof flag.defaultValue !== "boolean") return false;
  if (flag.targeting.length === 0) return true;
  if (flag.targeting.length !== 1) return false;
  const [rule] = flag.targeting;
  return !!rule && conditionTypeOf(rule.condition) === "always" && typeof rule.value === "boolean";
}

export function quickToggleValue(flag: FlagRow): boolean | null {
  if (!canQuickToggle(flag)) return null;
  if (flag.targeting.length === 0) return flag.defaultValue as boolean;
  return flag.targeting[0]?.value as boolean;
}

/**
 * A sentinel toggle changes the default; when a single always rule exists it is kept in step. A
 * default-only flag receives no synthesized rule.
 */
export function quickToggleUpdate(
  flag: FlagRow,
  next: boolean,
): Pick<FlagUpdateInput, "defaultValue" | "targeting"> {
  const [rule] = flag.targeting;
  if (!canQuickToggle(flag)) {
    throw new Error("quick toggle is unavailable for this flag");
  }
  if (!rule) return { defaultValue: next };
  return {
    defaultValue: next,
    targeting: [{ priority: rule.priority, condition: rule.condition, value: next }],
  };
}

/** The value the definition serves unconditionally, or `targeted` when rules can change it. */
export function flagValueSummary(flag: FlagRow): FlagValueSummary {
  // Inactive and archived flags are not evaluated: presenting their stored default as "On" would
  // claim a value they never serve. The editor still shows the stored default for editing.
  if (flag.status !== "active") return { kind: "inactive" };
  // A scoped flag can be scoped out for the current layout/variant, so it is not an unconditional
  // value even when its targeting is one always rule.
  if (flag.variantId !== null || flag.schemaId !== null) return { kind: "targeted" };
  const sorted = [...flag.targeting].sort((left, right) => left.priority - right.priority);
  if (sorted.length === 0) return { kind: "value", value: flag.defaultValue };
  if (sorted.length === 1 && sorted[0] && conditionTypeOf(sorted[0].condition) === "always") {
    return { kind: "value", value: sorted[0].value };
  }
  return { kind: "targeted" };
}
