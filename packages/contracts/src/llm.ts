import { z } from "zod";
import { apiDeletedSchema } from "./envelope";
import { pageQueryFields } from "./pagination";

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
  "LLM_CREDENTIAL_REJECTED",
  "LLM_PROVIDER_NOT_FOUND",
  "LLM_PROVIDER_DISABLED",
  "LLM_PROVIDER_CONFLICT",
  "LLM_PROVIDER_ENDPOINT_FAILED",
  "LLM_MODEL_LIST_FAILED",
  "LLM_MODEL_REFRESH_UNAVAILABLE",
  "LLM_MODEL_REFRESH_CONFLICT",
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

/** Structured model reference: a provider row id plus the provider's own model id. Strict. */
export const llmModelRefSchema = z
  .object({
    providerId: z.string().trim().min(1),
    modelId: z.string().trim().min(1),
  })
  .strict();
export type LlmModelRef = z.infer<typeof llmModelRefSchema>;

/** The per-run model choice (RFC §6.4): a model plus an optional explicit credential choice. */
export const llmRunInputSchema = z.object({
  model: llmModelRefSchema,
  credentialId: z.string().trim().min(1).optional(),
});
export type LlmRunInput = z.infer<typeof llmRunInputSchema>;

/**
 * Caps are optional ceilings; absent/null means "no cap at this layer". All values are non-negative
 * integers. Strict: a misspelled or foreign field (e.g. `hardCaps` smuggled inside a tenant
 * `limits` object) is a 400, never silently stripped.
 */
export const llmCapValueSchema = z.number().int().nonnegative();

export const llmLimitsSchema = z
  .object({
    monthlyTokens: llmCapValueSchema.nullable().optional(),
    runTokens: llmCapValueSchema.nullable().optional(),
    ratePerMinute: llmCapValueSchema.nullable().optional(),
    concurrency: llmCapValueSchema.nullable().optional(),
  })
  .strict();
export type LlmLimits = z.infer<typeof llmLimitsSchema>;

/** A fully resolved limit set: every dimension is explicit (`null` = unlimited). */
export const llmEffectiveLimitsSchema = z.object({
  monthlyTokens: llmCapValueSchema.nullable(),
  runTokens: llmCapValueSchema.nullable(),
  ratePerMinute: llmCapValueSchema.nullable(),
  concurrency: llmCapValueSchema.nullable(),
});
export type LlmEffectiveLimits = z.infer<typeof llmEffectiveLimitsSchema>;

/** Notify-only thresholds (never enforcement). `monthlyTokensPercent` is 1..100 of the monthly cap. Strict. */
export const LLM_ALERT_THRESHOLD_PERCENT_MIN = 1;
export const LLM_ALERT_THRESHOLD_PERCENT_MAX = 100;
/** Bounds shared by every credential key input (create/rotate/test) and the console inputs. */
export const LLM_API_KEY_MIN_LENGTH = 8;
export const LLM_API_KEY_MAX_LENGTH = 4096;
export const LLM_CREDENTIAL_LABEL_MAX_LENGTH = 80;

export const llmAlertThresholdsSchema = z
  .object({
    monthlyTokensPercent: z
      .number()
      .int()
      .min(LLM_ALERT_THRESHOLD_PERCENT_MIN)
      .max(LLM_ALERT_THRESHOLD_PERCENT_MAX)
      .nullable()
      .optional(),
  })
  .strict();
export type LlmAlertThresholds = z.infer<typeof llmAlertThresholdsSchema>;

export const llmEffectiveAlertThresholdsSchema = z.object({
  monthlyTokensPercent: z
    .number()
    .int()
    .min(LLM_ALERT_THRESHOLD_PERCENT_MIN)
    .max(LLM_ALERT_THRESHOLD_PERCENT_MAX)
    .nullable(),
});
export type LlmEffectiveAlertThresholds = z.infer<typeof llmEffectiveAlertThresholdsSchema>;

/**
 * A narrowed policy scope (agent type or channel): optional limits, allowlist and defaults.
 * Strict: a foreign key (e.g. `hardCaps`) inside a scope is a 400, never silently stripped.
 */
export const llmScopedPolicySchema = z
  .object({
    limits: llmLimitsSchema.optional(),
    allowedModels: z.array(llmModelRefSchema).nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    defaultCredentialId: z.string().nullable().optional(),
  })
  .strict();
export type LlmScopedPolicy = z.infer<typeof llmScopedPolicySchema>;

export const llmScopedPolicyMapSchema = z.record(z.string(), llmScopedPolicySchema);
/**
 * Patch form of a scoped-policy map (agent type / channel overrides). A supplied scope key merges
 * field-by-field with the stored entry (see the merge note on `llmOrgPolicyInputSchema`); an entry
 * set to `null` removes that scope override; an omitted key keeps the stored entry.
 */
export const llmScopedPolicyPatchMapSchema = z.record(z.string(), llmScopedPolicySchema.nullable());

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/**
 * Provider row as returned on the wire. **Org-facing views project platform-owned rows**
 * (`scope:"platform"`): `baseUrl` becomes `null`, `capabilities` becomes `{}` and `createdBy`
 * becomes `null` (a platform base URL may be a private http proxy; capabilities/creator are
 * platform internals). Owned (`scope:"org"`) rows and every platform-view response keep the full
 * configuration.
 */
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

export const llmProviderCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: llmProviderKindSchema,
    baseUrl: z.string().trim().url().nullable().optional(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type LlmProviderCreateInput = z.infer<typeof llmProviderCreateInputSchema>;

export const llmProviderUpdateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    kind: llmProviderKindSchema.optional(),
    baseUrl: z.string().trim().url().nullable().optional(),
    status: llmProviderStatusSchema.optional(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type LlmProviderUpdateInput = z.infer<typeof llmProviderUpdateInputSchema>;

/**
 * What a server-side endpoint test returns: the models the provider listed (never the key).
 * **Org-facing responses redact `baseUrl` to `null` when the provider is platform-owned**
 * (the endpoint may be a private/http proxy); platform responses keep the base URL. Org-owned
 * provider tests keep their base URL.
 *
 * `credentialVerified` is the truthful verification outcome. It is true only when the provider's
 * resolved verification profile made an authenticated request that proved the supplied key: an
 * authenticated verification endpoint (OpenRouter `GET /api/v1/key`) or an auth-gated model list
 * (OpenAI/Anthropic). A public model catalogue with no authenticated check reports `false` with
 * `verificationMethod:"none"` — a model-list fetch is never presented as a connection test.
 */
export const llmVerificationMethodSchema = z.enum([
  "models-endpoint",
  "authenticated-endpoint",
  "none",
]);
export type LlmVerificationMethod = z.infer<typeof llmVerificationMethodSchema>;

export const llmProviderTestResultSchema = z.object({
  ok: z.literal(true),
  credentialVerified: z.boolean(),
  verificationMethod: llmVerificationMethodSchema,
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

export const llmCredentialCreateInputSchema = z
  .object({
    providerId: z.string().trim().min(1),
    label: z.string().trim().min(1).max(LLM_CREDENTIAL_LABEL_MAX_LENGTH),
    apiKey: z.string().trim().min(LLM_API_KEY_MIN_LENGTH).max(LLM_API_KEY_MAX_LENGTH),
    funding: llmFundingSchema.optional(),
    trial: z.boolean().optional(),
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
    modelAllowlist: z.array(llmModelRefSchema).nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    limits: llmLimitsSchema.optional(),
  })
  .strict();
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
    label: z.string().trim().min(1).max(LLM_CREDENTIAL_LABEL_MAX_LENGTH),
    apiKey: z.string().trim().min(LLM_API_KEY_MIN_LENGTH).max(LLM_API_KEY_MAX_LENGTH),
    modelAllowlist: z.array(llmModelRefSchema).nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    limits: llmLimitsSchema.optional(),
  })
  .strict();
export type LlmOrgCredentialCreateInput = z.infer<typeof llmOrgCredentialCreateInputSchema>;

/**
 * Credential metadata edit shared by the org and platform surfaces. Strict: platform governance
 * fields (`funding`, `trial`, `expiresAt`, `status`) are NOT part of this body — an org sending
 * them gets a 400 (not a silent strip), and the platform sets them through governance/status.
 * `limits` merges field-by-field with the stored caps; an explicit `null` dimension clears it.
 */
export const llmCredentialUpdateInputSchema = z
  .object({
    label: z.string().trim().min(1).max(LLM_CREDENTIAL_LABEL_MAX_LENGTH).optional(),
    modelAllowlist: z.array(llmModelRefSchema).nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    limits: llmLimitsSchema.optional(),
  })
  .strict();
export type LlmCredentialUpdateInput = z.infer<typeof llmCredentialUpdateInputSchema>;

/**
 * Platform-admin credential governance (status enable/disable, funding, trial, expiry). Revoke is
 * its own action. This is the L1/service-level shape; the HTTP governance route omits `status`
 * (see `llmPlatformCredentialGovernanceInputSchema`) because status has its own action route.
 */
export const llmCredentialGovernanceInputSchema = z
  .object({
    status: z.enum(["active", "disabled"]).optional(),
    funding: llmFundingSchema.optional(),
    trial: z.boolean().optional(),
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
    disabledReason: z.string().trim().max(400).nullable().optional(),
  })
  .strict();
export type LlmCredentialGovernanceInput = z.infer<typeof llmCredentialGovernanceInputSchema>;

export const llmCredentialRotateInputSchema = z
  .object({
    apiKey: z.string().trim().min(LLM_API_KEY_MIN_LENGTH).max(LLM_API_KEY_MAX_LENGTH),
  })
  .strict();
export type LlmCredentialRotateInput = z.infer<typeof llmCredentialRotateInputSchema>;

/** Test either a stored credential (no body) or a draft key before saving (`apiKey` present). */
export const llmCredentialTestInputSchema = z
  .object({
    apiKey: z.string().trim().min(LLM_API_KEY_MIN_LENGTH).max(LLM_API_KEY_MAX_LENGTH).optional(),
  })
  .strict();
export type LlmCredentialTestInput = z.infer<typeof llmCredentialTestInputSchema>;

/**
 * Preview the models a provider would list for a draft key **before a credential is saved**.
 *
 * This is a read-only discovery operation (Open WebUI's "Verify connection" → `/models`): the key is
 * sent to the provider endpoint and never stored, and the model rows are not persisted. The create flow
 * uses it so an admin can choose a subset of the provider's models first; the organization-owned
 * catalogue is imported only when the key is saved (existing `models:refresh`).
 */
export const llmProviderModelPreviewInputSchema = z
  .object({
    apiKey: z.string().trim().min(LLM_API_KEY_MIN_LENGTH).max(LLM_API_KEY_MAX_LENGTH),
  })
  .strict();
export type LlmProviderModelPreviewInput = z.infer<typeof llmProviderModelPreviewInputSchema>;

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

export const llmModelCreateInputSchema = z
  .object({
    providerId: z.string().trim().min(1),
    modelId: z.string().trim().min(1).max(200),
    displayName: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .strict();
export type LlmModelCreateInput = z.infer<typeof llmModelCreateInputSchema>;

/** Upper bound on one fetched-source import (a preview can report ~500 OpenRouter models). */
export const LLM_MODEL_IMPORT_MAX = 500;

/** One preview-selected model. `displayName` is the provider's friendly name, nullable. */
export const llmModelImportItemSchema = z
  .object({
    modelId: z.string().trim().min(1).max(200),
    displayName: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .strict();
export type LlmModelImportItem = z.infer<typeof llmModelImportItemSchema>;

/**
 * D-039: import the models an admin ticked from a draft-key preview as **fetched** catalogue rows
 * in one batch. The list is bounded and unique by `modelId`; duplicates are a 400, never a silent
 * dedupe (the wire body must say exactly what it imported). The route is org/provider-owned only.
 */
export const llmProviderModelImportInputSchema = z
  .object({
    models: z.array(llmModelImportItemSchema).min(1).max(LLM_MODEL_IMPORT_MAX),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.models.forEach((entry, index) => {
      if (seen.has(entry.modelId)) {
        ctx.addIssue({
          code: "custom",
          path: ["models", index, "modelId"],
          message: "duplicate modelId in one import",
        });
      }
      seen.add(entry.modelId);
    });
  });
export type LlmProviderModelImportInput = z.infer<typeof llmProviderModelImportInputSchema>;

/**
 * L116/L119: guided platform provider setup. A platform operator previews a draft provider/key (or
 * an existing platform provider with a new draft key), then commits the provider, its first
 * platform credential and the selected models as one atomic setup. The model references in the
 * setup body are `{ modelId }` only because the provider row does not exist yet; the service
 * expands them to the new provider id. A `providerId` in a reference is a 400 (cross-provider
 * references are not expressible).
 */
export const llmProviderSetupModelRefSchema = z
  .object({ modelId: z.string().trim().min(1).max(200) })
  .strict();
export type LlmProviderSetupModelRef = z.infer<typeof llmProviderSetupModelRefSchema>;

/**
 * One selected model in a platform setup. `source` defaults to `fetched` (a listing selection) and
 * may be `manual` for providers without a listing endpoint: the manual fallback is still committed
 * by the same setup command, never as a zero-model provider.
 */
export const llmPlatformSetupModelInputSchema = z
  .object({
    modelId: z.string().trim().min(1).max(200),
    displayName: z.string().trim().min(1).max(200).nullable().optional(),
    source: llmModelSourceSchema.default("fetched"),
  })
  .strict();
export type LlmPlatformSetupModelInput = z.infer<typeof llmPlatformSetupModelInputSchema>;

/**
 * L120: whether a guided setup must verify the draft key through the provider endpoint before
 * writing anything. `required` is the default; `skip` is the explicit manual path for a provider
 * whose listing/verification endpoint is broken or absent. Skip still validates the provider,
 * models, defaults and policy, still writes Vault and the atomic transaction, and reports the
 * credential as unverified in the audit. It is never implied by a failed preview.
 */
export const llmSetupVerificationModeSchema = z.enum(["required", "skip"]);
export type LlmSetupVerificationMode = z.infer<typeof llmSetupVerificationModeSchema>;

/** Selected models in one setup are unique by `modelId`; duplicates are a 400, never a silent dedupe. */
function uniquePlatformSetupModels(message: string) {
  return (value: { models: readonly { modelId: string }[] }, ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    value.models.forEach((entry, index) => {
      if (seen.has(entry.modelId)) {
        ctx.addIssue({
          code: "custom",
          path: ["models", index, "modelId"],
          message,
        });
      }
      seen.add(entry.modelId);
    });
  };
}

const llmSetupApiKeySchema = llmCredentialCreateInputSchema.shape.apiKey;

export const llmPlatformProviderSetupPreviewInputSchema = z.union([
  z
    .object({
      provider: llmProviderCreateInputSchema,
      apiKey: llmSetupApiKeySchema,
    })
    .strict(),
  z
    .object({
      providerId: z.string().trim().min(1),
      apiKey: llmSetupApiKeySchema,
    })
    .strict(),
]);
export type LlmPlatformProviderSetupPreviewInput = z.infer<
  typeof llmPlatformProviderSetupPreviewInputSchema
>;

/**
 * Preview response. Platform scope is the only caller, so the provider's `baseUrl` is visible (the
 * org-facing `llmProviderTestResultSchema` keeps it for platform tests too; a draft provider has no
 * provider id to echo). Models are the provider's listing, never persisted rows.
 */
export const llmPlatformProviderSetupPreviewSchema = z.object({
  ok: z.literal(true),
  credentialVerified: z.boolean(),
  verificationMethod: llmVerificationMethodSchema,
  baseUrl: z.string().nullable(),
  latencyMs: z.number().int().nonnegative(),
  models: z.array(
    z.object({
      modelId: z.string(),
      displayName: z.string().nullable(),
    }),
  ),
});
export type LlmPlatformProviderSetupPreview = z.infer<typeof llmPlatformProviderSetupPreviewSchema>;

export const llmPlatformProviderSetupCredentialInputSchema = z
  .object({
    label: llmCredentialCreateInputSchema.shape.label,
    apiKey: llmCredentialCreateInputSchema.shape.apiKey,
    trial: llmCredentialCreateInputSchema.shape.trial,
    expiresAt: llmCredentialCreateInputSchema.shape.expiresAt,
    limits: llmCredentialCreateInputSchema.shape.limits,
    defaultModel: llmProviderSetupModelRefSchema.nullable(),
    modelAllowlist: z.array(llmProviderSetupModelRefSchema).max(LLM_MODEL_IMPORT_MAX).nullable(),
  })
  .strict();
export type LlmPlatformProviderSetupCredentialInput = z.infer<
  typeof llmPlatformProviderSetupCredentialInputSchema
>;

export const llmPlatformProviderSetupInputSchema = z
  .object({
    provider: llmProviderCreateInputSchema,
    credential: llmPlatformProviderSetupCredentialInputSchema,
    models: z.array(llmPlatformSetupModelInputSchema).min(1).max(LLM_MODEL_IMPORT_MAX),
    verification: llmSetupVerificationModeSchema.default("required"),
  })
  .strict()
  .superRefine(uniquePlatformSetupModels("duplicate modelId in one provider setup"));
export type LlmPlatformProviderSetupInput = z.infer<typeof llmPlatformProviderSetupInputSchema>;

export const llmPlatformProviderSetupSchema = z.object({
  provider: llmProviderDtoSchema,
  credential: llmCredentialDtoSchema,
  models: z.array(llmModelDtoSchema),
});
export type LlmPlatformProviderSetup = z.infer<typeof llmPlatformProviderSetupSchema>;

/**
 * L119: Add key to an **existing** platform provider. The credential fields are the same as the
 * provider setup's (model refs are `{ modelId }` only and expanded to the named existing provider);
 * the selected models may mix `fetched` and `manual` rows. The service validates default/allowlist
 * against the provider's existing available catalogue plus the selected rows, verifies the draft
 * key, and commits the credential and selected models in one transaction. No provider row is created.
 */
export const llmPlatformCredentialSetupInputSchema = z
  .object({
    providerId: z.string().trim().min(1),
    credential: llmPlatformProviderSetupCredentialInputSchema,
    models: z.array(llmPlatformSetupModelInputSchema).min(1).max(LLM_MODEL_IMPORT_MAX),
    verification: llmSetupVerificationModeSchema.default("required"),
  })
  .strict()
  .superRefine(uniquePlatformSetupModels("duplicate modelId in one credential setup"));
export type LlmPlatformCredentialSetupInput = z.infer<typeof llmPlatformCredentialSetupInputSchema>;

export const llmPlatformCredentialSetupSchema = z.object({
  credential: llmCredentialDtoSchema,
  models: z.array(llmModelDtoSchema),
});
export type LlmPlatformCredentialSetup = z.infer<typeof llmPlatformCredentialSetupSchema>;

export const llmModelAvailabilityInputSchema = z
  .object({
    available: z.boolean(),
  })
  .strict();
export type LlmModelAvailabilityInput = z.infer<typeof llmModelAvailabilityInputSchema>;

/**
 * Durable model-refresh attempt (D-044). A refresh POST accepts an attempt; the GET beside it
 * exposes the same attempt state so a client that missed the accepted response (5xx/timeout) can
 * reconcile instead of guessing. `retryable` is true when the attempt failed or the queue is
 * unavailable; the client stops polling on any terminal state rather than spinning.
 *
 * Deliberate breaking contract change (D-044): this attempt schema replaces the old immediate
 * `{fetched, markedUnavailable, models}` refresh response. A stale SPA build that still parses the
 * old shape will fail its refresh click once and reload; a dual response shape would hide the
 * async truth and is not served.
 */
export const LLM_MODEL_REFRESH_STATUSES = ["queued", "running", "succeeded", "failed"] as const;
export const llmModelRefreshStatusSchema = z.enum(LLM_MODEL_REFRESH_STATUSES);
export type LlmModelRefreshStatus = z.infer<typeof llmModelRefreshStatusSchema>;

export const llmModelRefreshAttemptSchema = z.object({
  providerId: z.string(),
  credentialId: z.string().nullable(),
  status: llmModelRefreshStatusSchema,
  retryable: z.boolean(),
  fetched: z.number().int().nonnegative().nullable(),
  markedUnavailable: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type LlmModelRefreshAttempt = z.infer<typeof llmModelRefreshAttemptSchema>;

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
 * Merge semantics (PATCH-like, used by the policy setters):
 *
 * - omitted field → keeps the stored value; explicit `null` → clears; a supplied array/scalar replaces;
 * - nested limits objects (`limitDefaults`, `hardCaps`, `userDefaults`) merge **field-by-field**: an
 *   omitted cap dimension keeps the stored value, an explicit `null` dimension clears it, a supplied
 *   number replaces it (so `{limitDefaults:{monthlyTokens:5}}` never drops the stored `runTokens`).
 *
 * This way a partial update (e.g. changing `hardCaps`) never wipes `allowedModels`/`defaultModel`/
 * credential routing or sibling caps.
 */
export const llmPlatformPolicyInputSchema = z
  .object({
    defaultModel: llmModelRefSchema.nullable().optional(),
    defaultCredentialId: z.string().nullable().optional(),
    allowedModels: z.array(llmModelRefSchema).nullable().optional(),
    allowedProviders: z.array(z.string()).nullable().optional(),
    limitDefaults: llmLimitsSchema.optional(),
    hardCaps: llmLimitsSchema.optional(),
    userDefaults: llmLimitsSchema.optional(),
    alertThresholds: llmAlertThresholdsSchema.nullable().optional(),
  })
  .strict();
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

/**
 * Merge semantics (see platform policy input): omitted fields keep the stored value, explicit `null`
 * clears, supplied arrays/scalars replace. `limits` merges field-by-field; `userLimits` merges
 * per user and field-by-field within a user (`null` as a user's value removes that user's cap entry).
 */
export const llmPlatformOrgPolicyInputSchema = z
  .object({
    enabled: z.boolean().optional(),
    fundingOverride: llmFundingSchema.nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    allowedModels: z.array(llmModelRefSchema).nullable().optional(),
    allowedProviders: z.array(z.string()).nullable().optional(),
    limits: llmLimitsSchema.optional(),
    userLimits: z.record(z.string(), llmLimitsSchema.nullable()).optional(),
    credentialIds: z.array(z.string()).nullable().optional(),
    trialEnd: z.string().datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().max(400).nullable().optional(),
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
    alertThresholds: llmAlertThresholdsSchema.nullable().optional(),
  })
  .strict();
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

/**
 * Org policy PATCH body. **Strict**: platform-only governance fields (`hardCaps`, `fundingOverride`,
 * `trialEnd`, `credentialIds`, `enabled`, `trial`, `expiresAt`, `reason`, `funding`, `status`) are
 * not part of this shape, so sending one is a 400 `VALIDATION_ERROR` instead of a silent strip.
 *
 * Merge semantics: omitted fields keep the stored value; explicit `null` clears; supplied arrays
 * replace. Nested maps merge:
 * - `limits` / `userDefaults` — field-by-field caps (omitted dimension keeps, `null` clears);
 * - `defaultCredentialPerProvider` — per provider (`null` removes that provider's default);
 * - `agentTypeOverrides` / `channelOverrides` — per scope key and field-by-field within it; `null`
 *   as a scope entry removes that override; a supplied `limits` merges caps field-by-field.
 */
export const llmOrgPolicyInputSchema = z
  .object({
    defaultModel: llmModelRefSchema.nullable().optional(),
    allowedModels: z.array(llmModelRefSchema).nullable().optional(),
    limits: llmLimitsSchema.optional(),
    defaultCredentialId: z.string().nullable().optional(),
    defaultCredentialPerProvider: z.record(z.string(), z.string().nullable()).optional(),
    userDefaults: llmLimitsSchema.optional(),
    agentTypeOverrides: llmScopedPolicyPatchMapSchema.optional(),
    channelOverrides: llmScopedPolicyPatchMapSchema.optional(),
    allowPlatformFallback: z.boolean().optional(),
    alertThresholds: llmAlertThresholdsSchema.nullable().optional(),
  })
  .strict();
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

/**
 * Per-member policy PATCH/PUT body. **Strict**: platform governance fields are rejected (400), not
 * stripped. Merge semantics: omitted keeps, `null` clears, `limits` merges field-by-field.
 */
export const llmOrgMemberPolicyInputSchema = z
  .object({
    limits: llmLimitsSchema.optional(),
    allowedModels: z.array(llmModelRefSchema).nullable().optional(),
    defaultModel: llmModelRefSchema.nullable().optional(),
    defaultCredentialId: z.string().nullable().optional(),
  })
  .strict();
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
  /**
   * The credential that paid for the attempt. **Org-facing views redact platform-funded rows to
   * `null`** (RFC §6.4: a tenant never sees a platform credential id); BYOK rows keep the org's
   * own credential id, and platform usage keeps the real id.
   */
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

/**
 * Usage filter fields shared by the org and platform usage queries. `from`/`to` without `period`
 * is an instant range across months; `period` restricts to one UTC month. Usage rows page newest
 * first (`createdAt DESC, id DESC`) through the standard `limit`/`cursor` fields.
 */
const llmUsageFilterFields = {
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
};

export const LLM_USAGE_DEFAULT_LIMIT = 50;
export const LLM_USAGE_MAX_LIMIT = 200;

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
  /**
   * Per-credential → per-user → per-org aggregation (RFC §6.3). In org-facing views, platform-
   * funded buckets are collapsed under the opaque key `"platform"` so no platform credential id is
   * exposed; BYOK buckets keep the org's own credential id and `null` is unattributed. Platform
   * usage keeps the real credential ids.
   */
  byCredential: z.array(llmUsageBucketSchema),
  byUser: z.array(llmUsageBucketSchema),
  byModel: z.array(llmUsageBucketSchema),
  byFunding: z.array(llmUsageBucketSchema),
});
export type LlmUsageSummaryDto = z.infer<typeof llmUsageSummaryDtoSchema>;

// ---------------------------------------------------------------------------
// HTTP surface — request shapes, list envelopes and route tables (RFC §11)
// ---------------------------------------------------------------------------

/**
 * Org-facing list envelopes. Providers/credentials/models are bounded org catalogues (unpaginated
 * by the domain service); usage is a cursor page (`llmUsagePageSchema`) whose summary is complete.
 */
export const llmProviderListDtoSchema = z.object({
  providers: z.array(llmProviderDtoSchema),
});
export type LlmProviderListDto = z.infer<typeof llmProviderListDtoSchema>;

export const llmCredentialListDtoSchema = z.object({
  credentials: z.array(llmCredentialDtoSchema),
});
export type LlmCredentialListDto = z.infer<typeof llmCredentialListDtoSchema>;

export const llmModelListDtoSchema = z.object({
  models: z.array(llmModelDtoSchema),
});
export type LlmModelListDto = z.infer<typeof llmModelListDtoSchema>;

/** A member policy read: `null` means no per-user policy row exists yet (org defaults apply). */
export const llmOrgMemberPolicyEnvelopeSchema = z.object({
  policy: llmOrgMemberPolicyDtoSchema.nullable(),
});
export type LlmOrgMemberPolicyEnvelope = z.infer<typeof llmOrgMemberPolicyEnvelopeSchema>;

/** A platform per-org override read: `null` means no override exists (platform defaults apply). */
export const llmPlatformOrgPolicyEnvelopeSchema = z.object({
  policy: llmPlatformOrgPolicyDtoSchema.nullable(),
});
export type LlmPlatformOrgPolicyEnvelope = z.infer<typeof llmPlatformOrgPolicyEnvelopeSchema>;

/** Lifecycle action body: an optional human reason recorded on the audit row and governance block. */
export const llmCredentialReasonInputSchema = z
  .object({
    reason: z.string().trim().max(400).nullable().optional(),
  })
  .strict();
export type LlmCredentialReasonInput = z.infer<typeof llmCredentialReasonInputSchema>;

/** Platform enable/disable action (revoke is its own irreversible route). */
export const llmCredentialStatusActionSchema = z
  .object({
    status: z.enum(["active", "disabled"]),
    reason: z.string().trim().max(400).nullable().optional(),
  })
  .strict();
export type LlmCredentialStatusAction = z.infer<typeof llmCredentialStatusActionSchema>;

/**
 * Platform credential governance fields (funding/trial/expiry/reason). Derived from the service
 * input with `status` omitted and made strict, so one route owns the status transition and a caller
 * cannot smuggle `status` through governance (or add an unknown field) — both are 400s.
 */
export const llmPlatformCredentialGovernanceInputSchema = llmCredentialGovernanceInputSchema
  .omit({ status: true })
  .strict();
export type LlmPlatformCredentialGovernanceInput = z.infer<
  typeof llmPlatformCredentialGovernanceInputSchema
>;

/**
 * Model availability toggle by body, not path: a model id may contain slashes (OpenRouter
 * `openai/gpt-4o`), so it cannot be a URL segment.
 */
export const llmModelAvailabilityPatchSchema = z
  .object({
    providerId: z.string().trim().min(1),
    modelId: z.string().trim().min(1).max(200),
    available: z.boolean(),
  })
  .strict();
export type LlmModelAvailabilityPatch = z.infer<typeof llmModelAvailabilityPatchSchema>;

export const llmModelListQuerySchema = z.object({
  providerId: z.string().trim().min(1).optional(),
});
export type LlmModelListQuery = z.infer<typeof llmModelListQuerySchema>;

/** Effective-policy / composer-eligibility scope query (a narrower preview scope, never a wider one). */
export const llmPolicyScopeQuerySchema = z.object({
  userId: z.string().trim().min(1).optional(),
  agentType: z.string().trim().min(1).optional(),
  channel: z.string().trim().min(1).optional(),
});
export type LlmPolicyScopeQuery = z.infer<typeof llmPolicyScopeQuerySchema>;

/** Usage scope: `own` is the acting user's rows only; `org` is the org-wide view. */
export const LLM_USAGE_SCOPES = ["org", "own"] as const;
export const llmUsageScopeSchema = z.enum(LLM_USAGE_SCOPES);
export type LlmUsageScope = z.infer<typeof llmUsageScopeSchema>;

/**
 * Org usage query (paths `/api/integrations/:orgId/llm/usage`): `scope` defaults to `own`; `org`
 * requires a management permission. `credentialId` may only name one of the org's own BYOK
 * credentials (a platform credential id is refused, not an oracle). `limit` defaults to 50 and
 * caps at 200; `cursor` is the opaque keyset position.
 */
export const llmOrgUsageQuerySchema = z.strictObject({
  scope: llmUsageScopeSchema.optional(),
  ...llmUsageFilterFields,
  ...pageQueryFields({ defaultLimit: LLM_USAGE_DEFAULT_LIMIT, maxLimit: LLM_USAGE_MAX_LIMIT }),
});
export type LlmOrgUsageQuery = z.infer<typeof llmOrgUsageQuerySchema>;

/**
 * Platform usage query (path `/api/platform/llm/usage`): per-org (the platform console names the
 * org); `orgId` is required and must resolve to a known non-deleted org. Same cursor fields.
 */
export const llmPlatformUsageQuerySchema = z.strictObject({
  orgId: z.string().trim().min(1),
  ...llmUsageFilterFields,
  ...pageQueryFields({ defaultLimit: LLM_USAGE_DEFAULT_LIMIT, maxLimit: LLM_USAGE_MAX_LIMIT }),
});
export type LlmPlatformUsageQuery = z.infer<typeof llmPlatformUsageQuerySchema>;

/**
 * One usage cursor page: `items` newest-first (`createdAt DESC, id DESC`) and `nextCursor` from the
 * shared keyset codec, plus the **complete** filtered `summary` (never truncated to the page).
 */
export const llmUsagePageSchema = z.strictObject({
  items: z.array(llmUsageRowDtoSchema),
  nextCursor: z.string().nullable(),
  summary: llmUsageSummaryDtoSchema,
});
export type LlmUsagePage = z.infer<typeof llmUsagePageSchema>;

type LlmRouteDescriptor = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  response: z.ZodTypeAny;
  query?: z.ZodTypeAny;
};

/**
 * Org-facing LLM API, mounted under `/api/integrations` (`/:orgId/llm/...`).
 *
 * Paths are the single source of truth for the client. `:orgId` is the org's **public store slug**
 * (the same segment the legacy integrations routes take, e.g. `acme`); the server resolves it to
 * the org id through the tenant settings service and `platform` maps to the platform org. There is
 * no raw-org-id fallback in production. Every handler joins the resolved org with `assertActingOrg`.
 * Credentials/providers/models require `integrations:manage`; policy/limits require an agent-policy
 * permission; usage has an `own` scope any authenticated member may read for themselves, and org
 * usage redacts platform credential ids. Org-facing responses also project platform internals:
 * platform provider rows report `baseUrl:null`, `capabilities:{}` and `createdBy:null`, and the
 * endpoint-test result reports `baseUrl:null` for a platform provider (see the DTO comments above).
 */
export const llmOrgRouteTable = {
  providers: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/providers",
    response: llmProviderListDtoSchema,
  },
  createProvider: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/providers",
    response: llmProviderDtoSchema,
  },
  updateProvider: {
    method: "PATCH",
    path: "/api/integrations/:orgId/llm/providers/:providerId",
    response: llmProviderDtoSchema,
  },
  previewProviderModels: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/providers/:providerId/models:preview",
    response: llmProviderTestResultSchema,
  },
  importProviderModels: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/providers/:providerId/models:import",
    response: llmModelListDtoSchema,
  },
  credentials: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/credentials",
    response: llmCredentialListDtoSchema,
  },
  credential: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId",
    response: llmCredentialDtoSchema,
  },
  createCredential: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials",
    response: llmCredentialDtoSchema,
  },
  updateCredential: {
    method: "PATCH",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId",
    response: llmCredentialDtoSchema,
  },
  rotateCredential: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/rotate",
    response: llmCredentialDtoSchema,
  },
  disableCredential: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/disable",
    response: llmCredentialDtoSchema,
  },
  enableCredential: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/enable",
    response: llmCredentialDtoSchema,
  },
  revokeCredential: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/revoke",
    response: llmCredentialDtoSchema,
  },
  testCredential: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/test",
    response: llmProviderTestResultSchema,
  },
  refreshCredentialModels: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/models:refresh",
    response: llmModelRefreshAttemptSchema,
  },
  refreshCredentialModelsStatus: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/credentials/:credentialId/models:refresh",
    response: llmModelRefreshAttemptSchema,
  },
  models: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/models",
    query: llmModelListQuerySchema,
    response: llmModelListDtoSchema,
  },
  addModel: {
    method: "POST",
    path: "/api/integrations/:orgId/llm/models",
    response: llmModelDtoSchema,
  },
  setModelAvailability: {
    method: "PATCH",
    path: "/api/integrations/:orgId/llm/models/availability",
    response: llmModelDtoSchema,
  },
  policy: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/policy",
    response: llmOrgPolicyDtoSchema,
  },
  updatePolicy: {
    method: "PATCH",
    path: "/api/integrations/:orgId/llm/policy",
    response: llmOrgPolicyDtoSchema,
  },
  memberPolicy: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/members/:userId/policy",
    response: llmOrgMemberPolicyEnvelopeSchema,
  },
  setMemberPolicy: {
    method: "PUT",
    path: "/api/integrations/:orgId/llm/members/:userId/policy",
    response: llmOrgMemberPolicyDtoSchema,
  },
  effectivePolicy: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/effective-policy",
    query: llmPolicyScopeQuerySchema,
    response: llmEffectivePolicyDtoSchema,
  },
  composerEligibility: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/composer-eligibility",
    query: llmPolicyScopeQuerySchema,
    response: llmComposerEligibilityDtoSchema,
  },
  usage: {
    method: "GET",
    path: "/api/integrations/:orgId/llm/usage",
    query: llmOrgUsageQuerySchema,
    response: llmUsagePageSchema,
  },
} as const satisfies Record<string, LlmRouteDescriptor>;

/**
 * Platform LLM API, mounted under `/api/platform/llm`.
 *
 * Every route is guarded by `requirePlatformOperator` + `platform:llm_manage` (platform-only; no
 * org role may hold it). Provider CRUD is list/create/update — a provider is retired by disabling
 * it (`status: "disabled"`), never deleted, so credential/model history stays attributable.
 * `:orgId` segments and the usage `orgId` are **org ids** (not slugs) and must resolve to a
 * selectable org in the tenant directory — known, `status:"active"`, `provisioningState:"ready"`,
 * not excluded, not the platform org; anything else (unknown/deleted/suspended/offboarding/
 * not-ready/excluded/platform) is a 404 with no write and no audit row. Usage rows keep full
 * fidelity (real credential ids) here.
 */
export const llmPlatformRouteTable = {
  providers: {
    method: "GET",
    path: "/api/platform/llm/providers",
    response: llmProviderListDtoSchema,
  },
  createProvider: {
    method: "POST",
    path: "/api/platform/llm/providers",
    response: llmProviderDtoSchema,
  },
  updateProvider: {
    method: "PATCH",
    path: "/api/platform/llm/providers/:providerId",
    response: llmProviderDtoSchema,
  },
  previewProviderSetup: {
    method: "POST",
    path: "/api/platform/llm/provider-setups:preview",
    response: llmPlatformProviderSetupPreviewSchema,
  },
  createProviderSetup: {
    method: "POST",
    path: "/api/platform/llm/provider-setups",
    response: llmPlatformProviderSetupSchema,
  },
  createCredentialSetup: {
    method: "POST",
    path: "/api/platform/llm/credential-setups",
    response: llmPlatformCredentialSetupSchema,
  },
  credentials: {
    method: "GET",
    path: "/api/platform/llm/credentials",
    response: llmCredentialListDtoSchema,
  },
  credential: {
    method: "GET",
    path: "/api/platform/llm/credentials/:credentialId",
    response: llmCredentialDtoSchema,
  },
  createCredential: {
    method: "POST",
    path: "/api/platform/llm/credentials",
    response: llmCredentialDtoSchema,
  },
  updateCredential: {
    method: "PATCH",
    path: "/api/platform/llm/credentials/:credentialId",
    response: llmCredentialDtoSchema,
  },
  updateCredentialGovernance: {
    method: "PATCH",
    path: "/api/platform/llm/credentials/:credentialId/governance",
    response: llmCredentialDtoSchema,
  },
  setCredentialStatus: {
    method: "POST",
    path: "/api/platform/llm/credentials/:credentialId/status",
    response: llmCredentialDtoSchema,
  },
  rotateCredential: {
    method: "POST",
    path: "/api/platform/llm/credentials/:credentialId/rotate",
    response: llmCredentialDtoSchema,
  },
  revokeCredential: {
    method: "POST",
    path: "/api/platform/llm/credentials/:credentialId/revoke",
    response: llmCredentialDtoSchema,
  },
  testCredential: {
    method: "POST",
    path: "/api/platform/llm/credentials/:credentialId/test",
    response: llmProviderTestResultSchema,
  },
  refreshCredentialModels: {
    method: "POST",
    path: "/api/platform/llm/credentials/:credentialId/models:refresh",
    response: llmModelRefreshAttemptSchema,
  },
  refreshCredentialModelsStatus: {
    method: "GET",
    path: "/api/platform/llm/credentials/:credentialId/models:refresh",
    response: llmModelRefreshAttemptSchema,
  },
  models: {
    method: "GET",
    path: "/api/platform/llm/models",
    query: llmModelListQuerySchema,
    response: llmModelListDtoSchema,
  },
  addModel: {
    method: "POST",
    path: "/api/platform/llm/models",
    response: llmModelDtoSchema,
  },
  setModelAvailability: {
    method: "PATCH",
    path: "/api/platform/llm/models/availability",
    response: llmModelDtoSchema,
  },
  policy: {
    method: "GET",
    path: "/api/platform/llm/policy",
    response: llmPlatformPolicyDtoSchema,
  },
  updatePolicy: {
    method: "PUT",
    path: "/api/platform/llm/policy",
    response: llmPlatformPolicyDtoSchema,
  },
  orgPolicy: {
    method: "GET",
    path: "/api/platform/llm/orgs/:orgId/policy",
    response: llmPlatformOrgPolicyEnvelopeSchema,
  },
  setOrgPolicy: {
    method: "PUT",
    path: "/api/platform/llm/orgs/:orgId/policy",
    response: llmPlatformOrgPolicyDtoSchema,
  },
  deleteOrgPolicy: {
    method: "DELETE",
    path: "/api/platform/llm/orgs/:orgId/policy",
    response: apiDeletedSchema,
  },
  orgEffectivePolicy: {
    method: "GET",
    path: "/api/platform/llm/orgs/:orgId/effective-policy",
    query: llmPolicyScopeQuerySchema,
    response: llmEffectivePolicyDtoSchema,
  },
  usage: {
    method: "GET",
    path: "/api/platform/llm/usage",
    query: llmPlatformUsageQuerySchema,
    response: llmUsagePageSchema,
  },
} as const satisfies Record<string, LlmRouteDescriptor>;

/**
 * Fill an LLM route path's parameters, encoding each. Replaces hand-built path literals so a
 * rename on the table cannot drift from the client (same helper shape as `schedulePath`). A path
 * segment that is not a `:param` (e.g. `models:refresh`) is left untouched.
 */
export function llmPath(route: { path: string }, params: Record<string, string> = {}): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}
