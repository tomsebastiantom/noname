import type {
  LlmAlertThresholds,
  LlmLimits,
  LlmModelRef,
  LlmScopedPolicy,
} from "@noname/contracts";
import { llmError } from "../errors";

/**
 * Fail-closed parsers for policy/credential JSONB columns (review finding P2-13).
 *
 * A malformed stored policy must never widen access or spend: an unreadable `allowed_models`,
 * `allowed_providers`, `limits`, `hard_caps` or `model_allowlist` is a typed `LLM_SCHEMA_INVALID`
 * error at the adapter edge (HTTP 500), never a silent `null` (= allow all) or `{}` (= uncapped).
 * Schema-valid values are returned normalised (`null` stays `null` for nullable policy columns;
 * empty arrays stay empty arrays).
 */

function schemaError(field: string, message: string): never {
  throw llmError("LLM_SCHEMA_INVALID", `Stored LLM field "${field}" is malformed: ${message}`, {
    field,
  });
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return schemaError(field, "expected a JSON object");
  }
  return value as Record<string, unknown>;
}

const LIMIT_KEYS = new Set(["monthlyTokens", "runTokens", "ratePerMinute", "concurrency"]);

/** A non-negative integer cap (or null for "unset at this layer"). */
export function parseLimitsJson(value: unknown, field: string): LlmLimits {
  const record = asObject(value, field);
  const result: LlmLimits = {};
  for (const [key, entry] of Object.entries(record)) {
    if (!LIMIT_KEYS.has(key)) {
      return schemaError(field, `unknown limit dimension "${key}"`);
    }
    if (entry === null || entry === undefined) continue;
    if (typeof entry !== "number" || !Number.isSafeInteger(entry) || entry < 0) {
      return schemaError(field, `limit "${key}" must be a non-negative integer`);
    }
    result[key as keyof LlmLimits] = entry;
  }
  return result;
}

export function parseLimitsMapJson(value: unknown, field: string): Record<string, LlmLimits> {
  const record = asObject(value, field);
  const result: Record<string, LlmLimits> = {};
  for (const [key, entry] of Object.entries(record)) {
    result[key] = parseLimitsJson(entry, `${field}.${key}`);
  }
  return result;
}

/** One `{ providerId, modelId }` reference; null means "unset" where the column is nullable. */
export function parseModelRefJson(value: unknown, field: string): LlmModelRef | null {
  if (value === null || value === undefined) return null;
  const record = asObject(value, field);
  const keys = Object.keys(record);
  if (
    keys.length !== 2 ||
    typeof record.providerId !== "string" ||
    record.providerId.trim() === "" ||
    typeof record.modelId !== "string" ||
    record.modelId.trim() === ""
  ) {
    return schemaError(field, "expected { providerId, modelId } with non-empty strings");
  }
  return { providerId: record.providerId, modelId: record.modelId };
}

/** Nullable list of model refs: `null` = no list (unset), array = curated list (validated per entry). */
export function parseModelRefListJson(value: unknown, field: string): LlmModelRef[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value))
    return schemaError(field, "expected an array of model references or null");
  return value.map((entry, index) => {
    const parsed = parseModelRefJson(entry, `${field}[${index}]`);
    // An array element may not be null (only the column itself can be "unset").
    if (parsed === null)
      return schemaError(`${field}[${index}]`, "expected { providerId, modelId }");
    return parsed;
  });
}

/** Nullable list of strings (provider ids / credential ids). */
export function parseStringListJson(value: unknown, field: string): string[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return schemaError(field, "expected an array of strings or null");
  return value.map((entry, index) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      return schemaError(`${field}[${index}]`, "expected a non-empty string");
    }
    return entry;
  });
}

/** Non-null string map (e.g. `default_credential_per_provider`). */
export function parseStringMapJson(value: unknown, field: string): Record<string, string> {
  const record = asObject(value, field);
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== "string" || entry.trim() === "") {
      return schemaError(`${field}.${key}`, "expected a non-empty string");
    }
    result[key] = entry;
  }
  return result;
}

const SCOPED_KEYS = new Set(["limits", "allowedModels", "defaultModel", "defaultCredentialId"]);

/** Non-null map of agent-type/channel scoped policy overrides. */
export function parseScopedPolicyMapJson(
  value: unknown,
  field: string,
): Record<string, LlmScopedPolicy> {
  const record = asObject(value, field);
  const result: Record<string, LlmScopedPolicy> = {};
  for (const [key, entry] of Object.entries(record)) {
    const entryField = `${field}.${key}`;
    const raw = asObject(entry, entryField);
    for (const rawKey of Object.keys(raw)) {
      if (!SCOPED_KEYS.has(rawKey)) {
        return schemaError(entryField, `unknown scoped-policy key "${rawKey}"`);
      }
    }
    const scope: LlmScopedPolicy = {};
    if (raw.limits !== undefined)
      scope.limits = parseLimitsJson(raw.limits, `${entryField}.limits`);
    if (raw.allowedModels !== undefined) {
      scope.allowedModels = parseModelRefListJson(raw.allowedModels, `${entryField}.allowedModels`);
    }
    if (raw.defaultModel !== undefined) {
      scope.defaultModel = parseModelRefJson(raw.defaultModel, `${entryField}.defaultModel`);
    }
    if (raw.defaultCredentialId !== undefined) {
      if (raw.defaultCredentialId !== null && typeof raw.defaultCredentialId !== "string") {
        return schemaError(`${entryField}.defaultCredentialId`, "expected a string or null");
      }
      scope.defaultCredentialId = raw.defaultCredentialId;
    }
    result[key] = scope;
  }
  return result;
}

/** Nullable notify-only alert thresholds. */
export function parseAlertThresholdsJson(value: unknown, field: string): LlmAlertThresholds | null {
  if (value === null || value === undefined) return null;
  const record = asObject(value, field);
  for (const key of Object.keys(record)) {
    if (key !== "monthlyTokensPercent") {
      return schemaError(field, `unknown alert-threshold key "${key}"`);
    }
  }
  const percent = record.monthlyTokensPercent;
  if (percent === null || percent === undefined) return {};
  if (typeof percent !== "number" || !Number.isInteger(percent) || percent < 1 || percent > 100) {
    return schemaError(`${field}.monthlyTokensPercent`, "expected an integer between 1 and 100");
  }
  return { monthlyTokensPercent: percent };
}
