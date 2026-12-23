import type {
  LlmAlertThresholds,
  LlmEffectiveAlertThresholds,
  LlmEffectiveLimits,
  LlmLimits,
} from "@noname/contracts";
import { llmError } from "./errors";

/**
 * Limit resolution (RFC §6.3): every limit is a ceiling and the effective value is the minimum of the
 * caps in the active funding path, field by field.
 *
 * Layer order is irrelevant to the result (min is commutative); it matters only to the reader. The
 * caller builds the layers for its path (see `policy.ts`): platform-funded layers include platform
 * hard caps/override/defaults, org/member/agent-type/channel policy and the credential's own caps;
 * BYOK layers include org/member/agent-type/channel policy and the credential's own caps — never a
 * platform cap.
 */

export const LIMIT_DIMENSIONS = [
  "monthlyTokens",
  "runTokens",
  "ratePerMinute",
  "concurrency",
] as const;
export type LlmLimitDimension = (typeof LIMIT_DIMENSIONS)[number];

const UNLIMITED: LlmEffectiveLimits = {
  monthlyTokens: null,
  runTokens: null,
  ratePerMinute: null,
  concurrency: null,
};

/** Field-by-field min over the defined layers; `null`/`undefined`/no layer means "no cap here". */
export function minLimits(layers: readonly (LlmLimits | null | undefined)[]): LlmEffectiveLimits {
  const result: LlmEffectiveLimits = { ...UNLIMITED };
  for (const dimension of LIMIT_DIMENSIONS) {
    let value: number | null = null;
    for (const layer of layers) {
      const candidate = layer?.[dimension];
      if (candidate === null || candidate === undefined) continue;
      value = value === null ? candidate : Math.min(value, candidate);
    }
    result[dimension] = value;
  }
  return result;
}

/** Narrow an already-computed effective set with one extra cap layer (used for a single credential). */
export function withLimits(
  base: LlmEffectiveLimits,
  extra: LlmLimits | null | undefined,
): LlmEffectiveLimits {
  return minLimits([base, extra]);
}

export const UNLIMITED_LIMITS: LlmEffectiveLimits = UNLIMITED;

export interface LlmPathLimits {
  /** Org aggregate scope: platform + org policy layers (no user/member/credential caps). */
  org: LlmEffectiveLimits;
  /** Actor scope: org layers plus user defaults and the member policy (equals `org` without a userId). */
  user: LlmEffectiveLimits;
  /** One credential: actor layers plus that credential's own caps. */
  credential: LlmEffectiveLimits;
}

/**
 * Resolve the three scopes in one call. `userLayers` are the layers that only apply when a concrete
 * user is acting (platform user defaults, per-user limits in an override, org user defaults, member
 * policy). `credentialLimits` is the selected credential's own cap; omit it to get the actor ceiling.
 */
export function resolvePathLimits(input: {
  orgLayers: readonly (LlmLimits | null | undefined)[];
  userLayers?: readonly (LlmLimits | null | undefined)[];
  credentialLimits?: LlmLimits | null;
}): LlmPathLimits {
  const org = minLimits(input.orgLayers);
  const user = minLimits([...input.orgLayers, ...(input.userLayers ?? [])]);
  const credential = minLimits([
    ...input.orgLayers,
    ...(input.userLayers ?? []),
    input.credentialLimits ?? null,
  ]);
  return { org, user, credential };
}

export function monthlyRemaining(limit: number | null, used: number): number | null {
  if (limit === null) return null;
  return Math.max(0, limit - used);
}

export interface LlmMonthlyUsage {
  /** Tokens used this period by the org in this funding path. */
  org: number;
  /** Tokens used this period by the acting user in this funding path (when a user is known). */
  user?: number | null;
  /** Tokens used this period by the selected credential. */
  credential?: number | null;
}

export type LlmLimitScope = "org" | "user" | "credential" | "run";

export interface LlmLimitViolation {
  code: "LLM_LIMIT_EXCEEDED";
  scope: LlmLimitScope;
  limit: number;
  used: number;
  requested: number;
}

export interface LlmLimitAdmission {
  ok: boolean;
  violation?: LlmLimitViolation;
  remaining: {
    orgMonthly: number | null;
    userMonthly: number | null;
    credentialMonthly: number | null;
    run: number | null;
  };
}

/**
 * Monthly + per-run admission check for one funding path.
 *
 * The org aggregate cap is checked against the org's total across ALL credentials in that path, so
 * adding a second key under the same org cannot bypass the org cap; the per-credential cap is checked
 * against that key's own usage. A user cap is checked against the user's usage. `upcomingTokens`
 * (default 0) lets a caller ask "would this next call still fit?"; the run cap compares the run's
 * tokens so far plus the upcoming estimate against the resolved `runTokens` ceiling.
 *
 * Caller contract: when `userId`/`credentialId` is named, the matching `usage.user`/`usage.credential`
 * counter MUST be supplied (a missing counter is a typed input error — never a skipped cap). The
 * per-run ceiling is the chosen credential's `runTokens` when a credential is selected (that scope
 * already includes the org/user/credential minima), else the user/org ceiling.
 */
export function evaluateLimitAdmission(input: {
  limits: LlmPathLimits;
  usage: LlmMonthlyUsage;
  userId?: string | null;
  credentialId?: string | null;
  /** Tokens already charged to this run (for the per-run ceiling). */
  runTokensUsed?: number;
  /** Tokens the next call is expected to consume (default 0). */
  upcomingTokens?: number;
}): LlmLimitAdmission {
  const upcoming = Math.max(0, Math.floor(input.upcomingTokens ?? 0));
  const { limits, usage } = input;
  if (input.userId && usage.user == null) {
    throw llmError("LLM_INVALID_SELECTION", "usage.user is required when userId is provided", {
      field: "usage.user",
    });
  }
  if (input.credentialId && usage.credential == null) {
    throw llmError(
      "LLM_INVALID_SELECTION",
      "usage.credential is required when credentialId is provided",
      { field: "usage.credential" },
    );
  }
  const runLimit = input.credentialId ? limits.credential.runTokens : limits.user.runTokens;
  const remaining = {
    orgMonthly: monthlyRemaining(limits.org.monthlyTokens, usage.org),
    userMonthly:
      input.userId && usage.user != null
        ? monthlyRemaining(limits.user.monthlyTokens, usage.user)
        : null,
    credentialMonthly:
      input.credentialId && usage.credential != null
        ? monthlyRemaining(limits.credential.monthlyTokens, usage.credential)
        : null,
    run: runLimit === null ? null : Math.max(0, runLimit - Math.max(0, input.runTokensUsed ?? 0)),
  };

  const violate = (scope: LlmLimitScope, limit: number, used: number): LlmLimitAdmission => ({
    ok: false,
    violation: { code: "LLM_LIMIT_EXCEEDED", scope, limit, used, requested: upcoming },
    remaining,
  });

  const orgLimit = limits.org.monthlyTokens;
  if (orgLimit !== null && usage.org + upcoming > orgLimit) {
    return violate("org", orgLimit, usage.org);
  }
  const userLimit = limits.user.monthlyTokens;
  if (input.userId && userLimit !== null && usage.user != null) {
    if (usage.user + upcoming > userLimit) return violate("user", userLimit, usage.user);
  }
  const credentialLimit = limits.credential.monthlyTokens;
  if (input.credentialId && credentialLimit !== null && usage.credential != null) {
    if (usage.credential + upcoming > credentialLimit) {
      return violate("credential", credentialLimit, usage.credential);
    }
  }
  if (runLimit !== null && Math.max(0, input.runTokensUsed ?? 0) + upcoming > runLimit) {
    return violate("run", runLimit, Math.max(0, input.runTokensUsed ?? 0));
  }
  return { ok: true, remaining };
}

/** Throw the typed `LLM_LIMIT_EXCEEDED` for a failed admission; returns the admission otherwise. */
export function assertLimitAdmission(admission: LlmLimitAdmission): LlmLimitAdmission {
  if (admission.ok || !admission.violation) return admission;
  const { scope, limit, used, requested } = admission.violation;
  const label =
    scope === "credential"
      ? "This credential's monthly token limit"
      : scope === "user"
        ? "This user's monthly token limit"
        : scope === "run"
          ? "This run's token limit"
          : "The monthly token limit";
  throw llmError(
    "LLM_LIMIT_EXCEEDED",
    `${label} is exhausted (${used} of ${limit} tokens used; ${requested} requested)`,
    { scope, limit, used, requested },
  );
}

/**
 * Notify-only alert evaluation (RFC §8: the platform may configure alert thresholds, not
 * enforcement). Returns whether the caller should raise a notification; it never blocks a call.
 */
export function evaluateAlertThresholds(input: {
  limits: LlmEffectiveLimits;
  thresholds: LlmEffectiveAlertThresholds | null;
  monthlyTokensUsed: number;
}): { notify: boolean; percentUsed: number | null; thresholdPercent: number | null } {
  const thresholdPercent = input.thresholds?.monthlyTokensPercent ?? null;
  const limit = input.limits.monthlyTokens;
  if (thresholdPercent === null || limit === null || limit <= 0) {
    return { notify: false, percentUsed: null, thresholdPercent };
  }
  const percentUsed = (input.monthlyTokensUsed / limit) * 100;
  return { notify: percentUsed >= thresholdPercent, percentUsed, thresholdPercent };
}

/** First defined threshold in most-specific-first order (member → org → override → platform). */
export function resolveAlertThresholds(
  layers: readonly (LlmAlertThresholds | null | undefined)[],
): LlmEffectiveAlertThresholds | null {
  for (const layer of layers) {
    if (layer && layer.monthlyTokensPercent !== null && layer.monthlyTokensPercent !== undefined) {
      return { monthlyTokensPercent: layer.monthlyTokensPercent };
    }
  }
  return null;
}
