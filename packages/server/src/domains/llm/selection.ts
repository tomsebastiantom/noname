import type {
  LlmComposerCredentialChoice,
  LlmComposerEligibilityDto,
  LlmComposerModel,
  LlmEffectiveLimits,
  LlmEffectivePolicyDto,
  LlmErrorCode,
  LlmFunding,
  LlmModelRef,
  LlmOverrideState,
} from "@noname/contracts";
import {
  credentialAllowlistAllows,
  credentialStateError,
  type LlmCredentialRecord,
  type LlmProviderRecord,
  type OrgMemberPolicyRecord,
  type OrgPolicyRecord,
  type PlatformOrgPolicyRecord,
  toEffectivePathDto,
} from "./entity";
import { type LlmError, llmError } from "./errors";
import {
  evaluateAlertThresholds,
  type LlmLimitAdmission,
  type LlmPathLimits,
  monthlyRemaining,
  runTokenCeilingOf,
  withLimits,
} from "./limits";
import {
  activePathLimits,
  emptyPolicyContext,
  type LlmActivePathLimits,
  type LlmCredentialCandidate,
  type LlmEffectivePolicy,
  type LlmModelFallback,
  type LlmPolicyContext,
  modelNotAllowedError,
  modelRefEquals,
  modelWouldNeedExpiredOverride,
  orgPolicyOf,
  platformFallbackModels,
  platformPolicyOf,
  resolveEffectivePolicy,
  resolveOverrideState,
} from "./policy";
import type { LlmStoragePort } from "./ports";
import { monthlyUsageByScope, usagePeriodOf } from "./usage";

/**
 * Selection: defaults, effective models, ordered credential fallback candidates and composer
 * eligibility (RFC §6.1, §6.2, §6.4). Built on the pure `policy.ts` resolution.
 *
 * Invariants:
 * - A default or explicit choice outside the effective allowlist is a typed error
 *   (`LLM_MODEL_NOT_ALLOWED` / `LLM_NO_DEFAULT_MODEL`), never a silent fallback to another model.
 * - A revoked/disabled/expired credential fails closed with its typed reason.
 * - Platform-funded runs route a model to an eligible platform credential; the tenant never chooses a
 *   platform credential id (and the composer never sees one).
 * - BYOK is chosen whenever the tenant has eligible own credentials and a valid default (or an
 *   explicit BYOK credential/model); platform caps never restrict that path.
 */

type PathKey = "platform" | "byok";

export interface LlmScopeInput {
  orgId: string;
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
}

export interface LlmRunSelectionInput extends LlmScopeInput {
  /** Requested structured model (already validated by the caller as `{providerId, modelId}`). */
  model?: LlmModelRef | null;
  /** Explicit BYOK credential choice; a platform credential id is never accepted here. */
  credentialId?: string | null;
  funding?: LlmFunding | null;
}

/**
 * Per-attempt admission input: the concrete credential/model/funding the gateway is about to call.
 * The run's first candidate was admitted by `assertRunAdmission`; a fallback key or cross-model
 * platform fallback has its own per-key cap and must be checked before its provider request.
 */
export interface LlmAttemptAdmissionInput {
  orgId: string;
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
  model: LlmModelRef;
  funding: LlmFunding;
  credentialId: string;
  /** When supplied, must match the resolved candidate's provider (fail closed on a mismatched route). */
  providerId?: string | null;
  runTokensUsed?: number;
  upcomingTokens?: number;
}

export interface LlmRunSelection {
  orgId: string;
  userId: string | null;
  agentType: string | null;
  channel: string | null;
  model: LlmModelRef;
  modelSource: string | null;
  funding: LlmFunding;
  path: PathKey;
  /** Explicit credential choice (only set when the request named a tenant credential). */
  explicitCredentialId: string | null;
  /** First ordered candidate; for platform-funded runs this is internal routing only. */
  defaultCredentialId: string;
  /** Ordered fallback candidates (credential + provider rows, money-free). */
  credentials: readonly LlmCredentialCandidate[];
  limits: LlmPathLimits;
  /** Org/platform layers only (no agent/channel/user/member narrowing): the shared org limiter tier. */
  orgLimits: LlmEffectiveLimits;
  /** Org/platform + member/userDefaults layers, no agent/channel narrowing: the shared user tier. */
  userLimits: LlmEffectiveLimits;
  /** Org/platform layers + selected key caps, no agent/channel narrowing: the shared key tier. */
  credentialLimits: LlmEffectiveLimits;
  /** Monthly spend resolved with the selection (org/user/first credential). */
  usage: { org: number; user: number | null; credential: number | null };
  policy: LlmEffectivePolicy;
  override: LlmOverrideState;
  alert: { notify: boolean; percentUsed: number | null; thresholdPercent: number | null };
}

/**
 * Adapter shape consumed by the agent executor / agent-eval: the structured model reference, the
 * pinned funding path, the explicit BYOK credential (if any) and the policy context to forward to
 * the gateway's credential resolver on every call (S4: call-time re-resolution must use the same
 * path/context as the selection, while still re-checking credential state and allowlists).
 */
export interface LlmAgentRunSelectionInput {
  orgId: string;
  agentType: string | null;
  userId?: string | null;
  requestedModel?: LlmModelRef | null;
  requestedCredentialId?: string | null;
}

export type { LlmModelFallback } from "./policy";

export interface LlmAgentRunSelection {
  model: LlmModelRef;
  fallbackModels?: readonly LlmModelFallback[];
  credentialId?: string | null;
  /** Pinned funding path from selection (forwarded to the gateway's call-time re-resolution). */
  funding?: LlmFunding;
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
  /**
   * The llm per-run token ceiling this selection resolves to: `min(user.runTokens, credential.runTokens)`
   * when a credential is selected, else the user/org run cap (`null` when uncapped). The agent run
   * path feeds it into the run-tree envelope and checks tool-side tokens against it at completion.
   */
  runTokensLimit?: number | null;
}

export type LlmAgentRunSelectionResolver = (
  input: LlmAgentRunSelectionInput,
) => Promise<LlmAgentRunSelection>;

/** Build the executor-facing selection resolver with a named channel (worker / agent_eval). */
export function createAgentRunSelectionResolver(
  selection: Pick<LlmSelectionService, "resolveRunSelection">,
  options: { channel: string },
): LlmAgentRunSelectionResolver {
  return async (input) => {
    const resolved = await selection.resolveRunSelection({
      orgId: input.orgId,
      agentType: input.agentType,
      userId: input.userId ?? null,
      channel: options.channel,
      ...(input.requestedModel ? { model: input.requestedModel } : {}),
      ...(input.requestedCredentialId ? { credentialId: input.requestedCredentialId } : {}),
    });
    const runTokensLimit = runTokenCeilingOf(resolved.limits);
    const fallbackModels: LlmModelFallback[] = platformFallbackModels(resolved.policy, {
      funding: resolved.funding,
      model: resolved.model,
    });
    return {
      model: resolved.model,
      fallbackModels,
      credentialId: resolved.explicitCredentialId,
      funding: resolved.funding,
      userId: resolved.userId,
      agentType: resolved.agentType,
      channel: resolved.channel,
      runTokensLimit,
    };
  };
}

/**
 * Is the platform-funded path usable for selection/composer under the org's fallback policy?
 * - No eligible BYOK credentials → yes when platform funding is enabled (normal trial path).
 * - BYOK present → only when the org allows platform fallback or an active override forces platform.
 */
function canUsePlatformPath(policy: LlmEffectivePolicy): boolean {
  if (!policy.platform.available) return false;
  if (!policy.byok.available) return true;
  return policy.allowPlatformFallback || policy.platformForced;
}

function platformFallbackDisabledError(model: LlmModelRef | null): LlmError {
  return llmError(
    "LLM_PLATFORM_FALLBACK_DISABLED",
    model
      ? `Platform-funded fallback is disabled for this organization (allowPlatformFallback=false); model ${model.modelId} is only offered by platform funding`
      : "Platform-funded fallback is disabled for this organization (allowPlatformFallback=false)",
    { ...(model ? { model } : {}), funding: "platform" },
  );
}

function pathFunding(path: PathKey): LlmFunding {
  return path === "platform" ? "platform" : "tenant";
}

function candidateVisibleToOrg(record: LlmCredentialRecord, orgId: string): boolean {
  return record.scope === "platform" || record.orgId === orgId;
}

function pathOfFunding(funding: LlmFunding): PathKey {
  return funding === "platform" ? "platform" : "byok";
}

// ---------------------------------------------------------------------------
// Policy-context loading
// ---------------------------------------------------------------------------

export async function loadPolicyContext(
  storage: LlmStoragePort,
  input: LlmScopeInput & { now: Date },
): Promise<LlmPolicyContext> {
  const [
    platformPolicy,
    platformOrgPolicy,
    orgPolicy,
    memberPolicy,
    platformProviders,
    orgProviders,
  ] = await Promise.all([
    storage.getPlatformPolicy(),
    storage.getPlatformOrgPolicy(input.orgId),
    storage.getOrgPolicy(input.orgId),
    input.userId ? storage.getOrgMemberPolicy(input.orgId, input.userId) : Promise.resolve(null),
    storage.listProviders({ scope: "platform" }),
    storage.listProviders({ scope: "org", orgId: input.orgId }),
  ]);
  const providers: LlmProviderRecord[] = [...platformProviders, ...orgProviders];
  const providerIds = new Set(providers.map((provider) => provider.id));
  const [platformCredentials, orgCredentials, models] = await Promise.all([
    storage.listCredentials({ scope: "platform" }),
    storage.listCredentials({ scope: "org", orgId: input.orgId }),
    storage.listModels({ providerIds: [...providerIds] }),
  ]);
  return {
    orgId: input.orgId,
    userId: input.userId ?? null,
    agentType: input.agentType ?? null,
    channel: input.channel ?? null,
    now: input.now,
    platformPolicy,
    platformOrgPolicy,
    orgPolicy,
    memberPolicy,
    providers,
    credentials: [
      ...platformCredentials.filter((record) => candidateVisibleToOrg(record, input.orgId)),
      ...orgCredentials,
    ],
    models,
  };
}

// ---------------------------------------------------------------------------
// Default resolution
// ---------------------------------------------------------------------------

export interface LlmDefaultChoice {
  path: PathKey | null;
  model: LlmModelRef | null;
  modelSource: string | null;
  issue: { code: LlmErrorCode; message: string; model: LlmModelRef; source: string } | null;
  blocked: { code: LlmErrorCode; message: string } | null;
}

/**
 * Which path runs by default and which model it uses (RFC section 6.2 and section 8).
 *
 * - No eligible BYOK credentials: the platform-funded trial path is the normal path when platform
 *   funding is enabled, independent of `allowPlatformFallback` (RFC section 13.1).
 * - An active platform-org override `funding_override: "platform"` forces the platform path.
 * - Org with eligible BYOK credentials: BYOK is preferred when a valid BYOK default resolves. If the
 *   BYOK default is invalid or missing (or BYOK fails at call time):
 *   - `allowPlatformFallback === true` and platform available: fall back to the platform default chain;
 *   - otherwise a clear typed error (`LLM_PLATFORM_FALLBACK_DISABLED` when platform could serve,
 *     else the BYOK default issue / `LLM_NO_DEFAULT_MODEL`) — never silently use the platform path.
 * - With neither path available the blocked reason is the typed policy reason.
 */
export function chooseDefault(policy: LlmEffectivePolicy): LlmDefaultChoice {
  const tryPlatform = (): LlmDefaultChoice => {
    if (policy.platform.defaultIssue) {
      return {
        path: "platform",
        model: null,
        modelSource: null,
        issue: policy.platform.defaultIssue,
        blocked: {
          code: policy.platform.defaultIssue.code,
          message: policy.platform.defaultIssue.message,
        },
      };
    }
    if (policy.platform.defaultModel) {
      return {
        path: "platform",
        model: policy.platform.defaultModel,
        modelSource: policy.platform.defaultModelSource,
        issue: null,
        blocked: null,
      };
    }
    return {
      path: "platform",
      model: null,
      modelSource: null,
      issue: null,
      blocked: {
        code: "LLM_NO_DEFAULT_MODEL",
        message: "No default model is configured for platform-funded runs",
      },
    };
  };

  const byokIssueChoice = (): LlmDefaultChoice => {
    const issue = policy.byok.defaultIssue!;
    return {
      path: "byok",
      model: null,
      modelSource: null,
      issue,
      blocked: { code: issue.code, message: issue.message },
    };
  };

  const fallbackToPlatform = (): LlmDefaultChoice => {
    if (policy.platform.available) return tryPlatform();
    if (policy.byok.defaultIssue) return byokIssueChoice();
    return {
      path: null,
      model: null,
      modelSource: null,
      issue: null,
      blocked: {
        code: "LLM_NO_DEFAULT_MODEL",
        message: "No BYOK default model is configured and platform-funded fallback is unavailable",
      },
    };
  };

  // An active override that forces platform funding wins even when BYOK credentials exist.
  if (policy.platformForced) {
    if (policy.platform.available) return tryPlatform();
    return {
      path: null,
      model: null,
      modelSource: null,
      issue: null,
      blocked: {
        code: policy.platform.unavailableCode ?? "LLM_NO_ELIGIBLE_CREDENTIAL",
        message:
          policy.platform.unavailableReason ??
          "Platform funding is forced for this organization but no platform credential is available",
      },
    };
  }

  if (policy.byok.available) {
    if (policy.byok.defaultIssue) {
      return policy.allowPlatformFallback ? fallbackToPlatform() : byokIssueChoice();
    }
    if (policy.byok.defaultModel) {
      return {
        path: "byok",
        model: policy.byok.defaultModel,
        modelSource: policy.byok.defaultModelSource,
        issue: null,
        blocked: null,
      };
    }
    // BYOK credentials exist but no default is configured anywhere.
    if (policy.allowPlatformFallback) return fallbackToPlatform();
    if (policy.platform.available) {
      return {
        path: null,
        model: null,
        modelSource: null,
        issue: null,
        blocked: {
          code: "LLM_PLATFORM_FALLBACK_DISABLED",
          message:
            "No BYOK default model is configured and platform fallback is disabled (org policy allowPlatformFallback=false)",
        },
      };
    }
    return {
      path: null,
      model: null,
      modelSource: null,
      issue: null,
      blocked: {
        code: "LLM_NO_DEFAULT_MODEL",
        message: "No default model is configured for this organization's LLM credentials",
      },
    };
  }

  if (policy.platform.available) return tryPlatform();
  return {
    path: null,
    model: null,
    modelSource: null,
    issue: null,
    blocked: {
      code: policy.platform.unavailableCode ?? "LLM_NO_ELIGIBLE_CREDENTIAL",
      message:
        policy.platform.unavailableReason ?? "No LLM credential is available for this organization",
    },
  };
}

// ---------------------------------------------------------------------------
// Model + credential candidates
// ---------------------------------------------------------------------------

function pathPolicyOf(policy: LlmEffectivePolicy, path: PathKey) {
  return path === "platform" ? policy.platform : policy.byok;
}

function orderCandidatesForModel(
  ctx: LlmPolicyContext,
  path: PathKey,
  candidates: readonly LlmCredentialCandidate[],
  model: LlmModelRef,
  explicitCredentialId: string | null,
): LlmCredentialCandidate[] {
  if (candidates.length <= 1) return [...candidates];
  const org = orgPolicyOf(ctx);
  const platform = platformPolicyOf(ctx);
  const override = resolveOverrideState(ctx.platformOrgPolicy, ctx.now);
  const agent = ctx.agentType ? org.agentTypeOverrides[ctx.agentType] : undefined;
  const channel = ctx.channel ? org.channelOverrides[ctx.channel] : undefined;
  const preferredIds: string[] = [];
  if (explicitCredentialId) preferredIds.push(explicitCredentialId);
  if (path === "platform") {
    if (platform.defaultCredentialId) preferredIds.push(platform.defaultCredentialId);
    if (override.active && ctx.platformOrgPolicy?.credentialIds) {
      preferredIds.push(...ctx.platformOrgPolicy.credentialIds);
    }
  } else {
    if (agent?.defaultCredentialId) preferredIds.push(agent.defaultCredentialId);
    if (channel?.defaultCredentialId) preferredIds.push(channel.defaultCredentialId);
    if (ctx.memberPolicy?.defaultCredentialId)
      preferredIds.push(ctx.memberPolicy.defaultCredentialId);
    if (org.defaultCredentialId) preferredIds.push(org.defaultCredentialId);
    const perProvider = org.defaultCredentialPerProvider[model.providerId];
    if (perProvider) preferredIds.push(perProvider);
  }
  const byId = new Map(candidates.map((candidate) => [candidate.credential.id, candidate]));
  const ordered: LlmCredentialCandidate[] = [];
  const seen = new Set<string>();
  for (const id of preferredIds) {
    const candidate = byId.get(id);
    if (candidate && !seen.has(id)) {
      ordered.push(candidate);
      seen.add(id);
    }
  }
  const rest = candidates
    .filter((candidate) => !seen.has(candidate.credential.id))
    .sort((a, b) => {
      const created = a.credential.createdAt.getTime() - b.credential.createdAt.getTime();
      return created !== 0 ? created : a.credential.id.localeCompare(b.credential.id);
    });
  return [...ordered, ...rest];
}

function stateFailedCredentialForModel(
  ctx: LlmPolicyContext,
  path: PathKey,
  model: LlmModelRef,
): { error: ReturnType<typeof credentialStateError>; record: LlmCredentialRecord } | null {
  const funding = pathFunding(path);
  const records = ctx.credentials
    .filter((record) => {
      if (record.funding !== funding) return false;
      if (!candidateVisibleToOrg(record, ctx.orgId)) return false;
      if (path === "byok" && !(record.scope === "org" && record.orgId === ctx.orgId)) return false;
      if (record.providerId !== model.providerId) return false;
      if (!credentialAllowlistAllows(record, model)) return false;
      return credentialStateError(record, ctx.now) !== null;
    })
    .sort((a, b) => {
      const created = a.createdAt.getTime() - b.createdAt.getTime();
      return created !== 0 ? created : a.id.localeCompare(b.id);
    });
  const record = records[0];
  if (!record) return null;
  return { error: credentialStateError(record, ctx.now), record };
}

/** The typed state error for the first revoked/disabled/expired credential in a path (if any). */
function stateFailureForPath(ctx: LlmPolicyContext, path: PathKey): LlmError | null {
  const funding = pathFunding(path);
  const failed = ctx.credentials
    .filter((record) => {
      if (record.funding !== funding) return false;
      if (!candidateVisibleToOrg(record, ctx.orgId)) return false;
      if (path === "byok" && !(record.scope === "org" && record.orgId === ctx.orgId)) return false;
      return credentialStateError(record, ctx.now) !== null;
    })
    .sort((a, b) => {
      const created = a.createdAt.getTime() - b.createdAt.getTime();
      return created !== 0 ? created : a.id.localeCompare(b.id);
    });
  const record = failed[0];
  return record ? credentialStateError(record, ctx.now) : null;
}

/** The typed reason a path is unavailable, preferring a credential-state error over the generic code. */
function pathUnavailableError(
  ctx: LlmPolicyContext,
  path: PathKey,
  pathPolicy: { unavailableCode: LlmErrorCode | null; unavailableReason: string | null },
): LlmError {
  if (
    pathPolicy.unavailableCode === "LLM_NO_ELIGIBLE_CREDENTIAL" ||
    pathPolicy.unavailableCode === null
  ) {
    const failed = stateFailureForPath(ctx, path);
    if (failed) return failed;
  }
  return llmError(
    pathPolicy.unavailableCode ?? "LLM_NO_ELIGIBLE_CREDENTIAL",
    pathPolicy.unavailableReason ?? "This LLM funding path is not available",
    { funding: pathFunding(path) },
  );
}

function explicitCandidate(
  ctx: LlmPolicyContext,
  policy: LlmEffectivePolicy,
  input: {
    path: PathKey;
    model: LlmModelRef;
    credentialId: string;
  },
): LlmCredentialCandidate {
  const record = ctx.credentials.find((entry) => entry.id === input.credentialId);
  if (
    !record ||
    !candidateVisibleToOrg(record, ctx.orgId) ||
    pathOfFunding(record.funding) !== input.path ||
    // Platform credentials are routed internally, never named by a caller.
    input.path === "platform"
  ) {
    throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The selected LLM credential was not found", {
      credentialId: input.credentialId,
    });
  }
  const stateError = credentialStateError(record, ctx.now);
  if (stateError) throw stateError;
  const provider = ctx.providers.find((entry) => entry.id === record.providerId);
  if (!provider) {
    throw llmError("LLM_PROVIDER_NOT_FOUND", "The credential's provider was not found", {
      providerId: record.providerId,
    });
  }
  if (provider.status !== "active") {
    throw llmError("LLM_PROVIDER_DISABLED", "The credential's provider is disabled", {
      providerId: provider.id,
    });
  }
  const pathPolicy = pathPolicyOf(policy, input.path);
  if (!pathPolicy.allowedModels.some((entry) => modelRefEquals(entry, input.model))) {
    throw modelNotAllowedError(input.model, input.path, { credentialId: record.id });
  }
  if (!credentialAllowlistAllows(record, input.model)) {
    throw llmError(
      "LLM_MODEL_NOT_ALLOWED",
      `The selected credential does not allow model ${input.model.modelId}`,
      { model: input.model, credentialId: record.id },
    );
  }
  return { credential: record, provider };
}

/**
 * Ordered credentials for one model on one path. Explicit BYOK choice → only that credential (no
 * fallback). Otherwise: path default credential → provider default → remaining active credentials
 * (a failed/disabled key is skipped only when another configured candidate is eligible).
 */
export function resolveCredentialCandidatesForModel(
  ctx: LlmPolicyContext,
  policy: LlmEffectivePolicy,
  input: {
    path: PathKey;
    model: LlmModelRef;
    credentialId?: string | null;
  },
): { candidates: LlmCredentialCandidate[]; explicit: LlmCredentialCandidate | null } {
  const pathPolicy = pathPolicyOf(policy, input.path);
  if (input.credentialId) {
    // An explicit BYOK choice is validated directly (state → provider → allowlists) so the typed
    // reason for a revoked/disabled/expired credential or a disabled provider is not masked by the
    // path-level availability code. It is the only candidate: no fallback is used.
    const candidate = explicitCandidate(ctx, policy, {
      path: input.path,
      model: input.model,
      credentialId: input.credentialId,
    });
    return { candidates: [candidate], explicit: candidate };
  }
  if (!pathPolicy.available) {
    throw pathUnavailableError(ctx, input.path, pathPolicy);
  }
  if (!pathPolicy.allowedModels.some((entry) => modelRefEquals(entry, input.model))) {
    if (input.path === "platform") {
      const expiredCode = modelWouldNeedExpiredOverride(ctx, input.model);
      if (expiredCode) {
        throw llmError(
          expiredCode,
          expiredCode === "LLM_OVERRIDE_EXPIRED"
            ? `The platform override that allowed ${input.model.modelId} has expired`
            : `The trial that allowed ${input.model.modelId} has expired`,
          { model: input.model },
        );
      }
    }
    throw modelNotAllowedError(input.model, input.path);
  }
  const matching = pathPolicy.credentials.filter(
    (candidate) =>
      candidate.credential.providerId === input.model.providerId &&
      credentialAllowlistAllows(candidate.credential, input.model),
  );
  if (matching.length === 0) {
    const provider = ctx.providers.find((entry) => entry.id === input.model.providerId);
    if (provider && provider.status !== "active") {
      throw llmError("LLM_PROVIDER_DISABLED", "The model's provider is disabled", {
        providerId: provider.id,
      });
    }
    const failed = stateFailedCredentialForModel(ctx, input.path, input.model);
    if (failed?.error) throw failed.error;
    throw llmError(
      "LLM_NO_ELIGIBLE_CREDENTIAL",
      `No eligible credential can serve model ${input.model.modelId}`,
      { model: input.model, funding: pathFunding(input.path) },
    );
  }
  const ordered = orderCandidatesForModel(ctx, input.path, matching, input.model, null);
  // Call-time BYOK fallback (RFC section 8): when the org allows platform fallback and the platform
  // path is available, append eligible platform credentials for the SAME model after the BYOK
  // candidates. The gateway tries them in order and every attempt records its own funding. The
  // platform allowlists/override/curated credentials are resolved by the platform path policy, so a
  // platform candidate can never serve a model the platform policy does not allow.
  if (input.path === "byok" && policy.allowPlatformFallback && policy.platform.available) {
    const platformMatches = policy.platform.credentials.filter(
      (candidate) =>
        candidate.credential.providerId === input.model.providerId &&
        credentialAllowlistAllows(candidate.credential, input.model),
    );
    if (
      platformMatches.length > 0 &&
      policy.platform.allowedModels.some((entry) => modelRefEquals(entry, input.model))
    ) {
      const platformOrdered = orderCandidatesForModel(
        ctx,
        "platform",
        platformMatches,
        input.model,
        null,
      );
      const seen = new Set(ordered.map((candidate) => candidate.credential.id));
      for (const candidate of platformOrdered) {
        if (!seen.has(candidate.credential.id)) {
          ordered.push(candidate);
          seen.add(candidate.credential.id);
        }
      }
    }
  }
  return { candidates: ordered, explicit: null };
}

// ---------------------------------------------------------------------------
// Selection service
// ---------------------------------------------------------------------------

export interface LlmSelectionDeps {
  storage: LlmStoragePort;
  now?: () => Date;
}

function resolveModelForPath(
  ctx: LlmPolicyContext,
  policy: LlmEffectivePolicy,
  path: PathKey,
  requested: LlmModelRef | null | undefined,
  explicitCredential: LlmCredentialRecord | null,
): { model: LlmModelRef; source: string | null } {
  const pathPolicy = pathPolicyOf(policy, path);
  if (!pathPolicy.available && !explicitCredential) {
    throw pathUnavailableError(ctx, path, pathPolicy);
  }
  if (requested) {
    if (!pathPolicy.allowedModels.some((entry) => modelRefEquals(entry, requested))) {
      if (path === "platform") {
        const expiredCode = modelWouldNeedExpiredOverride(ctx, requested);
        if (expiredCode) {
          throw llmError(
            expiredCode,
            expiredCode === "LLM_OVERRIDE_EXPIRED"
              ? `The platform override that allowed ${requested.modelId} has expired`
              : `The trial that allowed ${requested.modelId} has expired`,
            { model: requested },
          );
        }
      }
      throw modelNotAllowedError(requested, path);
    }
    return { model: requested, source: "requested" };
  }
  if (explicitCredential?.defaultModel) {
    if (
      !pathPolicy.allowedModels.some((entry) =>
        modelRefEquals(entry, explicitCredential.defaultModel),
      )
    ) {
      throw llmError(
        "LLM_MODEL_NOT_ALLOWED",
        `The selected credential's default model ${explicitCredential.defaultModel.modelId} is not in the effective allowlist`,
        { model: explicitCredential.defaultModel, credentialId: explicitCredential.id },
      );
    }
    if (!credentialAllowlistAllows(explicitCredential, explicitCredential.defaultModel)) {
      throw llmError(
        "LLM_MODEL_NOT_ALLOWED",
        `The selected credential's default model ${explicitCredential.defaultModel.modelId} is outside its own allowlist`,
        { model: explicitCredential.defaultModel, credentialId: explicitCredential.id },
      );
    }
    return { model: explicitCredential.defaultModel, source: "credential" };
  }
  if (pathPolicy.defaultIssue) {
    throw llmError(pathPolicy.defaultIssue.code, pathPolicy.defaultIssue.message, {
      model: pathPolicy.defaultIssue.model,
      source: pathPolicy.defaultIssue.source,
    });
  }
  if (!pathPolicy.defaultModel) {
    throw llmError(
      "LLM_NO_DEFAULT_MODEL",
      `No default model is configured for ${path === "platform" ? "platform-funded" : "BYOK"} runs`,
      { funding: pathFunding(path) },
    );
  }
  return { model: pathPolicy.defaultModel, source: pathPolicy.defaultModelSource };
}

/**
 * Pick the funding path for an explicit model.
 *
 * - `platformForced`: platform only (BYOK is not selected while the override forces platform).
 * - BYOK offered: BYOK.
 * - Platform offered: allowed when the org has no eligible BYOK credentials (trial path),
 *   `allowPlatformFallback` is true, or platform is forced; otherwise the caller gets a typed
 *   `LLM_PLATFORM_FALLBACK_DISABLED` rather than a silent platform call.
 */
function pathForRequestedModel(
  policy: LlmEffectivePolicy,
  model: LlmModelRef,
): { path: PathKey | null; fallbackDisabled: boolean } {
  const inByok =
    policy.byok.available &&
    policy.byok.allowedModels.some((entry) => modelRefEquals(entry, model));
  const inPlatform =
    policy.platform.available &&
    policy.platform.allowedModels.some((entry) => modelRefEquals(entry, model));
  if (policy.platformForced) {
    return { path: inPlatform ? "platform" : null, fallbackDisabled: false };
  }
  if (inByok) return { path: "byok", fallbackDisabled: false };
  if (inPlatform) {
    if (policy.byok.available && !policy.allowPlatformFallback) {
      return { path: null, fallbackDisabled: true };
    }
    return { path: "platform", fallbackDisabled: false };
  }
  return { path: null, fallbackDisabled: false };
}

function modelNotAllowedAnywhereError(
  ctx: LlmPolicyContext,
  policy: LlmEffectivePolicy,
  model: LlmModelRef,
): ReturnType<typeof llmError> {
  const provider = ctx.providers.find((entry) => entry.id === model.providerId);
  if (provider && provider.status !== "active") {
    return llmError("LLM_PROVIDER_DISABLED", "The model's provider is disabled", {
      providerId: provider.id,
      model,
    });
  }
  const expiredCode = modelWouldNeedExpiredOverride(ctx, model);
  if (expiredCode) {
    return llmError(
      expiredCode,
      expiredCode === "LLM_OVERRIDE_EXPIRED"
        ? `The platform override that allowed ${model.modelId} has expired`
        : `The trial that allowed ${model.modelId} has expired`,
      { model },
    );
  }
  if (policy.platformForced) {
    if (!policy.platform.available) {
      return llmError(
        policy.platform.unavailableCode ?? "LLM_NO_ELIGIBLE_CREDENTIAL",
        policy.platform.unavailableReason ?? "Platform funding is forced for this organization",
        { model, funding: "platform" },
      );
    }
    return modelNotAllowedError(model, "platform");
  }
  const inPlatform =
    policy.platform.available &&
    policy.platform.allowedModels.some((entry) => modelRefEquals(entry, model));
  if (policy.byok.available && inPlatform && !policy.allowPlatformFallback) {
    return platformFallbackDisabledError(model);
  }
  if (!policy.platform.available && !policy.byok.available) {
    const failed = stateFailureForPath(ctx, "platform") ?? stateFailureForPath(ctx, "byok");
    if (failed) return failed;
  }
  if (!policy.byok.available && policy.platform.unavailableCode) {
    return llmError(
      policy.platform.unavailableCode,
      policy.platform.unavailableReason ?? "LLM is not available",
      {
        model,
        funding: "platform",
      },
    );
  }
  return modelNotAllowedError(model, policy.byok.available ? "byok" : "platform");
}

export function createLlmSelection(deps: LlmSelectionDeps) {
  const now = deps.now ?? (() => new Date());
  const { storage } = deps;

  async function resolveRunSelection(request: LlmRunSelectionInput): Promise<LlmRunSelection> {
    const current = now();
    const ctx = await loadPolicyContext(storage, {
      orgId: request.orgId,
      ...(request.userId !== undefined ? { userId: request.userId } : {}),
      ...(request.agentType !== undefined ? { agentType: request.agentType } : {}),
      ...(request.channel !== undefined ? { channel: request.channel } : {}),
      now: current,
    });
    const policy = resolveEffectivePolicy(ctx);

    let explicitCredential: LlmCredentialRecord | null = null;
    let path: PathKey;
    if (request.credentialId) {
      const record = ctx.credentials.find((entry) => entry.id === request.credentialId);
      if (
        !record ||
        !candidateVisibleToOrg(record, request.orgId) ||
        record.scope !== "org" ||
        record.orgId !== request.orgId
      ) {
        throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The selected LLM credential was not found", {
          credentialId: request.credentialId,
        });
      }
      if (record.funding === "platform") {
        throw llmError(
          "LLM_CREDENTIAL_NOT_FOUND",
          "Platform credentials are selected by routing, not named by a caller",
          { credentialId: request.credentialId },
        );
      }
      if (policy.platformForced) {
        throw llmError(
          "LLM_INVALID_SELECTION",
          "Platform funding is forced for this organization by a platform override; BYOK cannot be selected",
          { credentialId: request.credentialId, funding: "platform" },
        );
      }
      if (request.funding && request.funding !== record.funding) {
        throw llmError(
          "LLM_INVALID_SELECTION",
          "The requested funding path does not match the selected credential's funding",
          { credentialId: request.credentialId, funding: request.funding },
        );
      }
      path = pathOfFunding(record.funding);
      explicitCredential = record;
      // Fail closed on the explicit choice before any model default resolution: the tenant sees
      // the typed reason (revoked/disabled/expired/provider disabled), never a generic default error.
      const stateError = credentialStateError(record, current);
      if (stateError) throw stateError;
      const provider = ctx.providers.find((entry) => entry.id === record.providerId);
      if (!provider) {
        throw llmError("LLM_PROVIDER_NOT_FOUND", "The credential's provider was not found", {
          providerId: record.providerId,
        });
      }
      if (provider.status !== "active") {
        throw llmError("LLM_PROVIDER_DISABLED", "The credential's provider is disabled", {
          providerId: provider.id,
        });
      }
    } else if (request.funding) {
      // A pinned funding path (call-time re-resolution) must still be allowed by the current policy.
      if (request.funding === "platform") {
        if (!policy.platform.available) {
          throw pathUnavailableError(ctx, "platform", policy.platform);
        }
        if (policy.byok.available && !policy.allowPlatformFallback && !policy.platformForced) {
          const fallbackModel =
            request.model ?? policy.platform.defaultModel ?? policy.byok.defaultModel;
          throw platformFallbackDisabledError(fallbackModel);
        }
      } else if (policy.platformForced) {
        throw llmError(
          "LLM_INVALID_SELECTION",
          "Platform funding is forced for this organization by a platform override; BYOK cannot be selected",
          { funding: "tenant" },
        );
      }
      path = pathOfFunding(request.funding);
    } else if (request.model) {
      const offered = pathForRequestedModel(policy, request.model);
      if (offered.path) path = offered.path;
      else if (offered.fallbackDisabled) throw platformFallbackDisabledError(request.model);
      else throw modelNotAllowedAnywhereError(ctx, policy, request.model);
    } else {
      const choice = chooseDefault(policy);
      if (choice.blocked) {
        if (choice.blocked.code === "LLM_NO_ELIGIBLE_CREDENTIAL") {
          const failed = stateFailureForPath(ctx, "platform") ?? stateFailureForPath(ctx, "byok");
          if (failed) throw failed;
        }
        throw llmError(choice.blocked.code, choice.blocked.message, {
          ...(choice.issue ? { model: choice.issue.model, source: choice.issue.source } : {}),
        });
      }
      path = choice.path as PathKey;
    }

    const { model, source } = resolveModelForPath(
      ctx,
      policy,
      path,
      request.model ?? null,
      explicitCredential,
    );
    const { candidates } = resolveCredentialCandidatesForModel(ctx, policy, {
      path,
      model,
      credentialId: explicitCredential?.id ?? null,
    });
    const first = candidates[0];
    if (!first) {
      throw llmError("LLM_NO_ELIGIBLE_CREDENTIAL", "No eligible LLM credential is available", {
        model,
      });
    }
    const pathPolicy = pathPolicyOf(policy, path);
    const limits: LlmPathLimits = {
      org: pathPolicy.limits.org,
      user: pathPolicy.limits.user,
      // Key scope = org layers + the key's own caps (NOT user/member narrowing): `usage.credential`
      // is that key's org-wide spend, so comparing it to a user-narrowed ceiling would block every
      // user once shared-key spend crosses one user's cap (round 2 P1-B).
      credential: withLimits(pathPolicy.limits.org, first.credential.limits),
    };
    const period = usagePeriodOf(current);
    const usage = await monthlyUsageByScope(storage, {
      orgId: request.orgId,
      period,
      funding: pathFunding(path),
      userId: request.userId ?? null,
      credentialId: first.credential.id,
    });
    const alert = evaluateAlertThresholds({
      // Alert thresholds are org-level notifications: compare org spend against the org-scope cap
      // (not the user-narrowed ceiling, which would mix scopes).
      limits: limits.org,
      thresholds: pathPolicy.alertThresholds,
      monthlyTokensUsed: usage.org,
    });
    return {
      orgId: request.orgId,
      userId: ctx.userId,
      agentType: ctx.agentType,
      channel: ctx.channel,
      model,
      modelSource: source,
      funding: pathFunding(path),
      path,
      explicitCredentialId: explicitCredential?.id ?? null,
      defaultCredentialId: first.credential.id,
      credentials: candidates,
      limits,
      orgLimits: pathPolicy.orgLimits,
      userLimits: pathPolicy.userLimits,
      // Un-narrowed shared key tier for the SELECTED key (explicit or default), not just the policy's
      // default credential: org/platform layers + that key's own caps, no agent/channel narrowing.
      credentialLimits: withLimits(pathPolicy.orgLimits, first.credential.limits),
      usage: { org: usage.org, user: usage.user, credential: usage.credential },
      policy,
      override: policy.override,
      alert,
    };
  }

  /**
   * Active funding path + limiter/run-tree tiers (org tier un-narrowed by agent/channel/user layers).
   * One source for `composition/runtime-limits.ts`, `composition/run-tree.ts` and callers that need
   * org/channel limits without resolving a concrete model.
   */
  async function resolveActivePathLimits(input: LlmScopeInput): Promise<LlmActivePathLimits> {
    const ctx = await loadPolicyContext(storage, { ...input, now: now() });
    return activePathLimits(resolveEffectivePolicy(ctx));
  }

  async function getEffectivePolicy(input: LlmScopeInput): Promise<LlmEffectivePolicyDto> {
    const ctx = await loadPolicyContext(storage, {
      ...input,
      now: now(),
    });
    return toEffectivePolicyDto(resolveEffectivePolicy(ctx));
  }

  async function getComposerEligibility(input: LlmScopeInput): Promise<LlmComposerEligibilityDto> {
    const current = now();
    const ctx = await loadPolicyContext(storage, { ...input, now: current });
    const policy = resolveEffectivePolicy(ctx);
    const choice = chooseDefault(policy);
    const period = usagePeriodOf(current);
    const providerNames = new Map(ctx.providers.map((provider) => [provider.id, provider]));
    const modelMeta = new Map<
      string,
      { displayName: string | null; providerName: string; providerKind: LlmProviderRecord["kind"] }
    >();
    for (const row of ctx.models) {
      const provider = providerNames.get(row.providerId);
      modelMeta.set(`${row.providerId}\u0000${row.modelId}`, {
        displayName: row.displayName,
        providerName: provider?.name ?? row.providerId,
        providerKind: provider?.kind ?? "openai_compatible",
      });
    }

    // Remaining monthly tokens per BYOK credential (used by the labelled credential picker). Scope
    // is the credential's key budget: path policy caps that apply at org scope (hard caps/defaults/
    // org limits) plus the credential's own cap, minus this credential's spend. User/member
    // narrowing is enforced separately at run admission (it is not a per-key budget).
    const remainingByCredential = new Map<string, number | null>();
    for (const candidate of policy.byok.credentials) {
      const cap = withLimits(policy.byok.limits.org, candidate.credential.limits).monthlyTokens;
      if (cap === null) {
        remainingByCredential.set(candidate.credential.id, null);
        continue;
      }
      const used = await storage.sumUsage({
        orgId: input.orgId,
        period,
        funding: "tenant",
        credentialId: candidate.credential.id,
      });
      remainingByCredential.set(candidate.credential.id, monthlyRemaining(cap, used.tokensTotal));
    }

    const models: LlmComposerModel[] = [];
    const byKey = new Map<string, LlmComposerModel>();
    const addModel = (ref: LlmModelRef, funding: LlmFunding) => {
      const key = `${ref.providerId}\u0000${ref.modelId}`;
      const meta = modelMeta.get(key);
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          model: ref,
          displayName: meta?.displayName ?? null,
          providerName: meta?.providerName ?? ref.providerId,
          providerKind: meta?.providerKind ?? "openai_compatible",
          funding: [],
          isDefault: false,
          credentialChoices: [],
        };
        models.push(entry);
        byKey.set(key, entry);
      }
      if (!entry.funding.includes(funding)) entry.funding.push(funding);
      if (funding === "tenant") {
        const candidates = policy.byok.credentials.filter(
          (candidate) =>
            candidate.credential.providerId === ref.providerId &&
            credentialAllowlistAllows(candidate.credential, ref),
        );
        const choices: LlmComposerCredentialChoice[] = candidates.map((candidate) => ({
          credentialId: candidate.credential.id,
          providerId: candidate.credential.providerId,
          providerName: candidate.provider.name,
          label: candidate.credential.label,
          funding: candidate.credential.funding,
          last4: candidate.credential.last4,
          remainingMonthlyTokens: remainingByCredential.get(candidate.credential.id) ?? null,
        }));
        entry.credentialChoices = [...entry.credentialChoices, ...choices];
      }
    };
    // The composer shows only what selection can actually pick: platform models are hidden when the
    // org has BYOK credentials and neither allows platform fallback nor has a forcing override.
    const platformUsable = canUsePlatformPath(policy);
    const byokUsable = policy.byok.available && !policy.platformForced;
    if (platformUsable) {
      for (const ref of policy.platform.allowedModels) addModel(ref, "platform");
    }
    if (byokUsable) {
      for (const ref of policy.byok.allowedModels) addModel(ref, "tenant");
    }

    // Default preselection follows the same rule as selection: BYOK default first, then platform.
    const defaultModel = choice.issue ? null : choice.model;
    const defaultPath = choice.path;
    for (const model of models) {
      model.isDefault = Boolean(
        defaultModel &&
          defaultPath &&
          modelRefEquals(model.model, defaultModel) &&
          model.funding.includes(pathFunding(defaultPath)),
      );
    }
    let defaultCredentialId: string | null = null;
    if (defaultPath === "byok" && defaultModel) {
      const first = policy.byok.credentials.find(
        (candidate) =>
          candidate.credential.providerId === defaultModel.providerId &&
          credentialAllowlistAllows(candidate.credential, defaultModel),
      );
      defaultCredentialId = first?.credential.id ?? policy.byok.defaultCredentialId;
    }

    // A default-path problem (invalid default, or BYOK without default and fallback off) is NOT a
    // reason to block the composer when explicit BYOK models remain selectable: expose it as
    // `defaultIssue` so the UI shows an inline message while still allowing an explicit valid choice
    // (round 2 P2-D). `blocked` is reserved for "nothing is selectable at all".
    const defaultIssue = choice.issue
      ? { code: choice.issue.code, message: choice.issue.message }
      : choice.blocked
        ? { code: choice.blocked.code, message: choice.blocked.message }
        : null;
    const blocked =
      models.length === 0
        ? (defaultIssue ?? {
            code: "LLM_NO_ELIGIBLE_CREDENTIAL" as const,
            message: "No model is eligible for this organization",
          })
        : null;
    return {
      orgId: input.orgId,
      userId: input.userId ?? null,
      agentType: input.agentType ?? null,
      channel: input.channel ?? null,
      models,
      defaultModel,
      defaultCredentialId,
      fundingPreference: defaultPath ? pathFunding(defaultPath) : null,
      blocked,
      defaultIssue,
    };
  }

  return {
    resolveRunSelection,
    resolveActivePathLimits,
    getEffectivePolicy,
    getComposerEligibility,
  };
}

export type LlmSelectionService = ReturnType<typeof createLlmSelection>;

/** Map the internal resolution onto the effective-policy DTO (no secrets, no credential rows). */
export function toEffectivePolicyDto(policy: LlmEffectivePolicy): LlmEffectivePolicyDto {
  const mapPath = (path: LlmEffectivePolicy["platform"], funding: LlmFunding) => ({
    available: path.available,
    unavailableCode: path.unavailableCode,
    unavailableReason: path.unavailableReason,
    allowedModels: path.allowedModels,
    defaultModel: path.defaultModel,
    defaultModelSource: path.defaultModelSource,
    // A platform credential id is routing state of the platform-funded path and never crosses to a
    // tenant-facing DTO (RFC section 6.4); only the org's own BYOK credential id is exposed.
    defaultCredentialId: funding === "platform" ? null : path.defaultCredentialId,
    limits: path.limits.user,
    alertThresholds: path.alertThresholds,
  });
  return {
    orgId: policy.orgId,
    userId: policy.userId,
    agentType: policy.agentType,
    channel: policy.channel,
    // Round 2 P2-E: expose the org's platform-fallback policy/override forcing so tenant surfaces
    // can tell whether the platform path is actually usable (platform.available alone is policy-level
    // availability; with BYOK + fallback off the platform path is not selectable).
    allowPlatformFallback: policy.allowPlatformFallback,
    fundingOverride: policy.fundingOverride,
    platformForced: policy.platformForced,
    platform: toEffectivePathDto(mapPath(policy.platform, "platform")),
    byok: toEffectivePathDto(mapPath(policy.byok, "tenant")),
    override: policy.override,
    alertThresholds: policy.platform.alertThresholds ?? policy.byok.alertThresholds ?? null,
  };
}

export type { LlmLimitAdmission, OrgMemberPolicyRecord, OrgPolicyRecord, PlatformOrgPolicyRecord };
export { emptyPolicyContext };
