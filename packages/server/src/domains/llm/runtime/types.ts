import type { LlmFunding, LlmModelRef, LlmProviderKind, LlmScope } from "@noname/contracts";
import type { LlmError } from "../errors";

/**
 * Model-call vocabulary (moved from `agent/native/types.ts` in the LLM RFC, plan v3).
 *
 * `llm` owns "a model call": the structured model reference, canonical transcript types, normalized
 * usage, provider attempts and the gateway/transport contracts. `agent` keeps the loop, tools,
 * approvals and run lifecycle and imports these types. Provider SDKs stay confined to
 * `runtime/adapters/ai-sdk.ts`.
 *
 * A model is addressed as `{ providerId, modelId }`: provider rows (kind + base_url) choose the
 * transport, so no `provider/model` string is parsed anywhere in the runtime.
 */

export type ModelReference = LlmModelRef;
export type ModelProviderKind = LlmProviderKind;

export const TOKEN_USAGE_FIELDS = [
  "input",
  "output",
  "total",
  "cacheRead",
  "cacheWrite",
  "reasoning",
] as const;
export type TokenUsageField = (typeof TOKEN_USAGE_FIELDS)[number];

/**
 * Normalised usage for one provider attempt. A field the provider did not report is `null` and
 * listed in `unknown`; a reported zero is a known zero. Cost is unknown unless a source supplies it
 * (the AI SDK does not price tokens); it is never silently recorded as a real zero spend.
 */
export interface TokenUsage {
  input: number | null;
  output: number | null;
  total: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
  unknown: TokenUsageField[];
  costMicros: number | null;
  costUnknown: boolean;
  raw: unknown;
}

export interface ToolCall {
  toolCallId: string;
  toolName: string;
  args: unknown;
  providerOptions?: Record<string, unknown>;
}

export type CanonicalPart =
  | { type: "text"; text: string; providerOptions?: Record<string, unknown> }
  | { type: "reasoning"; text: string; providerOptions?: Record<string, unknown> }
  | {
      type: "tool_call";
      toolCallId: string;
      toolName: string;
      args: unknown;
      providerOptions?: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      toolCallId: string;
      toolName: string;
      result: unknown;
      error?: { type: string; message: string };
      providerOptions?: Record<string, unknown>;
    };

export type CanonicalRole = "system" | "user" | "assistant" | "tool";

export interface CanonicalMessage {
  role: CanonicalRole;
  content: CanonicalPart[];
  providerOptions?: Record<string, unknown>;
}

/** A model-visible tool description: the capability's name/description/JSON schema, no deps. */
export interface ModelToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * A resolved credential for one provider row. Returned by the credential-resolver port: the gateway
 * never reads env, Vault or policy itself. `providerKind`/`baseUrl` come from the provider row the
 * resolver selected, so the transport is chosen from data, not from a provider-name branch.
 */
export interface ResolvedModelCredential {
  credentialId: string;
  providerId: string;
  providerKind: ModelProviderKind;
  /**
   * The provider row's scope. Carried so the transport can re-apply the SSRF base-URL rule at the
   * model-call boundary (org rows are tenant-configured and must be public https; platform rows are
   * trusted operator config and may be self-hosted http/private).
   */
  providerScope: LlmScope;
  baseUrl: string | null;
  funding: LlmFunding;
  apiKey: string;
}

export interface ModelCredentialResolverInput {
  orgId: string;
  model: ModelReference;
  /** Explicit BYOK credential choice; platform credentials are routed, never named by a caller. */
  credentialId?: string;
  /** Funding path selected by policy; absent lets the resolver pick the default path. */
  funding?: LlmFunding;
  userId?: string;
  agentType?: string;
  channel?: string;
}

/**
 * Typed credential resolution: an ordered list of candidates (primary first, then configured
 * fallbacks) or a typed `LlmError` (vault unconfigured/unavailable, credential revoked/disabled/
 * expired, model not allowed, platform funding disabled, no eligible credential). The gateway
 * throws the typed error as-is; it never turns a resolution failure into an env or mock fallback.
 */
export type ModelCredentialResolution =
  | { ok: true; credentials: readonly ResolvedModelCredential[] }
  | { ok: false; error: LlmError };

export interface ModelCredentialResolver {
  resolve(request: ModelCredentialResolverInput): Promise<ModelCredentialResolution>;
}

/**
 * A fallback model tried after the primary model exhausts retryable attempts. `funding` pins the
 * payer for that fallback: cross-model platform fallback after a BYOK model fails sets
 * `funding: "platform"` so the resolver re-resolves on the platform path (and drops any explicit
 * BYOK credential from the primary attempt).
 */
export interface ModelFallbackReference extends ModelReference {
  funding?: LlmFunding;
}

export interface ModelCallInput {
  orgId: string;
  /** Structured model reference; the gateway validates it against the resolver's answer. */
  model: ModelReference;
  /** Ordered fallback models tried after the primary exhausts retryable attempts. */
  fallbackModels?: readonly ModelFallbackReference[];
  /** Explicit tenant credential choice (BYOK only). */
  credentialId?: string;
  funding?: LlmFunding;
  userId?: string;
  agentType?: string;
  channel?: string;
  messages: readonly CanonicalMessage[];
  tools: readonly ModelToolDescriptor[];
  maxOutputTokens?: number;
  toolChoice?: "auto" | "none";
  providerOptions?: Record<string, Record<string, unknown>>;
  /** Caller cancellation (the run was cancelled), distinct from a timeout. */
  abortSignal?: AbortSignal;
  /** Absolute instant after which no new provider attempt may start. */
  deadlineAt?: number;
  /** Budget accounting for each provider attempt; see `ModelAttemptLifecycle`. */
  lifecycle?: ModelAttemptLifecycle;
}

export interface ModelAttemptContext {
  attempt: number;
  maxAttempts: number;
  providerId: string;
  providerKind: ModelProviderKind;
  modelId: string;
  credentialId: string;
  funding: LlmFunding;
  startedAt: number;
}

export interface ModelAttemptOutcome {
  providerId: string;
  providerKind: ModelProviderKind;
  modelId: string;
  credentialId: string;
  funding: LlmFunding;
  attempt: number;
  status: "ok" | "error";
  /** True once the provider transport was called, even if usage was unknown or the call failed. */
  reachedModel?: boolean;
  usage: TokenUsage;
  finishReason?: string;
  rawFinishReason?: string;
  error?: ModelCallErrorInfo;
  durationMs: number;
}

/**
 * Per-attempt accounting hooks. `beforeAttempt` reserves budget/marks the attempt; throwing stops
 * the call without a provider request. `afterAttempt` consumes actual usage or releases the hold and
 * records the attempt. Both run in the gateway for every attempt, including retries and fallbacks.
 */
export interface ModelAttemptLifecycle {
  beforeAttempt?(context: ModelAttemptContext): Promise<void>;
  afterAttempt?(outcome: ModelAttemptOutcome): Promise<void>;
}

export interface ModelCallErrorInfo {
  type: string;
  message: string;
  status?: number;
  retryable?: boolean;
  cancelled?: boolean;
  timeout?: boolean;
  auth?: boolean;
  quota?: boolean;
  retryAfterMs?: number;
  /** Provider-reported usage that arrived with an error response, if any. */
  usage?: unknown;
  /** False for pre-send/pre-inference failures (connect failure, 4xx/429); true when unclear. */
  reachedModel?: boolean;
}

export interface ModelOutput {
  providerId: string;
  providerKind: ModelProviderKind;
  modelId: string;
  credentialId: string;
  funding: LlmFunding;
  /** Assistant content from the successful attempt (text/reasoning/tool calls). */
  message: CanonicalMessage;
  finishReason: string;
  rawFinishReason?: string;
  usage: TokenUsage;
  /** Every provider attempt, including failed/discarded ones and earlier credentials, in order. */
  attempts: readonly ModelAttemptOutcome[];
  responseId?: string;
  providerMetadata?: Record<string, unknown>;
}

export interface ModelGateway {
  generate(request: ModelCallInput): Promise<ModelOutput>;
}

/** Typed gateway failure. The message never contains credentials or raw provider payloads. */
export class ModelGatewayError extends Error {
  constructor(
    message: string,
    readonly info: ModelCallErrorInfo,
    readonly attempts: readonly ModelAttemptOutcome[],
  ) {
    super(message);
    this.name = "ModelGatewayError";
  }
}

/** A transport-level error the adapter normalises for the gateway's retry classifier. */
export class ModelTransportError extends Error {
  constructor(
    message: string,
    readonly info: ModelCallErrorInfo = { type: "transport_error", message },
  ) {
    super(message);
    this.name = "ModelTransportError";
  }
}

export interface TransportInput {
  providerKind: ModelProviderKind;
  /** Provider row scope; the transport re-validates `baseUrl` against it (review round 2 P0-A). */
  providerScope: LlmScope;
  /** Provider row's base URL; null means the SDK's public default (Anthropic only). */
  baseUrl: string | null;
  modelId: string;
  apiKey: string;
  system: string | undefined;
  messages: readonly CanonicalMessage[];
  tools: readonly ModelToolDescriptor[];
  maxOutputTokens?: number;
  toolChoice?: "auto" | "none";
  providerOptions?: Record<string, Record<string, unknown>>;
  abortSignal?: AbortSignal;
}

export interface TransportOutput {
  /** Assistant content; tool calls are included in `message` as `tool_call` parts. */
  message: CanonicalMessage;
  finishReason: string;
  rawFinishReason?: string;
  /** AI SDK `LanguageModelUsage`-shaped usage (normalised by `normalizeProviderUsage`). */
  usage: unknown;
  responseId?: string;
  providerMetadata?: Record<string, unknown>;
}

export interface ModelTransport {
  generate(request: TransportInput): Promise<TransportOutput>;
}
