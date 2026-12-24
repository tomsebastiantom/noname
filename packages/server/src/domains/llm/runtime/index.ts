/**
 * Public runtime surface of the `llm` domain: the model-call vocabulary, the gateway, the single-step
 * AI SDK transport and usage normalisation. `agent`, `agent-eval` and `composition` import these from
 * `domains/llm` (or `domains/llm/runtime`); nothing outside `llm` reaches into `runtime/adapters`.
 */
export { createAiSdkTransport, runAiSdkStep, toAiSdkPrompt } from "./adapters/ai-sdk";
export {
  aggregateAttemptUsage,
  backoffDelay,
  createModelGateway,
  DEFAULT_RETRY_POLICY,
  isRetryableError,
  isTypedLlmError,
  type ModelGatewayConfig,
  RETRYABLE_STATUSES,
  type RetryPolicy,
  sanitizeModelErrorMessage,
} from "./gateway";
export {
  type CanonicalMessage,
  type CanonicalPart,
  type CanonicalRole,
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
  ModelGatewayError,
  type ModelOutput,
  type ModelProviderKind,
  type ModelReference,
  type ModelToolDescriptor,
  type ModelTransport,
  ModelTransportError,
  type ResolvedModelCredential,
  TOKEN_USAGE_FIELDS,
  type TokenUsage,
  type TokenUsageField,
  type ToolCall,
  type TransportInput,
  type TransportOutput,
} from "./types";
export {
  chargeableTokens,
  emptyUsage,
  normalizeProviderUsage,
  sumUsage,
  unknownUsageFields,
} from "./usage";
