import type {
  LlmComposerCredentialChoice,
  LlmComposerEligibilityDto,
  LlmComposerModel,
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
  withLimits,
} from "./limits";
import {
  emptyPolicyContext,
  type LlmCredentialCandidate,
  type LlmEffectivePolicy,
  type LlmPolicyContext,
  modelNotAllowedError,
  modelRefEquals,
  modelWouldNeedExpiredOverride,
  orgPolicyOf,
  platformPolicyOf,
  resolveEffectivePolicy,
  resolveOverrideState,
} from "./policy";
import type { LlmStoragePort } from "./ports";
import { monthlyUsageByScope, usagePeriodOf } from "./usage";

/**
 * Selection: defaults, effective models, ordered credential fallback candidates and composer
 * eligibility (RFC Â§6.1, Â§6.2, Â§6.4). Built on the pure `policy.ts` resolution.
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

export interface LlmRunSelection {
  orgId: string;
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
  policy: LlmEffectivePolicy;
  override: LlmOverrideState;
  alert: { notify: boolean; percentUsed: number | null; thresholdPercent: number | null };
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
 * Which path runs by default and which model it uses (RFC Â§6.2):
 *
 * - A tenant with eligible BYOK credentials and a valid BYOK default (`key â†’ member/org`) uses BYOK.
 * - Its default is never silently replaced: an invalid BYOK default is a typed error.
 * - Without a BYOK default, the platform-funded default chain (`key â†’ agent/member/org â†’ override â†’
 *   platform`) applies when platform funding is available.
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

  if (policy.byok.available) {
    if (policy.byok.defaultIssue) {
      return {
        path: "byok",
        model: null,
        modelSource: null,
        issue: policy.byok.defaultIssue,
        blocked: {
          code: policy.byok.defaultIssue.code,
          message: policy.byok.defaultIssue.message,
        },
      };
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
    // BYOK credentials exist but no default is configured anywhere: the platform default may run
    // instead (its default chain includes the org/member defaults) when platform funding is available.
    if (policy.platform.available) return tryPlatform();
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
  const preferredIds: string[] = [];
  if (explicitCredentialId) preferredIds.push(explicitCredentialId);
  if (path === "platform") {
    if (platform.defaultCredentialId) preferredIds.push(platform.defaultCredentialId);
    if (override.active && ctx.platformOrgPolicy?.credentialIds) {
      preferredIds.push(...ctx.platformOrgPolicy.credentialIds);
    }
  } else {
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
    allowPlatformCredentialId?: boolean;
  },
): LlmCredentialCandidate {
  const record = ctx.credentials.find((entry) => entry.id === input.credentialId);
  if (
    !record ||
    !candidateVisibleToOrg(record, ctx.orgId) ||
    pathOfFunding(record.funding) !== input.path ||
    (input.path === "platform" && !input.allowPlatformCredentialId)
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
    throw modelNotAllowedError(input.model, input.path, { credentialId: record.id });
  }
  if (!credentialAllowlistAllows(record, input.model)) {
    throw llmError(
      "LLM_MODEL_NOT_ALLOWED",
      `The selected credential does not allow model ${input.model.modelId}`,
      { model: input.model, credentialId: record.id },
    );
  }
  const override = policy.override;
  if (input.path === "platform" && override.active && ctx.platformOrgPolicy?.credentialIds) {
    if (!ctx.platformOrgPolicy.credentialIds.includes(record.id)) {
      throw llmError(
        "LLM_NO_ELIGIBLE_CREDENTIAL",
        "The selected platform credential is not assigned to this organization",
        { credentialId: record.id },
      );
    }
  }
  return { credential: record, provider };
}

/**
 * Ordered credentials for one model on one path. Explicit BYOK choice â†’ only that credential (no
 * fallback). Otherwise: path default credential â†’ provider default â†’ remaining active credentials
 * (a failed/disabled key is skipped only when another configured candidate is eligible).
 */
export function resolveCredentialCandidatesForModel(
  ctx: LlmPolicyContext,
  policy: LlmEffectivePolicy,
  input: {
    path: PathKey;
    model: LlmModelRef;
    credentialId?: string | null;
    allowPlatformCredentialId?: boolean;
  },
): { candidates: LlmCredentialCandidate[]; explicit: LlmCredentialCandidate | null } {
  const pathPolicy = pathPolicyOf(policy, input.path);
  if (input.credentialId) {
    // An explicit BYOK choice is validated directly (state â†’ provider â†’ allowlists) so the typed
    // reason for a revoked/disabled/expired credential or a disabled provider is not masked by the
    // path-level availability code. It is the only candidate: no fallback is used.
    const candidate = explicitCandidate(ctx, policy, {
      path: input.path,
      model: input.model,
      credentialId: input.credentialId,
      ...(input.allowPlatformCredentialId !== undefined
        ? { allowPlatformCredentialId: input.allowPlatformCredentialId }
        : {}),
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
  return {
    candidates: orderCandidatesForModel(ctx, input.path, matching, input.model, null),
    explicit: null,
  };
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

/** Pick the funding path for an explicit model: BYOK when offered there, otherwise platform. */
function pathForRequestedModel(policy: LlmEffectivePolicy, model: LlmModelRef): PathKey | null {
  const inByok =
    policy.byok.available &&
    policy.byok.allowedModels.some((entry) => modelRefEquals(entry, model));
  if (inByok) return "byok";
  const inPlatform =
    policy.platform.available &&
    policy.platform.allowedModels.some((entry) => modelRefEquals(entry, model));
  if (inPlatform) return "platform";
  return null;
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
      if (!record || !candidateVisibleToOrg(record, request.orgId)) {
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
      path = pathOfFunding(request.funding);
    } else if (request.model) {
      const offered = pathForRequestedModel(policy, request.model);
      if (!offered) throw modelNotAllowedAnywhereError(ctx, policy, request.model);
      path = offered;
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
      credential: withLimits(pathPolicy.limits.user, first.credential.limits),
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
      limits: limits.user,
      thresholds: pathPolicy.alertThresholds,
      monthlyTokensUsed: usage.org,
    });
    return {
      orgId: request.orgId,
      model,
      modelSource: source,
      funding: pathFunding(path),
      path,
      explicitCredentialId: explicitCredential?.id ?? null,
      defaultCredentialId: first.credential.id,
      credentials: candidates,
      limits,
      policy,
      override: policy.override,
      alert,
    };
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

    // Remaining monthly tokens per BYOK credential (used by the labelled credential picker).
    const remainingByCredential = new Map<string, number | null>();
    for (const candidate of policy.byok.credentials) {
      const cap = withLimits(policy.byok.limits.user, candidate.credential.limits).monthlyTokens;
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
    const seen = new Set<string>();
    const addModel = (ref: LlmModelRef, funding: LlmFunding) => {
      const key = `${ref.providerId}\u0000${ref.modelId}`;
      const meta = modelMeta.get(key);
      let entry = models.find(
        (candidate) => `${candidate.model.providerId}\u0000${candidate.model.modelId}` === key,
      );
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
        seen.add(key);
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
    for (const ref of policy.platform.allowedModels) addModel(ref, "platform");
    for (const ref of policy.byok.allowedModels) addModel(ref, "tenant");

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

    const blocked = choice.issue
      ? { code: choice.issue.code, message: choice.issue.message }
      : models.length === 0
        ? (choice.blocked ?? {
            code: "LLM_NO_ELIGIBLE_CREDENTIAL" as const,
            message: "No model is eligible for this organization",
          })
        : null;
    void seen;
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
    };
  }

  return { resolveRunSelection, getEffectivePolicy, getComposerEligibility };
}

export type LlmSelectionService = ReturnType<typeof createLlmSelection>;

/** Map the internal resolution onto the effective-policy DTO (no secrets, no credential rows). */
export function toEffectivePolicyDto(policy: LlmEffectivePolicy): LlmEffectivePolicyDto {
  const mapPath = (path: LlmEffectivePolicy["platform"]) => ({
    available: path.available,
    unavailableCode: path.unavailableCode,
    unavailableReason: path.unavailableReason,
    allowedModels: path.allowedModels,
    defaultModel: path.defaultModel,
    defaultModelSource: path.defaultModelSource,
    defaultCredentialId: path.defaultCredentialId,
    limits: path.limits.user,
    alertThresholds: path.alertThresholds,
  });
  return {
    orgId: policy.orgId,
    userId: policy.userId,
    agentType: policy.agentType,
    channel: policy.channel,
    platform: toEffectivePathDto(mapPath(policy.platform)),
    byok: toEffectivePathDto(mapPath(policy.byok)),
    override: policy.override,
    alertThresholds: policy.platform.alertThresholds ?? policy.byok.alertThresholds ?? null,
  };
}

export type { LlmLimitAdmission, OrgMemberPolicyRecord, OrgPolicyRecord, PlatformOrgPolicyRecord };
export { emptyPolicyContext };
