import { createProviderEndpointClient } from "./adapters/provider-client";
import type { LlmStoragePort, LlmVaultPort } from "./ports";
import type { LlmModelRefreshQueuePort } from "./refresh-attempt";
import { createLlmCredentialResolver } from "./resolver";
import { createLlmSelection } from "./selection";
import { createLlmService } from "./service";

/**
 * Public surface of the `llm` domain (27th domain, Supporting).
 *
 * `llm` owns providers, credentials, models, Vault paths, policy -> effective limits/allowlists/
 * defaults, usage, and the model-call runtime (gateway/transport). It is a leaf: it imports only its
 * own modules, `kernel/*`, `@noname/contracts`, `platform/swallowed` and the adapter-only libraries
 * (`drizzle-orm`/`drizzle`, `ai`/`@ai-sdk/*`) - never `agent`, `ai-generation`, `run-tree`,
 * `secrets`, `integrations` or `documents` (enforced by `domains/llm/boundary.test.ts`).
 *
 * Adapter construction: `createLlmDomain` (the domain factory) receives the Postgres storage and the
 * Vault adapter from the composition root and constructs only the provider-endpoint client (with an
 * injectable fetch) for the service port; it never reads env. The exported `createLlmVaultFromEnv` /
 * `createPostgresLlmSeedStore` helpers are for the composition root / seed CLI, not the factory.
 * `credentialResolver` is the gateway's port; the gateway itself is composed by the caller so retry
 * mechanics can differ per caller (agent runs use `AGENT_MODEL_*` retry knobs; generation uses one
 * attempt and its own bounded retry).
 */
export interface LlmDomainDeps {
  storage: LlmStoragePort;
  vault: LlmVaultPort;
  /** Vault path prefix (`noname`); the same value the Vault adapter uses. */
  vaultPathPrefix?: string;
  now?: () => Date;
  /** Injectable fetch for the provider-endpoint client (endpoint test / model listing). */
  fetch?: typeof fetch;
  randomId?: () => string;
  /** Durable model-refresh queue; when absent, refresh requests fail typed as unavailable. */
  refreshQueue?: LlmModelRefreshQueuePort;
}

export function createLlmDomain(deps: LlmDomainDeps) {
  const now = deps.now ?? (() => new Date());
  const endpoint = createProviderEndpointClient({
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  const selection = createLlmSelection({ storage: deps.storage, now });
  const service = createLlmService({
    storage: deps.storage,
    vault: deps.vault,
    endpoint,
    ...(deps.refreshQueue ? { refreshQueue: deps.refreshQueue } : {}),
    selection,
    ...(deps.vaultPathPrefix !== undefined ? { vaultPathPrefix: deps.vaultPathPrefix } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.randomId ? { randomId: deps.randomId } : {}),
  });
  const credentialResolver = createLlmCredentialResolver({ selection, vault: deps.vault });
  return { storage: deps.storage, service, selection, credentialResolver, endpoint };
}

export type LlmDomain = ReturnType<typeof createLlmDomain>;

export {
  LLM_CHANNELS,
  type LlmChannel,
  type LlmErrorCode,
  type LlmFunding,
} from "@noname/contracts";
export {
  createProviderEndpointClient,
  listProviderModels,
  type ProviderEndpointInput,
  type ProviderFetch,
  verifyProviderCredential,
} from "./adapters/provider-client";
export {
  createLlmVaultFromEnv,
  createVaultSecretStore,
  type VaultSecretStoreOptions,
  vaultConfigFromEnv,
} from "./adapters/vault";
export type {
  LlmCredentialRecord,
  LlmModelRecord,
  LlmProviderRecord,
  LlmUsageRecord,
  OrgMemberPolicyRecord,
  OrgPolicyRecord,
  PlatformOrgPolicyRecord,
  PlatformPolicyRecord,
} from "./entity";
export {
  credentialStateError,
  EMPTY_PLATFORM_POLICY,
  emptyOrgPolicy,
  last4Of,
  PLATFORM_POLICY_ID,
} from "./entity";
export {
  isLlmError,
  LLM_ERROR_HTTP_STATUS,
  LlmError,
  LlmUsageAccountingError,
  llmError,
} from "./errors";
export {
  assertLimitAdmission,
  evaluateAlertThresholds,
  evaluateLimitAdmission,
  type LlmLimitAdmission,
  type LlmLimitScope,
  type LlmLimitViolation,
  type LlmMonthlyUsage,
  type LlmPathLimits,
  minLimits,
  minRunTokenCeiling,
  monthlyRemaining,
  resolvePathLimits,
  runTokenCeilingOf,
  UNLIMITED_LIMITS,
  withLimits,
} from "./limits";
export {
  activeFundingPath,
  activePathLimits,
  type LlmActivePathLimits,
  type LlmCredentialCandidate,
  type LlmEffectivePolicy,
  type LlmModelFallback,
  type LlmPolicyContext,
  modelRefEquals,
  modelRefsEqual,
  platformFallbackModels,
  type ResolvedPathPolicy,
  resolveEffectivePolicy,
  resolveOverrideState,
} from "./policy";
export type {
  LlmCredentialFilter,
  LlmFetch,
  LlmProviderEndpointPort,
  LlmSecretValue,
  LlmStoragePort,
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmVaultConfig,
  LlmVaultPort,
  ProviderModelListing,
} from "./ports";
export {
  assertProviderBaseUrlAllowed,
  normalizeProviderBaseUrl,
  orgProviderHostViolation,
} from "./provider-url";
export {
  type ProviderVerificationProfile,
  resolveProviderVerificationProfile,
  validateProviderCapabilities,
  validateVerificationOverride,
  verificationUrl,
} from "./provider-verification";
export {
  acceptedAttempt,
  attemptFromJobSnapshot,
  LLM_REFRESH_JOB_NAME,
  type LlmModelRefreshApplyResult,
  type LlmModelRefreshJobInput,
  type LlmModelRefreshJobResult,
  type LlmModelRefreshQueuePort,
  type LlmRefreshAuditEvent,
  type LlmRefreshAuditSink,
  type LlmRefreshJobSnapshot,
  llmRefreshJobId,
} from "./refresh-attempt";
export { type LlmRefreshLogSink, processLlmRefreshJob } from "./refresh-job";
export { createLlmCredentialResolver } from "./resolver";
export {
  aggregateAttemptUsage,
  backoffDelay,
  type CanonicalMessage,
  type CanonicalPart,
  type CanonicalRole,
  chargeableTokens,
  createAiSdkTransport,
  createModelGateway,
  DEFAULT_RETRY_POLICY,
  emptyUsage,
  isRetryableError,
  type ModelAttemptContext,
  type ModelAttemptLifecycle,
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelCallInput,
  type ModelCredentialResolution,
  type ModelCredentialResolver,
  type ModelCredentialResolverInput,
  type ModelFallbackReference,
  type ModelGateway,
  type ModelGatewayConfig,
  ModelGatewayError,
  type ModelOutput,
  type ModelProviderKind,
  type ModelReference,
  type ModelToolDescriptor,
  type ModelTransport,
  ModelTransportError,
  normalizeProviderUsage,
  type ResolvedModelCredential,
  type RetryPolicy,
  sanitizeModelErrorMessage,
  sumUsage,
  TOKEN_USAGE_FIELDS,
  type TokenUsage,
  type TokenUsageField,
  type ToolCall,
  type TransportInput,
  type TransportOutput,
} from "./runtime";
export {
  createPostgresLlmSeedStore,
  type LlmSeedPolicyWrite,
  type LlmSeedStore,
} from "./seed-store";
export {
  chooseDefault,
  createAgentRunSelectionResolver,
  createLlmSelection,
  type LlmAgentRunSelection,
  type LlmAgentRunSelectionInput,
  type LlmAgentRunSelectionResolver,
  type LlmAttemptAdmissionInput,
  type LlmRunSelection,
  type LlmRunSelectionInput,
  type LlmScopeInput,
  type LlmSelectionService,
  loadPolicyContext,
  resolveCredentialCandidatesForModel,
  toEffectivePolicyDto,
} from "./selection";
export { createLlmService, type LlmService, type LlmServiceDeps, type ScopeRef } from "./service";
export {
  assertLlmUsageCursorPosition,
  LLM_USAGE_CURSOR_KIND,
  LLM_USAGE_SORT,
  type LlmUsageCursorPosition,
  type LlmUsageListInput,
  type LlmUsagePageFingerprintInput,
  listUsage,
  listUsagePage,
  llmUsageFingerprint,
  monthlyUsageByScope,
  recordUsage,
  resolveUsagePeriod,
  summarizeUsage,
  tokensFromProviderUsage,
  usageCursorLiteral,
  usagePeriodOf,
} from "./usage";
export { validateDefaultModelForPolicy } from "./validation";
export {
  credentialVaultPath,
  DEFAULT_VAULT_MOUNT,
  DEFAULT_VAULT_PATH_PREFIX,
  orgCredentialVaultPath,
  platformCredentialVaultPath,
} from "./vault-paths";
