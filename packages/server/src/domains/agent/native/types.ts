/**
 * Native loop vocabulary that stays in `agent`: stop causes, loop span close shape and the loop
 * tracer seam.
 *
 * Model-call vocabulary (structured model reference, canonical transcript, attempt/gateway types,
 * usage) moved to `domains/llm/runtime/types.ts` in the LLM RFC boundary change. This module
 * re-exports those types so loop/agent files keep one import site, and imports the two it uses.
 */
import type { TokenUsage } from "../../llm/runtime/types";

export type {
  CanonicalMessage,
  CanonicalPart,
  CanonicalRole,
  ModelAttemptContext,
  ModelAttemptLifecycle,
  ModelAttemptOutcome,
  ModelCallErrorInfo,
  ModelCallInput,
  ModelCredentialResolution,
  ModelCredentialResolver,
  ModelCredentialResolverInput,
  ModelFallbackReference,
  ModelGateway,
  ModelOutput,
  ModelProviderKind,
  ModelReference,
  ModelToolDescriptor,
  ModelTransport,
  ResolvedModelCredential,
  TokenUsage,
  TokenUsageField,
  ToolCall,
  TransportInput,
  TransportOutput,
} from "../../llm/runtime/types";
export {
  ModelGatewayError,
  ModelTransportError,
  TOKEN_USAGE_FIELDS,
} from "../../llm/runtime/types";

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
