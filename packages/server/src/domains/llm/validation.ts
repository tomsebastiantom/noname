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
 * - `mergeField`/`mergeNullable`/`mergeLimits`/`mergeLimitsMap`/`mergeScopedMap`: PATCH-like merge —
 *   an omitted input field keeps the stored value; explicit `null` clears; supplied value replaces.
 */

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
  for (const [key, scope] of Object.entries(input)) {
    result[key] = {
      ...(scope.limits !== undefined ? { limits: normalizeLimitsInput(scope.limits) } : {}),
      ...(scope.allowedModels !== undefined ? { allowedModels: scope.allowedModels } : {}),
      ...(scope.defaultModel !== undefined ? { defaultModel: scope.defaultModel } : {}),
      ...(scope.defaultCredentialId !== undefined
        ? { defaultCredentialId: scope.defaultCredentialId }
        : {}),
    };
  }
  return result;
}

/** Omitted → keep the stored value; `null` → clear; supplied → replace. */
export function mergeNullable<T>(incoming: T | null | undefined, existing: T | null): T | null {
  return incoming === undefined ? existing : incoming;
}

/** Omitted → keep the stored value; supplied → replace; no stored value → fallback. */
export function mergeField<T>(incoming: T | undefined, existing: T | undefined, fallback: T): T {
  return incoming === undefined ? (existing ?? fallback) : incoming;
}

export function mergeLimits(
  incoming: LlmLimits | undefined,
  existing: LlmLimits | undefined,
): LlmLimits {
  return incoming === undefined ? (existing ?? {}) : normalizeLimitsInput(incoming);
}

export function mergeLimitsMap(
  incoming: Record<string, LlmLimits> | undefined,
  existing: Record<string, LlmLimits> | undefined,
): Record<string, LlmLimits> {
  return incoming === undefined ? (existing ?? {}) : normalizeLimitsMap(incoming);
}

export function mergeScopedMap(
  incoming: Record<string, LlmScopedPolicy> | undefined,
  existing: Record<string, LlmScopedPolicy> | undefined,
): Record<string, LlmScopedPolicy> {
  return incoming === undefined ? (existing ?? {}) : normalizeScopedMap(incoming);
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
