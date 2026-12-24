import type {
  LlmCredentialCreateInput,
  LlmFunding,
  LlmLimits,
  LlmModelRef,
  LlmScope,
  LlmScopedPolicy,
} from "@noname/contracts";
import { llmError } from "./errors";
import type { LlmEffectivePolicy } from "./policy";

/**
 * Shared LLM validation + policy-patch helpers (review findings S3/P1-2, P2-9, P2-10).
 *
 * Extracted from the 1,300-line service so the rules can be reused by every org/platform/member
 * setter and cannot drift back into per-setter copies:
 *
 * - `assertOrgCredentialCreateGovernance`: tenant create cannot self-declare platform funding or
 *   platform governance fields (`trial`/`expiresAt`).
 * - `validateDefaultModelForPolicy`: a saved default is validated against the path(s) that will
 *   actually evaluate it (BYOK when the org has BYOK, platform otherwise; platform is also accepted
 *   when `allowPlatformFallback` lets an invalid BYOK default fall back, or when platform is forced).
 * - `mergeField`/`mergeNullable`/`mergeLimits`/`mergeLimitsMap`/`mergeScopedMap`/`mergeStringRecord`:
 *   PATCH-like merge — an omitted input field keeps the stored value; explicit `null` clears;
 *   supplied arrays/scalars replace. Nested limits objects, per-user limit maps, scoped-policy maps
 *   (agent type / channel) and per-provider default maps merge **field/entry-wise**, so a patch
 *   never drops sibling caps/defaults that it did not mention (review round 1 finding 8).
 */

const LIMIT_DIMENSIONS = ["monthlyTokens", "runTokens", "ratePerMinute", "concurrency"] as const;

export function normalizeLimitsInput(input: LlmLimits | undefined | null): LlmLimits {
  if (!input) return {};
  const result: LlmLimits = {};
  for (const dimension of ["monthlyTokens", "runTokens", "ratePerMinute", "concurrency"] as const) {
    const value = input[dimension];
    if (value !== null && value !== undefined) result[dimension] = value;
  }
  return result;
}

export function normalizeLimitsMap(
  input: Record<string, LlmLimits> | undefined,
): Record<string, LlmLimits> {
  if (!input) return {};
  const result: Record<string, LlmLimits> = {};
  for (const [userId, limits] of Object.entries(input))
    result[userId] = normalizeLimitsInput(limits);
  return result;
}

export function normalizeScopedMap(
  input: Record<string, LlmScopedPolicy> | undefined,
): Record<string, LlmScopedPolicy> {
  if (!input) return {};
  const result: Record<string, LlmScopedPolicy> = {};
  for (const [key, scope] of Object.entries(input)) result[key] = normalizeScopedPolicy(scope);
  return result;
}

function normalizeScopedPolicy(scope: LlmScopedPolicy): LlmScopedPolicy {
  return {
    ...(scope.limits !== undefined ? { limits: normalizeLimitsInput(scope.limits) } : {}),
    ...(scope.allowedModels !== undefined ? { allowedModels: scope.allowedModels } : {}),
    ...(scope.defaultModel !== undefined ? { defaultModel: scope.defaultModel } : {}),
    ...(scope.defaultCredentialId !== undefined
      ? { defaultCredentialId: scope.defaultCredentialId }
      : {}),
  };
}

/** Omitted → keep the stored value; `null` → clear; supplied → replace. */
export function mergeNullable<T>(incoming: T | null | undefined, existing: T | null): T | null {
  return incoming === undefined ? existing : incoming;
}

/** Omitted → keep the stored value; supplied → replace; no stored value → fallback. */
export function mergeField<T>(incoming: T | undefined, existing: T | undefined, fallback: T): T {
  return incoming === undefined ? (existing ?? fallback) : incoming;
}

/**
 * Field-wise limits merge: an omitted cap dimension keeps the stored value, an explicit `null`
 * clears it, a supplied number replaces it. `{ monthlyTokens: 5 }` keeps the stored `runTokens`.
 */
export function mergeLimits(
  incoming: LlmLimits | undefined,
  existing: LlmLimits | undefined,
): LlmLimits {
  const result: LlmLimits = { ...(existing ?? {}) };
  if (incoming === undefined) return result;
  for (const dimension of LIMIT_DIMENSIONS) {
    if (!(dimension in incoming)) continue;
    const value = incoming[dimension];
    if (value === null || value === undefined) delete result[dimension];
    else result[dimension] = value;
  }
  return result;
}

/**
 * Per-key limits map merge: omitted keys keep their entry, a supplied key merges field-wise with
 * the stored entry, and `null` removes that key's entry.
 */
export function mergeLimitsMap(
  incoming: Record<string, LlmLimits | null> | undefined,
  existing: Record<string, LlmLimits> | undefined,
): Record<string, LlmLimits> {
  const result: Record<string, LlmLimits> = { ...(existing ?? {}) };
  if (incoming === undefined) return result;
  for (const [key, limits] of Object.entries(incoming)) {
    if (limits === null) {
      delete result[key];
      continue;
    }
    const merged = mergeLimits(limits, result[key]);
    if (Object.keys(merged).length === 0) delete result[key];
    else result[key] = merged;
  }
  return result;
}

/**
 * Scoped-policy map merge (agent type / channel overrides): omitted keys keep their entry; a
 * supplied key merges field-wise into the stored entry (`limits` field-wise, arrays/scalars
 * replace, `null` clears); a `null` entry removes that scope override.
 */
export function mergeScopedMap(
  incoming: Record<string, LlmScopedPolicy | null> | undefined,
  existing: Record<string, LlmScopedPolicy> | undefined,
): Record<string, LlmScopedPolicy> {
  const result: Record<string, LlmScopedPolicy> = { ...(existing ?? {}) };
  if (incoming === undefined) return result;
  for (const [key, scope] of Object.entries(incoming)) {
    if (scope === null) {
      delete result[key];
      continue;
    }
    const prior = result[key];
    if (!prior) {
      result[key] = normalizeScopedPolicy(scope);
      continue;
    }
    result[key] = normalizeScopedPolicy({
      ...(scope.limits !== undefined || prior.limits !== undefined
        ? { limits: mergeLimits(scope.limits, prior.limits) }
        : {}),
      ...(scope.allowedModels !== undefined
        ? { allowedModels: scope.allowedModels }
        : prior.allowedModels !== undefined
          ? { allowedModels: prior.allowedModels }
          : {}),
      ...(scope.defaultModel !== undefined
        ? { defaultModel: scope.defaultModel }
        : prior.defaultModel !== undefined
          ? { defaultModel: prior.defaultModel }
          : {}),
      ...(scope.defaultCredentialId !== undefined
        ? { defaultCredentialId: scope.defaultCredentialId }
        : prior.defaultCredentialId !== undefined
          ? { defaultCredentialId: prior.defaultCredentialId }
          : {}),
    });
  }
  return result;
}

/** Per-key string map merge; a `null` value removes that key, an omitted key keeps its value. */
export function mergeStringRecord(
  incoming: Record<string, string | null> | undefined,
  existing: Record<string, string> | undefined,
): Record<string, string> {
  const result: Record<string, string> = { ...(existing ?? {}) };
  if (incoming === undefined) return result;
  for (const [key, value] of Object.entries(incoming)) {
    if (value === null) delete result[key];
    else result[key] = value;
  }
  return result;
}

/** Merge an already-parsed optional date: undefined keeps, null clears, Date replaces. */
export function mergeParsedDate(
  parsed: Date | null | undefined,
  existing: Date | null,
): Date | null {
  return parsed === undefined ? existing : parsed;
}

/**
 * Tenant (org-scope) credential creation is BYOK only: `funding: "tenant"` is implied and the
 * platform governance fields (`trial`, `expiresAt`) are forbidden. Rejecting here (in addition to
 * the strict wire schema `llmOrgCredentialCreateInputSchema`) makes a direct caller unable to mint a
 * platform-funded key attributed as platform spend.
 */
export function assertOrgCredentialCreateGovernance(
  scope: LlmScope,
  body: Pick<LlmCredentialCreateInput, "funding" | "trial" | "expiresAt">,
): void {
  if (scope !== "org") return;
  if (body.funding !== undefined && body.funding !== "tenant") {
    throw llmError(
      "LLM_CREDENTIAL_INVALID",
      'An org-scoped credential must be tenant-funded (funding="tenant"); platform funding is configured by a platform admin',
      { field: "funding" },
    );
  }
  if (body.trial !== undefined) {
    throw llmError(
      "LLM_CREDENTIAL_INVALID",
      "The trial flag is platform governance and is not allowed on an org-scoped credential",
      { field: "trial" },
    );
  }
  if (body.expiresAt !== undefined) {
    throw llmError(
      "LLM_CREDENTIAL_INVALID",
      "Credential expiry is platform governance and is not allowed on an org-scoped credential",
      { field: "expiresAt" },
    );
  }
}

/**
 * Validate a default model that is about to be saved against the funding path(s) that will
 * evaluate it (review finding P2-9):
 *
 * - platform forced → the platform path must be available and allow the model;
 * - org has eligible BYOK credentials → the BYOK path is the primary evaluator, so the model must
 *   be in the BYOK effective allowlist; when `allowPlatformFallback` is on and the platform path is
 *   available, a platform-allowed model is also accepted (an invalid BYOK default falls back to the
 *   platform default chain, which evaluates the same org/member default);
 * - otherwise (no BYOK) → the platform path must be available and allow the model.
 *
 * A model valid only on the platform path is therefore rejected while BYOK is present and platform
 * fallback is disabled — it would fail the run with `LLM_MODEL_NOT_ALLOWED` instead of validating.
 */
export function validateDefaultModelForPolicy(
  policy: LlmEffectivePolicy,
  model: LlmModelRef,
  source: string,
): void {
  const platformPrimary = policy.platformForced || !policy.byok.available;
  const primary = platformPrimary ? policy.platform : policy.byok;
  const primaryPath = platformPrimary ? "platform" : "byok";
  const allowedByPrimary = primary.allowedModels.some(
    (entry) => entry.providerId === model.providerId && entry.modelId === model.modelId,
  );
  if (primary.available && allowedByPrimary) return;
  if (
    !platformPrimary &&
    policy.allowPlatformFallback &&
    policy.platform.available &&
    policy.platform.allowedModels.some(
      (entry) => entry.providerId === model.providerId && entry.modelId === model.modelId,
    )
  ) {
    return;
  }
  const message = !primary.available
    ? `The default model ${model.modelId} from ${source} cannot be evaluated: the ${primaryPath === "platform" ? "platform-funded" : "BYOK"} funding path is not available`
    : `The default model ${model.modelId} from ${source} is not in the effective allowlist for ${primaryPath === "platform" ? "platform-funded" : "BYOK"} runs`;
  throw llmError("LLM_MODEL_NOT_ALLOWED", message, { model, source, path: primaryPath });
}

export type { LlmFunding };
