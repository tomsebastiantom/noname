import type { LlmStoragePort, LlmVaultPort } from "./ports";
import { createLlmCredentialResolver } from "./resolver";
import { createLlmSelection } from "./selection";
import { createLlmService } from "./service";

/**
 * Public surface of the `llm` domain (27th domain, Supporting).
 *
 * `llm` owns providers, credentials, models, Vault paths, policy â†’ effective limits/allowlists/
 * defaults, usage, and the model-call runtime (gateway/transport). It is a leaf: it imports only
 * `kernel/*`, `@noname/contracts`, `platform/swallowed` and its own modules â€” never `agent`,
 * `ai-generation`, `run-tree`, `secrets`, `integrations` or `documents` (enforced by
 * `domains/llm/boundary.test.ts`).
 *
 * The composition root builds the Postgres storage and the Vault adapters and passes them in; the
 * domain never constructs an adapter from env. `credentialResolver` is the gateway's port; the
 * gateway itself is composed by the caller so retry mechanics can differ per caller (agent runs use
 * `AGENT_MODEL_*` retry knobs; generation uses one attempt and its own bounded retry).
 */
export interface LlmDomainDeps {
  storage: LlmStoragePort;
  vault: LlmVaultPort;
  /** Vault path prefix (`noname`); the same value the Vault adapter uses. */
  vaultPathPrefix?: string;
  now?: () => Date;
  fetch?: typeof fetch;
  randomId?: () => string;
}

export function createLlmDomain(deps: LlmDomainDeps) {
  const now = deps.now ?? (() => new Date());
  const selection = createLlmSelection({ storage: deps.storage, now });
  const service = createLlmService({
    storage: deps.storage,
    vault: deps.vault,
    selection,
    ...(deps.vaultPathPrefix !== undefined ? { vaultPathPrefix: deps.vaultPathPrefix } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.randomId ? { randomId: deps.randomId } : {}),
  });
  const credentialResolver = createLlmCredentialResolver({ selection, vault: deps.vault });
  return { storage: deps.storage, service, selection, credentialResolver };
}

export type LlmDomain = ReturnType<typeof createLlmDomain>;

export type { LlmErrorCode } from "@noname/contracts";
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
  normalizeProviderBaseUrl,
  PLATFORM_POLICY_ID,
} from "./entity";
export { isLlmError, LLM_ERROR_HTTP_STATUS, LlmError, llmError } from "./errors";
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
  monthlyRemaining,
  resolvePathLimits,
  UNLIMITED_LIMITS,
  withLimits,
} from "./limits";
export {
  type LlmCredentialCandidate,
  type LlmEffectivePolicy,
  type LlmPolicyContext,
  modelRefEquals,
  modelRefsEqual,
  type ResolvedPathPolicy,
  resolveEffectivePolicy,
  resolveOverrideState,
} from "./policy";
export type {
  LlmFetch,
  LlmSecretValue,
  LlmStoragePort,
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmVaultConfig,
  LlmVaultPort,
} from "./ports";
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
  chooseDefault,
  createLlmSelection,
  type LlmRunSelection,
  type LlmRunSelectionInput,
  type LlmScopeInput,
  type LlmSelectionService,
  loadPolicyContext,
  resolveCredentialCandidatesForModel,
  toEffectivePolicyDto,
} from "./selection";
export { createLlmService, type LlmService, type LlmServiceDeps } from "./service";
export { monthlyUsageByScope, tokensFromProviderUsage, usagePeriodOf } from "./usage";
export {
  createLlmVaultFromEnv,
  createMemoryVault,
  createVaultSecretStore,
  credentialVaultPath,
  orgCredentialVaultPath,
  platformCredentialVaultPath,
  vaultConfigFromEnv,
} from "./vault";
