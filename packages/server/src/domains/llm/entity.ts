import type {
  LlmAlertThresholds,
  LlmComposerCredentialChoice,
  LlmComposerEligibilityDto,
  LlmComposerModel,
  LlmCredentialDto,
  LlmCredentialGovernance,
  LlmCredentialGovernanceInput,
  LlmCredentialStatus,
  LlmEffectiveAlertThresholds,
  LlmEffectiveLimits,
  LlmEffectivePath,
  LlmFunding,
  LlmLimits,
  LlmModelDto,
  LlmModelRef,
  LlmModelSource,
  LlmOrgMemberPolicyDto,
  LlmOrgPolicyDto,
  LlmOverrideState,
  LlmPlatformOrgPolicyDto,
  LlmPlatformPolicyDto,
  LlmProviderDto,
  LlmProviderKind,
  LlmProviderStatus,
  LlmScopedPolicy,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import { llmError } from "./errors";

/**
 * LLM entities and their pure rules.
 *
 * A record is the persisted shape; a DTO is the wire shape. The two never collapse: a credential
 * record holds `vaultPath`/`vaultKey`, and the DTO holds only `last4`, label, provider, status and
 * governance (RFC §9: "Secrets are never returned by any API").
 */

export interface LlmProviderRecord {
  id: string;
  scope: "platform" | "org";
  orgId: string | null;
  name: string;
  kind: LlmProviderKind;
  baseUrl: string | null;
  status: LlmProviderStatus;
  capabilities: Record<string, unknown>;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LlmCredentialGovernanceRecord {
  disabledReason?: string | null;
  disabledAt?: string | null;
  disabledBy?: string | null;
  revokedAt?: string | null;
  revokedBy?: string | null;
  notes?: Record<string, unknown>;
}

export interface LlmCredentialRecord {
  id: string;
  providerId: string;
  scope: "platform" | "org";
  orgId: string | null;
  label: string;
  vaultPath: string;
  vaultKey: string;
  funding: LlmFunding;
  status: LlmCredentialStatus;
  trial: boolean;
  expiresAt: Date | null;
  modelAllowlist: LlmModelRef[] | null;
  defaultModel: LlmModelRef | null;
  limits: LlmLimits;
  governance: LlmCredentialGovernanceRecord;
  last4: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LlmModelRecord {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string | null;
  source: LlmModelSource;
  available: boolean;
  lastSeenAt: Date | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface PlatformPolicyRecord {
  id: string;
  defaultModel: LlmModelRef | null;
  defaultCredentialId: string | null;
  allowedModels: LlmModelRef[] | null;
  allowedProviders: string[] | null;
  limitDefaults: LlmLimits;
  hardCaps: LlmLimits;
  userDefaults: LlmLimits;
  alertThresholds: LlmAlertThresholds | null;
  updatedBy: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface PlatformOrgPolicyRecord {
  id: string;
  orgId: string;
  enabled: boolean;
  fundingOverride: LlmFunding | null;
  defaultModel: LlmModelRef | null;
  allowedModels: LlmModelRef[] | null;
  allowedProviders: string[] | null;
  limits: LlmLimits;
  userLimits: Record<string, LlmLimits>;
  credentialIds: string[] | null;
  trialEnd: Date | null;
  reason: string | null;
  expiresAt: Date | null;
  alertThresholds: LlmAlertThresholds | null;
  updatedBy: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface OrgPolicyRecord {
  id: string;
  orgId: string;
  defaultModel: LlmModelRef | null;
  allowedModels: LlmModelRef[] | null;
  limits: LlmLimits;
  defaultCredentialId: string | null;
  defaultCredentialPerProvider: Record<string, string>;
  userDefaults: LlmLimits;
  agentTypeOverrides: Record<string, LlmScopedPolicy>;
  channelOverrides: Record<string, LlmScopedPolicy>;
  allowPlatformFallback: boolean;
  alertThresholds: LlmAlertThresholds | null;
  updatedBy: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface OrgMemberPolicyRecord {
  id: string;
  orgId: string;
  userId: string;
  limits: LlmLimits;
  allowedModels: LlmModelRef[] | null;
  defaultModel: LlmModelRef | null;
  defaultCredentialId: string | null;
  updatedBy: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface LlmUsageRecord {
  id: string;
  orgId: string;
  userId: string | null;
  agentType: string | null;
  runId: string | null;
  taskId: string | null;
  credentialId: string | null;
  providerId: string | null;
  funding: LlmFunding;
  model: string;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  period: string;
  createdAt: Date;
}

export const PLATFORM_POLICY_ID = "default";

export const EMPTY_PLATFORM_POLICY: PlatformPolicyRecord = {
  id: PLATFORM_POLICY_ID,
  defaultModel: null,
  defaultCredentialId: null,
  allowedModels: null,
  allowedProviders: null,
  limitDefaults: {},
  hardCaps: {},
  userDefaults: {},
  alertThresholds: null,
  updatedBy: null,
  createdAt: null,
  updatedAt: null,
};

export function emptyOrgPolicy(orgId: string): OrgPolicyRecord {
  return {
    id: "",
    orgId,
    defaultModel: null,
    allowedModels: null,
    limits: {},
    defaultCredentialId: null,
    defaultCredentialPerProvider: {},
    userDefaults: {},
    agentTypeOverrides: {},
    channelOverrides: {},
    allowPlatformFallback: false,
    alertThresholds: null,
    updatedBy: null,
    createdAt: null,
    updatedAt: null,
  };
}

// ---------------------------------------------------------------------------
// Provider rules
// ---------------------------------------------------------------------------

function assertHttpUrl(label: string, value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw llmError("LLM_CREDENTIAL_INVALID", `${label} must be an absolute http(s) URL`, {
      field: "baseUrl",
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw llmError("LLM_CREDENTIAL_INVALID", `${label} must use http or https`, {
      field: "baseUrl",
    });
  }
  return trimmed.replace(/\/$/, "");
}

/**
 * A provider row selects the transport. An OpenAI-compatible provider has no SDK default worth
 * guessing for a governance product (OpenAI, OpenRouter, LiteLLM, Groq are all distinguished by
 * `base_url`), so its base URL is required; Anthropic defaults to its public endpoint when absent.
 */
export function normalizeProviderBaseUrl(
  kind: LlmProviderKind,
  baseUrl: string | null | undefined,
): string | null {
  const normalized = assertHttpUrl("provider baseUrl", baseUrl ?? null);
  if (kind === "openai_compatible" && !normalized) {
    throw llmError("LLM_CREDENTIAL_INVALID", "An openai_compatible provider requires a baseUrl", {
      field: "baseUrl",
    });
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Credential rules
// ---------------------------------------------------------------------------

/** Only the last four characters of a key are ever stored/returned; short keys expose nothing. */
export function last4Of(apiKey: string): string | null {
  const trimmed = apiKey.trim();
  return trimmed.length >= 8 ? trimmed.slice(-4) : null;
}

export function credentialAllowlistAllows(
  credential: Pick<LlmCredentialRecord, "modelAllowlist">,
  model: LlmModelRef,
): boolean {
  if (credential.modelAllowlist === null) return true;
  return credential.modelAllowlist.some(
    (entry) => entry.providerId === model.providerId && entry.modelId === model.modelId,
  );
}

/**
 * Fail-closed credential usability at resolution/call time. Revoked, disabled and expired (trial or
 * timed) credentials never reach a provider; the caller gets the typed reason, never a fallback.
 */
export function credentialStateError(
  record: Pick<LlmCredentialRecord, "status" | "expiresAt">,
  now: Date,
): ReturnType<typeof llmError> | null {
  if (record.status === "revoked") {
    return llmError("LLM_CREDENTIAL_REVOKED", "This LLM credential has been revoked", {
      credentialState: "revoked",
    });
  }
  if (record.status === "disabled") {
    return llmError("LLM_CREDENTIAL_DISABLED", "This LLM credential is disabled", {
      credentialState: "disabled",
    });
  }
  if (record.expiresAt && record.expiresAt.getTime() <= now.getTime()) {
    return llmError("LLM_CREDENTIAL_EXPIRED", "This LLM credential has expired", {
      credentialState: "expired",
      expiresAt: record.expiresAt.toISOString(),
    });
  }
  return null;
}

export interface CredentialTransitionContext {
  actorId: string;
  now: Date;
  reason?: string | null;
}

export interface CredentialTransitionResult {
  patch: Partial<LlmCredentialRecord>;
  /** True when the Vault value must be retired (revocation). */
  retireSecret: boolean;
}

/**
 * Credential lifecycle: `active ⇄ disabled`, `active|disabled → revoked`. Revoked is terminal and
 * fails closed; nothing re-enables it. An unknown transition carries the typed reason.
 */
export function transitionCredentialStatus(
  record: Pick<LlmCredentialRecord, "status" | "governance">,
  next: LlmCredentialStatus,
  context: CredentialTransitionContext,
): CredentialTransitionResult {
  if (record.status === "revoked") {
    throw llmError("LLM_CREDENTIAL_REVOKED", "A revoked LLM credential cannot change status", {
      credentialState: "revoked",
    });
  }
  if (record.status === next) return { patch: {}, retireSecret: false };

  const governance: LlmCredentialGovernanceRecord = { ...record.governance };
  if (next === "disabled") {
    governance.disabledAt = context.now.toISOString();
    governance.disabledBy = context.actorId;
    governance.disabledReason = context.reason ?? null;
    return { patch: { status: "disabled", governance }, retireSecret: false };
  }
  if (next === "active") {
    governance.disabledAt = null;
    governance.disabledBy = null;
    governance.disabledReason = null;
    return { patch: { status: "active", governance }, retireSecret: false };
  }
  // active|disabled -> revoked
  governance.revokedAt = context.now.toISOString();
  governance.revokedBy = context.actorId;
  governance.disabledReason = context.reason ?? governance.disabledReason ?? null;
  return { patch: { status: "revoked", governance }, retireSecret: true };
}

/** Platform governance patch (funding/trial/expiry/status) applied before a status transition. */
export function applyCredentialGovernance(
  record: LlmCredentialRecord,
  input: LlmCredentialGovernanceInput,
  context: CredentialTransitionContext,
): { patch: Partial<LlmCredentialRecord>; retireSecret: boolean } {
  const patch: Partial<LlmCredentialRecord> = {};
  if (input.funding !== undefined) {
    if (record.scope === "platform" && input.funding !== "platform") {
      throw llmError(
        "LLM_CREDENTIAL_INVALID",
        "A platform-scoped credential must be funded by the platform",
        { field: "funding" },
      );
    }
    patch.funding = input.funding;
  }
  if (input.trial !== undefined) patch.trial = input.trial;
  if (input.expiresAt !== undefined) {
    patch.expiresAt =
      input.expiresAt === null ? null : parseDateInput(input.expiresAt, "expiresAt");
  }
  if (input.disabledReason !== undefined) {
    patch.governance = {
      ...(patch.governance ?? record.governance),
      disabledReason: input.disabledReason,
    };
  }
  let retireSecret = false;
  if (input.status !== undefined) {
    const transition = transitionCredentialStatus({ ...record, ...patch }, input.status, context);
    Object.assign(patch, transition.patch);
    // Keep the reason recorded with the status transition when both are supplied.
    if (input.disabledReason !== undefined && input.status === "disabled") {
      patch.governance = {
        ...(patch.governance ?? record.governance),
        disabledReason: input.disabledReason,
      };
    }
    retireSecret = transition.retireSecret;
  }
  return { patch, retireSecret };
}

// ---------------------------------------------------------------------------
// Input parsing helpers
// ---------------------------------------------------------------------------

export function parseDateInput(value: string, field: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw llmError("LLM_CREDENTIAL_INVALID", `${field} must be an ISO date-time`, { field });
  }
  return parsed;
}

export function parseOptionalDate(
  value: string | null | undefined,
  field: string,
): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return parseDateInput(value, field);
}

export function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

// ---------------------------------------------------------------------------
// DTO mapping (never includes a secret)
// ---------------------------------------------------------------------------

export function toProviderDto(record: LlmProviderRecord): LlmProviderDto {
  return {
    id: record.id,
    scope: record.scope,
    orgId: record.orgId,
    name: record.name,
    kind: record.kind,
    baseUrl: record.baseUrl,
    status: record.status,
    capabilities: record.capabilities,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toCredentialDto(
  record: LlmCredentialRecord,
  provider: Pick<LlmProviderRecord, "name" | "kind">,
): LlmCredentialDto {
  const governance: LlmCredentialGovernance = {
    platformManaged: record.scope === "platform",
    disabledReason: record.governance.disabledReason ?? null,
    disabledAt: record.governance.disabledAt ?? null,
    disabledBy: record.governance.disabledBy ?? null,
    revokedAt: record.governance.revokedAt ?? null,
    revokedBy: record.governance.revokedBy ?? null,
    notes: record.governance.notes ?? {},
  };
  return {
    id: record.id,
    providerId: record.providerId,
    providerName: provider.name,
    providerKind: provider.kind,
    scope: record.scope,
    orgId: record.orgId,
    label: record.label,
    funding: record.funding,
    status: record.status,
    trial: record.trial,
    expiresAt: iso(record.expiresAt),
    modelAllowlist: record.modelAllowlist,
    defaultModel: record.defaultModel,
    limits: record.limits,
    last4: record.last4,
    governance,
    createdBy: record.createdBy,
    updatedBy: record.updatedBy,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toModelDto(record: LlmModelRecord): LlmModelDto {
  return {
    id: record.id,
    providerId: record.providerId,
    modelId: record.modelId,
    displayName: record.displayName,
    source: record.source,
    available: record.available,
    lastSeenAt: iso(record.lastSeenAt),
    metadata: record.metadata,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toPlatformPolicyDto(record: PlatformPolicyRecord): LlmPlatformPolicyDto {
  return {
    defaultModel: record.defaultModel,
    defaultCredentialId: record.defaultCredentialId,
    allowedModels: record.allowedModels,
    allowedProviders: record.allowedProviders,
    limitDefaults: record.limitDefaults,
    hardCaps: record.hardCaps,
    userDefaults: record.userDefaults,
    alertThresholds: record.alertThresholds,
    updatedBy: record.updatedBy,
    updatedAt: iso(record.updatedAt),
  };
}

export function toPlatformOrgPolicyDto(record: PlatformOrgPolicyRecord): LlmPlatformOrgPolicyDto {
  return {
    orgId: record.orgId,
    enabled: record.enabled,
    fundingOverride: record.fundingOverride,
    defaultModel: record.defaultModel,
    allowedModels: record.allowedModels,
    allowedProviders: record.allowedProviders,
    limits: record.limits,
    userLimits: record.userLimits,
    credentialIds: record.credentialIds,
    trialEnd: iso(record.trialEnd),
    reason: record.reason,
    expiresAt: iso(record.expiresAt),
    alertThresholds: record.alertThresholds,
    updatedBy: record.updatedBy,
    updatedAt: iso(record.updatedAt),
  };
}

export function toOrgPolicyDto(record: OrgPolicyRecord): LlmOrgPolicyDto {
  return {
    orgId: record.orgId,
    defaultModel: record.defaultModel,
    allowedModels: record.allowedModels,
    limits: record.limits,
    defaultCredentialId: record.defaultCredentialId,
    defaultCredentialPerProvider: record.defaultCredentialPerProvider,
    userDefaults: record.userDefaults,
    agentTypeOverrides: record.agentTypeOverrides,
    channelOverrides: record.channelOverrides,
    allowPlatformFallback: record.allowPlatformFallback,
    alertThresholds: record.alertThresholds,
    updatedBy: record.updatedBy,
    updatedAt: iso(record.updatedAt),
  };
}

export function toOrgMemberPolicyDto(record: OrgMemberPolicyRecord): LlmOrgMemberPolicyDto {
  return {
    orgId: record.orgId,
    userId: record.userId,
    limits: record.limits,
    allowedModels: record.allowedModels,
    defaultModel: record.defaultModel,
    defaultCredentialId: record.defaultCredentialId,
    updatedBy: record.updatedBy,
    updatedAt: iso(record.updatedAt),
  };
}

export function toUsageRowDto(record: LlmUsageRecord): LlmUsageRowDto {
  return {
    id: record.id,
    orgId: record.orgId,
    userId: record.userId,
    agentType: record.agentType,
    runId: record.runId,
    taskId: record.taskId,
    credentialId: record.credentialId,
    providerId: record.providerId,
    funding: record.funding,
    model: record.model,
    tokensIn: record.tokensIn,
    tokensOut: record.tokensOut,
    tokensTotal: record.tokensTotal,
    period: record.period,
    createdAt: record.createdAt.toISOString(),
  };
}

export function toEffectivePathDto(path: {
  available: boolean;
  unavailableCode: LlmEffectivePath["unavailableCode"];
  unavailableReason: string | null;
  allowedModels: LlmModelRef[];
  defaultModel: LlmModelRef | null;
  defaultModelSource: string | null;
  defaultCredentialId: string | null;
  limits: LlmEffectiveLimits;
  alertThresholds: LlmEffectiveAlertThresholds | null;
}): LlmEffectivePath {
  return {
    available: path.available,
    unavailableCode: path.unavailableCode,
    unavailableReason: path.unavailableReason,
    allowedModels: path.allowedModels,
    defaultModel: path.defaultModel,
    defaultModelSource: path.defaultModelSource,
    defaultCredentialId: path.defaultCredentialId,
    limits: path.limits,
    alertThresholds: path.alertThresholds,
  };
}

export type {
  LlmComposerCredentialChoice,
  LlmComposerEligibilityDto,
  LlmComposerModel,
  LlmOverrideState,
  LlmUsageSummaryDto,
};
