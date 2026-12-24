import { z } from "zod";

/**
 * LLM providers, credentials, models, policy, eligibility and usage (RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS).
 *
 * Wire vocabulary for the `llm` domain. Naming follows `CONTEXT.md`: new fields say `org`/`orgId`, never
 * `tenant`. Secrets never appear here: a credential DTO carries `last4`, status and governance only.
 *
 * A model reference is structured — `{ providerId, modelId }` — because a model id can contain slashes
 * (OpenRouter, LiteLLM) and `provider/model` string parsing is not expressible as one vocabulary.
 */

export const LLM_SCOPES = ["platform", "org"] as const;
export const llmScopeSchema = z.enum(LLM_SCOPES);
export type LlmScope = z.infer<typeof llmScopeSchema>;

/** Who pays for a run: the platform's credential or the org's own (BYOK) credential. */
export const LLM_FUNDING_SOURCES = ["platform", "tenant"] as const;
export const llmFundingSchema = z.enum(LLM_FUNDING_SOURCES);
export type LlmFunding = z.infer<typeof llmFundingSchema>;

/** The transport a provider row selects; there are no per-provider SDK branches outside `llm/runtime/adapters`. */
export const LLM_PROVIDER_KINDS = ["openai_compatible", "anthropic"] as const;
export const llmProviderKindSchema = z.enum(LLM_PROVIDER_KINDS);
export type LlmProviderKind = z.infer<typeof llmProviderKindSchema>;

export const LLM_PROVIDER_STATUSES = ["active", "disabled"] as const;
export const llmProviderStatusSchema = z.enum(LLM_PROVIDER_STATUSES);
export type LlmProviderStatus = z.infer<typeof llmProviderStatusSchema>;

export const LLM_CREDENTIAL_STATUSES = ["active", "disabled", "revoked"] as const;
export const llmCredentialStatusSchema = z.enum(LLM_CREDENTIAL_STATUSES);
export type LlmCredentialStatus = z.infer<typeof llmCredentialStatusSchema>;

export const LLM_MODEL_SOURCES = ["fetched", "manual"] as const;
export const llmModelSourceSchema = z.enum(LLM_MODEL_SOURCES);
export type LlmModelSource = z.infer<typeof llmModelSourceSchema>;

/**
 * Channel labels used in `channelOverrides` (e.g. `worker`, `ai_generation`, `agent_eval`). They are
 * policy scope keys, not routes: the caller names the channel it selects under so a channel override
 * narrows only that caller's runs/generations.
 */
export const LLM_CHANNELS = {
  worker: "worker",
  aiGeneration: "ai_generation",
  agentEval: "agent_eval",
} as const;
export type LlmChannel = (typeof LLM_CHANNELS)[keyof typeof LLM_CHANNELS];

/**
 * Typed LLM failures. The server throws `LlmError` carrying one of these codes; the HTTP layer maps the
 * code (never a message) to a status and the client can branch on it.
 */
export const LLM_ERROR_CODES = [
  "LLM_VAULT_UNCONFIGURED",
  "LLM_VAULT_UNAVAILABLE",
  "LLM_CREDENTIAL_SECRET_MISSING",
  "LLM_CREDENTIAL_REVOKED",
  "LLM_CREDENTIAL_DISABLED",
  "LLM_CREDENTIAL_EXPIRED",
  "LLM_CREDENTIAL_NOT_FOUND",
  "LLM_CREDENTIAL_INVALID",
  "LLM_PROVIDER_NOT_FOUND",
  "LLM_PROVIDER_DISABLED",
  "LLM_PROVIDER_CONFLICT",
  "LLM_PROVIDER_ENDPOINT_FAILED",
  "LLM_MODEL_LIST_FAILED",
  "LLM_MODEL_NOT_FOUND",
  "LLM_MODEL_NOT_ALLOWED",
  "LLM_NO_DEFAULT_MODEL",
  "LLM_NO_ELIGIBLE_CREDENTIAL",
  "LLM_PLATFORM_FUNDING_DISABLED",
  "LLM_PLATFORM_FALLBACK_DISABLED",
  "LLM_OVERRIDE_EXPIRED",
  "LLM_TRIAL_EXPIRED",
  "LLM_LIMIT_EXCEEDED",
  "LLM_INVALID_SELECTION",
  "LLM_SCHEMA_INVALID",
] as const;
export const llmErrorCodeSchema = z.enum(LLM_ERROR_CODES);
export type LlmErrorCode = z.infer<typeof llmErrorCodeSchema>;

/** Structured model reference: a provider row id plus the provider's own model id. */
export const llmModelRefSchema = z.object({
  providerId: z.string().trim().min(1),
  modelId: z.string().trim().min(1),
});
export type LlmModelRef = z.infer<typeof llmModelRefSchema>;

/** The per-run model choice (RFC §6.4): a model plus an optional explicit credential choice. */
export const llmRunInputSchema = z.object({
  model: llmModelRefSchema,
  credentialId: z.string().trim().min(1).optional(),
});
export type LlmRunInput = z.infer<typeof llmRunInputSchema>;

/** Caps are optional ceilings; absent/null means "no cap at this layer". All values are non-negative integers. */
export const llmCapValueSchema = z.number().int().nonnegative();

export const llmLimitsSchema = z.object({
  monthlyTokens: llmCapValueSchema.nullable().optional(),
  runTokens: llmCapValueSchema.nullable().optional(),
  ratePerMinute: llmCapValueSchema.nullable().optional(),
  concurrency: llmCapValueSchema.nullable().optional(),
});
export type LlmLimits = z.infer<typeof llmLimitsSchema>;

/** A fully resolved limit set: every dimension is explicit (`null` = unlimited). */
export const llmEffectiveLimitsSchema = z.object({
  monthlyTokens: llmCapValueSchema.nullable(),
  runTokens: llmCapValueSchema.nullable(),
  ratePerMinute: llmCapValueSchema.nullable(),
  concurrency: llmCapValueSchema.nullable(),
});
export type LlmEffectiveLimits = z.infer<typeof llmEffectiveLimitsSchema>;

/** Notify-only thresholds (never enforcement). `monthlyTokensPercent` is 1..100 of the monthly cap. */
export const llmAlertThresholdsSchema = z.object({
  monthlyTokensPercent: z.number().int().min(1).max(100).nullable().optional(),
});
export type LlmAlertThresholds = z.infer<typeof llmAlertThresholdsSchema>;

export const llmEffectiveAlertThresholdsSchema = z.object({
  monthlyTokensPercent: z.number().int().min(1).max(100).nullable(),
});
export type LlmEffectiveAlertThresholds = z.infer<typeof llmEffectiveAlertThresholdsSchema>;

/** A narrowed policy scope (agent type or channel): optional limits, allowlist and defaults. */
export const llmScopedPolicySchema = z.object({
  limits: llmLimitsSchema.optional(),
  allowedModels: z.array(llmModelRefSchema).nullable().optional(),
  defaultModel: llmModelRefSchema.nullable().optional(),
  defaultCredentialId: z.string().nullable().optional(),
});
export type LlmScopedPolicy = z.infer<typeof llmScopedPolicySchema>;

export const llmScopedPolicyMapSchema = z.record(z.string(), llmScopedPolicySchema);

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

export const llmProviderDtoSchema = z.object({
  id: z.string(),
  scope: llmScopeSchema,
  orgId: z.string().nullable(),
  name: z.string(),
  kind: llmProviderKindSchema,
  baseUrl: z.string().nullable(),
  status: llmProviderStatusSchema,
  capabilities: z.record(z.string(), z.unknown()),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LlmProviderDto = z.infer<typeof llmProviderDtoSchema>;

export const llmProviderCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: llmProviderKindSchema,
  baseUrl: z.string().trim().url().nullable().optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
});
export type LlmProviderCreateInput = z.infer<typeof llmProviderCreateInputSchema>;

export const llmProviderUpdateInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: llmProviderKindSchema.optional(),
  baseUrl: z.string().trim().url().nullable().optional(),
  status: llmProviderStatusSchema.optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
});
export type LlmProviderUpdateInput = z.infer<typeof llmProviderUpdateInputSchema>;

/** What a server-side endpoint test returns: the models the provider listed (never the key). */
export const llmProviderTestResultSchema = z.object({
  ok: z.literal(true),
  providerId: z.string(),
  providerKind: llmProviderKindSchema,
  baseUrl: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  models: z.array(
    z.object({
      modelId: z.string(),
      displayName: z.string().nullable(),
    }),
  ),
});
export type LlmProviderTestResult = z.infer<typeof llmProviderTestResultSchema>;

// ---------------------------------------------------------------------------
// Credentials (redacted: no secret ever crosses the wire)
// ---------------------------------------------------------------------------

/** Platform-controlled metadata mirrored for reading; the canonical values live in the DTO's own fields. */
export const llmCredentialGovernanceSchema = z.object({
  platformManaged: z.boolean(),
  disabledReason: z.string().nullable(),
  disabledAt: z.string().nullable(),
  disabledBy: z.string().nullable(),
  revokedAt: z.string().nullable(),
  revokedBy: z.string().nullable(),
  notes: z.record(z.string(), z.unknown()),
});
export type LlmCredentialGovernance = z.infer<typeof llmCredentialGovernanceSchema>;

export const llmCredentialDtoSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  providerKind: llmProviderKindSchema,
  scope: llmScopeSchema,
  orgId: z.string().nullable(),
  label: z.string(),
  funding: llmFundingSchema,
  status: llmCredentialStatusSchema,
  trial: z.boolean(),
  expiresAt: z.string().nullable(),
  modelAllowlist: z.array(llmModelRefSchema).nullable(),
  defaultModel: llmModelRefSchema.nullable(),
  limits: llmLimitsSchema,
  /** Last four characters of the key, for identification only; null when the key is too short or absent. */
  last4: z.string().nullable(),
  governance: llmCredentialGovernanceSchema,
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LlmCredentialDto = z.infer<typeof llmCredentialDtoSchema>;

export const llmCredentialCreateInputSchema = z.object({
  providerId: z.string().trim().min(1),
  label: z.string().trim().min(1).max(80),
  apiKey: z.string().trim().min(8).max(4096),
  funding: llmFundingSchema.optional(),
  trial: z.boolean().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  modelAllowlist: z.array(llmModelRefSchema).nullable().optional(),
  defaultModel: llmModelRefSchema.nullable().optional(),
  limits: llmLimitsSchema.optional(),
});
export type LlmCredentialCreateInput = z.infer<typeof llmCredentialCreateInputSchema>;

/**
 * Tenant (org-scope) credential creation: BYOK only.
 *
 * Funding (`tenant` is implied), `trial` and `expiresAt` are platform governance fields and are NOT
 * on the tenant surface — a tenant cannot mint a platform-funded key or set a trial expiry. The
 * strict object rejects them at the wire boundary; the service rejects them again as defense in
 * depth (a direct caller cannot self-declare `funding: "platform"`).
 */
export const llmOrgCredentialCreateInputSchema = z
  .object({
    providerId: z.string().trim().min(1),
    label: z.string().trim().min(1).max(80),
    apiKey: z.string().trim().min(8).max(4096),
    modelAllowlist: z.array(llmModelRefSchema).nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    limits: llmLimitsSchema.optional(),
  })
  .strict();
export type LlmOrgCredentialCreateInput = z.infer<typeof llmOrgCredentialCreateInputSchema>;

export const llmCredentialUpdateInputSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  modelAllowlist: z.array(llmModelRefSchema).nullable().optional(),
  defaultModel: llmModelRefSchema.nullable().optional(),
  limits: llmLimitsSchema.optional(),
});
export type LlmCredentialUpdateInput = z.infer<typeof llmCredentialUpdateInputSchema>;

/** Platform-admin credential governance (status enable/disable, funding, trial, expiry). Revoke is its own action. */
export const llmCredentialGovernanceInputSchema = z.object({
  status: z.enum(["active", "disabled"]).optional(),
  funding: llmFundingSchema.optional(),
  trial: z.boolean().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  disabledReason: z.string().trim().max(400).nullable().optional(),
});
export type LlmCredentialGovernanceInput = z.infer<typeof llmCredentialGovernanceInputSchema>;

export const llmCredentialRotateInputSchema = z.object({
  apiKey: z.string().trim().min(8).max(4096),
});
export type LlmCredentialRotateInput = z.infer<typeof llmCredentialRotateInputSchema>;

/** Test either a stored credential (no body) or a draft key before saving (`apiKey` present). */
export const llmCredentialTestInputSchema = z.object({
  apiKey: z.string().trim().min(8).max(4096).optional(),
});
export type LlmCredentialTestInput = z.infer<typeof llmCredentialTestInputSchema>;

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

export const llmModelDtoSchema = z.object({
  id: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  displayName: z.string().nullable(),
  source: llmModelSourceSchema,
  available: z.boolean(),
  lastSeenAt: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LlmModelDto = z.infer<typeof llmModelDtoSchema>;

export const llmModelCreateInputSchema = z.object({
  providerId: z.string().trim().min(1),
  modelId: z.string().trim().min(1).max(200),
  displayName: z.string().trim().min(1).max(200).nullable().optional(),
});
export type LlmModelCreateInput = z.infer<typeof llmModelCreateInputSchema>;

export const llmModelAvailabilityInputSchema = z.object({
  available: z.boolean(),
});
export type LlmModelAvailabilityInput = z.infer<typeof llmModelAvailabilityInputSchema>;

export const llmModelRefreshResultSchema = z.object({
  providerId: z.string(),
  credentialId: z.string(),
  models: z.array(llmModelDtoSchema),
  fetched: z.number().int().nonnegative(),
  markedUnavailable: z.number().int().nonnegative(),
});
export type LlmModelRefreshResult = z.infer<typeof llmModelRefreshResultSchema>;

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

export const llmPlatformPolicyDtoSchema = z.object({
  defaultModel: llmModelRefSchema.nullable(),
  defaultCredentialId: z.string().nullable(),
  allowedModels: z.array(llmModelRefSchema).nullable(),
  allowedProviders: z.array(z.string()).nullable(),
  limitDefaults: llmLimitsSchema,
  /** Platform hard ceilings. No override/tenant value may exceed them (min-of-caps enforces it). */
  hardCaps: llmLimitsSchema,
  /** Default caps applied to every user on the platform-funded path. */
  userDefaults: llmLimitsSchema,
  alertThresholds: llmAlertThresholdsSchema.nullable(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type LlmPlatformPolicyDto = z.infer<typeof llmPlatformPolicyDtoSchema>;

/**
 * Merge semantics (PATCH-like, used by the policy setters): an omitted field keeps the stored
 * value; an explicit `null` clears it; a supplied array/object replaces it. This way a partial
 * update (e.g. changing `hardCaps`) never wipes `allowedModels`/`defaultModel`/credential routing.
 */
export const llmPlatformPolicyInputSchema = z.object({
  defaultModel: llmModelRefSchema.nullable().optional(),
  defaultCredentialId: z.string().nullable().optional(),
  allowedModels: z.array(llmModelRefSchema).nullable().optional(),
  allowedProviders: z.array(z.string()).nullable().optional(),
  limitDefaults: llmLimitsSchema.optional(),
  hardCaps: llmLimitsSchema.optional(),
  userDefaults: llmLimitsSchema.optional(),
  alertThresholds: llmAlertThresholdsSchema.nullable().optional(),
});
export type LlmPlatformPolicyInput = z.infer<typeof llmPlatformPolicyInputSchema>;

export const llmPlatformOrgPolicyDtoSchema = z.object({
  orgId: z.string(),
  enabled: z.boolean(),
  fundingOverride: llmFundingSchema.nullable(),
  defaultModel: llmModelRefSchema.nullable(),
  allowedModels: z.array(llmModelRefSchema).nullable(),
  allowedProviders: z.array(z.string()).nullable(),
  limits: llmLimitsSchema,
  userLimits: z.record(z.string(), llmLimitsSchema),
  credentialIds: z.array(z.string()).nullable(),
  trialEnd: z.string().nullable(),
  reason: z.string().nullable(),
  expiresAt: z.string().nullable(),
  alertThresholds: llmAlertThresholdsSchema.nullable(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type LlmPlatformOrgPolicyDto = z.infer<typeof llmPlatformOrgPolicyDtoSchema>;

/** Merge semantics: omitted fields keep the stored value; explicit `null` clears (see platform policy input). */
export const llmPlatformOrgPolicyInputSchema = z.object({
  enabled: z.boolean().optional(),
  fundingOverride: llmFundingSchema.nullable().optional(),
  defaultModel: llmModelRefSchema.nullable().optional(),
  allowedModels: z.array(llmModelRefSchema).nullable().optional(),
  allowedProviders: z.array(z.string()).nullable().optional(),
  limits: llmLimitsSchema.optional(),
  userLimits: z.record(z.string(), llmLimitsSchema).optional(),
  credentialIds: z.array(z.string()).nullable().optional(),
  trialEnd: z.string().datetime({ offset: true }).nullable().optional(),
  reason: z.string().trim().max(400).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  alertThresholds: llmAlertThresholdsSchema.nullable().optional(),
});
export type LlmPlatformOrgPolicyInput = z.infer<typeof llmPlatformOrgPolicyInputSchema>;

export const llmOrgPolicyDtoSchema = z.object({
  orgId: z.string(),
  defaultModel: llmModelRefSchema.nullable(),
  allowedModels: z.array(llmModelRefSchema).nullable(),
  limits: llmLimitsSchema,
  defaultCredentialId: z.string().nullable(),
  defaultCredentialPerProvider: z.record(z.string(), z.string()),
  userDefaults: llmLimitsSchema,
  agentTypeOverrides: llmScopedPolicyMapSchema,
  channelOverrides: llmScopedPolicyMapSchema,
  allowPlatformFallback: z.boolean(),
  alertThresholds: llmAlertThresholdsSchema.nullable(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type LlmOrgPolicyDto = z.infer<typeof llmOrgPolicyDtoSchema>;

/** Merge semantics: omitted fields keep the stored value; explicit `null` clears (see platform policy input). */
export const llmOrgPolicyInputSchema = z.object({
  defaultModel: llmModelRefSchema.nullable().optional(),
  allowedModels: z.array(llmModelRefSchema).nullable().optional(),
  limits: llmLimitsSchema.optional(),
  defaultCredentialId: z.string().nullable().optional(),
  defaultCredentialPerProvider: z.record(z.string(), z.string()).optional(),
  userDefaults: llmLimitsSchema.optional(),
  agentTypeOverrides: llmScopedPolicyMapSchema.optional(),
  channelOverrides: llmScopedPolicyMapSchema.optional(),
  allowPlatformFallback: z.boolean().optional(),
  alertThresholds: llmAlertThresholdsSchema.nullable().optional(),
});
export type LlmOrgPolicyInput = z.infer<typeof llmOrgPolicyInputSchema>;

export const llmOrgMemberPolicyDtoSchema = z.object({
  orgId: z.string(),
  userId: z.string(),
  limits: llmLimitsSchema,
  allowedModels: z.array(llmModelRefSchema).nullable(),
  defaultModel: llmModelRefSchema.nullable(),
  defaultCredentialId: z.string().nullable(),
  updatedBy: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type LlmOrgMemberPolicyDto = z.infer<typeof llmOrgMemberPolicyDtoSchema>;

/** Merge semantics: omitted fields keep the stored value; explicit `null` clears (see platform policy input). */
export const llmOrgMemberPolicyInputSchema = z.object({
  limits: llmLimitsSchema.optional(),
  allowedModels: z.array(llmModelRefSchema).nullable().optional(),
  defaultModel: llmModelRefSchema.nullable().optional(),
  defaultCredentialId: z.string().nullable().optional(),
});
export type LlmOrgMemberPolicyInput = z.infer<typeof llmOrgMemberPolicyInputSchema>;

// ---------------------------------------------------------------------------
// Effective policy + composer eligibility
// ---------------------------------------------------------------------------

export const llmEffectivePathSchema = z.object({
  available: z.boolean(),
  unavailableCode: llmErrorCodeSchema.nullable(),
  unavailableReason: z.string().nullable(),
  allowedModels: z.array(llmModelRefSchema),
  defaultModel: llmModelRefSchema.nullable(),
  defaultModelSource: z.string().nullable(),
  /**
   * Default credential for the path. Always `null` on the platform-funded path: a tenant never sees
   * or chooses a platform credential id (RFC §6.4); platform routing is internal to `llm`/L3. On the
   * BYOK path it is the org's own credential id.
   */
  defaultCredentialId: z.string().nullable(),
  limits: llmEffectiveLimitsSchema,
  alertThresholds: llmEffectiveAlertThresholdsSchema.nullable(),
});
export type LlmEffectivePath = z.infer<typeof llmEffectivePathSchema>;

export const llmOverrideStateSchema = z.object({
  present: z.boolean(),
  active: z.boolean(),
  state: z.enum(["none", "active", "disabled", "expired", "trial_expired"]),
  expiresAt: z.string().nullable(),
  trialEnd: z.string().nullable(),
  reason: z.string().nullable(),
});
export type LlmOverrideState = z.infer<typeof llmOverrideStateSchema>;

export const llmEffectivePolicyDtoSchema = z.object({
  orgId: z.string(),
  userId: z.string().nullable(),
  agentType: z.string().nullable(),
  channel: z.string().nullable(),
  /**
   * Org policy: when the org has eligible BYOK credentials, is the platform-funded path allowed as a
   * fallback? An org with NO eligible BYOK credentials always uses the platform trial path when it is
   * available (this flag only governs the BYOK-configured case). Tenant UIs derive platform-path
   * usability as `platform.available && (!byok.available || allowPlatformFallback || platformForced)`.
   */
  allowPlatformFallback: z.boolean(),
  /** Active platform-org override `funding_override`, or null when no override is active. */
  fundingOverride: llmFundingSchema.nullable(),
  /** True when an active platform override forces the platform-funded path (`fundingOverride: "platform"`). */
  platformForced: z.boolean(),
  /** Platform-funded path (platform hard caps ∩ override ∩ defaults ∩ org/member/scope ∩ credential). */
  platform: llmEffectivePathSchema,
  /** Org-BYOK path (org/member/scope ∩ credential; no platform cap, disable or revoke applies). */
  byok: llmEffectivePathSchema,
  override: llmOverrideStateSchema,
  alertThresholds: llmEffectiveAlertThresholdsSchema.nullable(),
});
export type LlmEffectivePolicyDto = z.infer<typeof llmEffectivePolicyDtoSchema>;

/** One labelled BYOK credential choice for the composer (provider/label/funding/remaining — never a secret). */
export const llmComposerCredentialChoiceSchema = z.object({
  credentialId: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  label: z.string(),
  funding: llmFundingSchema,
  last4: z.string().nullable(),
  /**
   * Remaining tokens under this credential's monthly cap (min of the org-scope path caps and the
   * credential's own cap, NOT user/member narrowing) minus this credential's spend in the period;
   * null when uncapped/unknown. User/member narrowing is enforced separately at run admission, so
   * this is key-scope remaining.
   */
  remainingMonthlyTokens: z.number().int().nullable(),
});
export type LlmComposerCredentialChoice = z.infer<typeof llmComposerCredentialChoiceSchema>;

export const llmComposerModelSchema = z.object({
  model: llmModelRefSchema,
  displayName: z.string().nullable(),
  providerName: z.string(),
  providerKind: llmProviderKindSchema,
  /** The funding paths that offer this model. */
  funding: z.array(llmFundingSchema),
  isDefault: z.boolean(),
  /**
   * BYOK credential choices only. Platform-funded runs choose a model, not a platform key: platform
   * credential ids are never exposed to the composer.
   */
  credentialChoices: z.array(llmComposerCredentialChoiceSchema),
});
export type LlmComposerModel = z.infer<typeof llmComposerModelSchema>;

export const llmComposerEligibilityDtoSchema = z.object({
  orgId: z.string(),
  userId: z.string().nullable(),
  agentType: z.string().nullable(),
  channel: z.string().nullable(),
  models: z.array(llmComposerModelSchema),
  defaultModel: llmModelRefSchema.nullable(),
  defaultCredentialId: z.string().nullable(),
  /** Which path is preferred when the actor did not choose one; null when neither is available. */
  fundingPreference: llmFundingSchema.nullable(),
  /**
   * Set ONLY when no model/credential is selectable at all (every explicit choice would fail): the
   * composer blocks the run and explains why, with no provider call. When explicit BYOK models are
   * selectable, a default-path problem is reported in `defaultIssue` instead and does NOT block.
   */
  blocked: z.object({ code: llmErrorCodeSchema, message: z.string() }).nullable(),
  /**
   * A default-path problem while one or more explicit model/credential choices remain selectable:
   * e.g. an invalid default (`LLM_MODEL_NOT_ALLOWED`) or BYOK credentials with no BYOK default and
   * platform fallback disabled (`LLM_PLATFORM_FALLBACK_DISABLED`). Tenant UIs show this as an inline
   * message next to the model picker; they must not block an explicit valid choice.
   */
  defaultIssue: z.object({ code: llmErrorCodeSchema, message: z.string() }).nullable(),
});
export type LlmComposerEligibilityDto = z.infer<typeof llmComposerEligibilityDtoSchema>;

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export const llmUsageRecordInputSchema = z.object({
  orgId: z.string().trim().min(1),
  userId: z.string().trim().min(1).nullable().optional(),
  agentType: z.string().trim().min(1).nullable().optional(),
  runId: z.string().trim().min(1).nullable().optional(),
  taskId: z.string().trim().min(1).nullable().optional(),
  credentialId: z.string().nullable().optional(),
  providerId: z.string().nullable().optional(),
  funding: llmFundingSchema,
  model: z.string().trim().min(1),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  /** Defaults to tokensIn + tokensOut when absent. */
  tokensTotal: z.number().int().nonnegative().optional(),
  /** `YYYY-MM`; defaults to the record's UTC month at write time. */
  period: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
});
export type LlmUsageRecordInput = z.infer<typeof llmUsageRecordInputSchema>;

export const llmUsageRowDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  userId: z.string().nullable(),
  agentType: z.string().nullable(),
  runId: z.string().nullable(),
  taskId: z.string().nullable(),
  credentialId: z.string().nullable(),
  providerId: z.string().nullable(),
  funding: llmFundingSchema,
  model: z.string(),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  tokensTotal: z.number().int().nonnegative(),
  period: z.string(),
  createdAt: z.string(),
});
export type LlmUsageRowDto = z.infer<typeof llmUsageRowDtoSchema>;

export const llmUsageBillingQuerySchema = z.object({
  period: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  userId: z.string().trim().min(1).optional(),
  credentialId: z.string().trim().min(1).optional(),
  providerId: z.string().trim().min(1).optional(),
  funding: llmFundingSchema.optional(),
  model: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type LlmUsageQuery = z.infer<typeof llmUsageBillingQuerySchema>;

export const llmUsageBucketSchema = z.object({
  /** Group key; null for an unattributed bucket (e.g. a run with no user). */
  key: z.string().nullable(),
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  tokensTotal: z.number().int().nonnegative(),
  runs: z.number().int().nonnegative(),
});
export type LlmUsageBucket = z.infer<typeof llmUsageBucketSchema>;

export const llmUsageSummaryDtoSchema = z.object({
  orgId: z.string(),
  /** Month key for a monthly query; for a `from`/`to` range query it is the month of `from` (or now). */
  period: z.string(),
  total: z.object({
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
    tokensTotal: z.number().int().nonnegative(),
    runs: z.number().int().nonnegative(),
  }),
  /** Per-credential → per-user → per-org aggregation (RFC §6.3). */
  byCredential: z.array(llmUsageBucketSchema),
  byUser: z.array(llmUsageBucketSchema),
  byModel: z.array(llmUsageBucketSchema),
  byFunding: z.array(llmUsageBucketSchema),
});
export type LlmUsageSummaryDto = z.infer<typeof llmUsageSummaryDtoSchema>;
