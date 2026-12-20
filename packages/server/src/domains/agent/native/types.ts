/**
 * AR-C1 native loop vocabulary.
 *
 * The loop owns its canonical transcript, stop causes, tool-call/result shape and usage. Provider
 * packages (Vercel AI SDK) are confined to `adapters/ai-sdk.ts`; nothing in the loop imports them.
 */

export const AGENT_STOP_CAUSES = [
  "model_finished",
  "max_steps",
  "stop_condition",
  "budget_exhausted",
  "cancelled",
  "approval_required",
  "failed",
  "invalid_output",
] as const;
export type AgentStopCause = (typeof AGENT_STOP_CAUSES)[number];

export const MODEL_PROVIDERS = ["openai", "anthropic"] as const;
export type ModelProviderName = (typeof MODEL_PROVIDERS)[number];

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

/** One model target, resolved before an attempt. `spec` is `provider/model`. */
export interface ModelTarget {
  provider: ModelProviderName;
  model: string;
  spec: string;
}

export interface ModelCallRequest {
  orgId: string;
  /** Requested `provider/model`; the gateway validates it against its allowlist. */
  modelSpec?: string;
  /** Optional fallback targets tried after the primary exhausts retryable attempts. */
  fallbackSpecs?: readonly string[];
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
  provider: ModelProviderName;
  model: string;
  spec: string;
  startedAt: number;
}

export interface ModelAttemptOutcome {
  provider: ModelProviderName;
  model: string;
  spec: string;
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
 * records the attempt. Both run in the gateway for every attempt, including retries.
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

export interface ModelResponse {
  provider: ModelProviderName;
  model: string;
  spec: string;
  /** Assistant content from the successful attempt (text/reasoning/tool calls). */
  message: CanonicalMessage;
  finishReason: string;
  rawFinishReason?: string;
  usage: TokenUsage;
  /** Every provider attempt, including failed/discarded ones, in order. */
  attempts: readonly ModelAttemptOutcome[];
  responseId?: string;
  providerMetadata?: Record<string, unknown>;
}

export interface ModelGateway {
  generate(request: ModelCallRequest): Promise<ModelResponse>;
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

export interface TransportRequest {
  provider: ModelProviderName;
  model: string;
  apiKey: string;
  system: string | undefined;
  messages: readonly CanonicalMessage[];
  tools: readonly ModelToolDescriptor[];
  maxOutputTokens?: number;
  toolChoice?: "auto" | "none";
  providerOptions?: Record<string, Record<string, unknown>>;
  abortSignal?: AbortSignal;
}

export interface TransportResponse {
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
  generate(request: TransportRequest): Promise<TransportResponse>;
}

/** What a loop span close records; the concrete tracer maps this to the E1 trace store. */
export interface LoopSpanEnd {
  status?: "ok" | "error" | "cancelled";
  usage?: TokenUsage;
  finishReason?: string;
  stopReason?: string;
  args?: unknown;
  result?: unknown;
  error?: { type: string; message: string } | string | null;
  grantId?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export interface LoopSpan {
  end(input?: LoopSpanEnd): Promise<void>;
}

/**
 * Trace seam for the pure loop. The production implementation wraps the E1 store and never
 * throws; a missing tracer is a no-op. Trace failure must never replace the run result.
 */
export interface AgentLoopTracer {
  startRun?(input: {
    orgId: string;
    runId: string;
    agentType: string | null;
    registeredAgentId: string | null;
    promptHash?: string;
  }): LoopSpan | undefined;
  startStep?(input: {
    orgId: string;
    runId: string;
    iteration: number;
    step: number;
    promptHash?: string;
  }): LoopSpan | undefined;
  startModelAttempt?(input: {
    orgId: string;
    runId: string;
    iteration: number;
    step: number;
    attempt: number;
    maxAttempts: number;
    provider: string;
    model: string;
    promptHash?: string;
  }): LoopSpan | undefined;
  startToolCall?(input: {
    orgId: string;
    runId: string;
    step: number;
    toolCallId: string;
    toolName: string;
    capabilityName?: string;
    args?: unknown;
  }): LoopSpan | undefined;
}
