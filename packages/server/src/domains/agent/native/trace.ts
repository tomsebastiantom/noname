import { noteSwallowed } from "../../../platform/swallowed";
import {
  createChildSpanContext,
  type TokenUsageInput,
  type TraceContext,
  type TraceSpanHandle,
  type TraceStore,
} from "../../traces";
import type { AgentLoopTracer, LoopSpan, LoopSpanEnd, TokenUsage } from "./types";

/**
 * AR-C1 tracing through the E1 `TraceStore` (synthesis C-5/C-7, E1 checklist).
 *
 * Run → step (iteration) → model_attempt / tool_call spans, with real start/end times captured by
 * the E1 handles. Every operation is wrapped: a trace-store failure is reported through
 * `noteSwallowed` and can never replace the run result. No second trace schema exists.
 */
function usageInput(usage: TokenUsage): TokenUsageInput {
  return {
    input: usage.input,
    output: usage.output,
    total: usage.total,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    reasoning: usage.reasoning,
    costMicros: usage.costMicros,
    costUnknown: usage.costUnknown,
    raw: usage.raw,
  };
}

function safeHandle(fn: () => TraceSpanHandle | undefined, where: string): LoopSpan | undefined {
  try {
    const handle = fn();
    if (!handle) return undefined;
    return {
      async end(input?: LoopSpanEnd): Promise<void> {
        try {
          const patch = input
            ? {
                ...(input.status ? { status: input.status } : {}),
                ...(input.usage ? { usage: usageInput(input.usage) } : {}),
                ...(input.finishReason !== undefined ? { finishReason: input.finishReason } : {}),
                ...(input.stopReason !== undefined ? { stopReason: input.stopReason } : {}),
                ...(input.args !== undefined ? { args: input.args } : {}),
                ...(input.result !== undefined ? { result: input.result } : {}),
                ...(input.error !== undefined ? { error: input.error } : {}),
                ...(input.grantId !== undefined ? { grantId: input.grantId } : {}),
                ...(input.idempotencyKey !== undefined
                  ? { idempotencyKey: input.idempotencyKey }
                  : {}),
                ...(input.metadata ? { metadata: input.metadata } : {}),
              }
            : {};
          await handle.end(patch);
        } catch (cause) {
          noteSwallowed(where, cause);
        }
      },
    };
  } catch (cause) {
    noteSwallowed(where, cause);
    return undefined;
  }
}

export interface NativeLoopTracerOptions {
  store: TraceStore;
  context: TraceContext;
  agentType?: string | null;
  registeredAgentId?: string | null;
}

export function createNativeLoopTracer(options: NativeLoopTracerOptions): AgentLoopTracer {
  let runContext = options.context;
  let stepContext: TraceContext | undefined;

  return {
    startRun(input) {
      try {
        runContext = options.context;
        return safeHandle(
          () =>
            options.store.startSpan({
              orgId: input.orgId,
              context: runContext,
              kind: "run",
              name: "agent",
              ...(input.agentType ? { agentType: input.agentType } : {}),
              ...(input.registeredAgentId ? { registeredAgentId: input.registeredAgentId } : {}),
              ...(input.promptHash ? { promptHash: input.promptHash } : {}),
            }),
          "agent.native.trace#run-start",
        );
      } catch (cause) {
        noteSwallowed("agent.native.trace#run-start", cause);
        return undefined;
      }
    },
    startStep(input) {
      stepContext = createChildSpanContext(runContext);
      return safeHandle(
        () =>
          options.store.startSpan({
            orgId: input.orgId,
            context: stepContext as TraceContext,
            kind: "step",
            name: "iteration",
            ...(options.agentType ? { agentType: options.agentType } : {}),
            ...(options.registeredAgentId ? { registeredAgentId: options.registeredAgentId } : {}),
            ...(input.promptHash ? { promptHash: input.promptHash } : {}),
          }),
        "agent.native.trace#step-start",
      );
    },
    startModelAttempt(input) {
      const parent = stepContext ?? runContext;
      const context = createChildSpanContext(parent);
      return safeHandle(
        () =>
          options.store.startSpan({
            orgId: input.orgId,
            context,
            kind: "model_attempt",
            name: "model_attempt",
            provider: input.provider,
            model: input.model,
            attempt: input.attempt,
            maxAttempts: input.maxAttempts,
            ...(options.agentType ? { agentType: options.agentType } : {}),
            ...(options.registeredAgentId ? { registeredAgentId: options.registeredAgentId } : {}),
            ...(input.promptHash ? { promptHash: input.promptHash } : {}),
          }),
        "agent.native.trace#model-attempt-start",
      );
    },
    startToolCall(input) {
      const parent = stepContext ?? runContext;
      const context = createChildSpanContext(parent);
      return safeHandle(
        () =>
          options.store.startSpan({
            orgId: input.orgId,
            context,
            kind: "tool_call",
            name: "tool_call",
            toolName: input.toolName,
            toolCallId: input.toolCallId,
            ...(input.capabilityName ? { capabilityId: input.capabilityName } : {}),
            ...(options.agentType ? { agentType: options.agentType } : {}),
            ...(options.registeredAgentId ? { registeredAgentId: options.registeredAgentId } : {}),
          }),
        "agent.native.trace#tool-call-start",
      );
    },
  };
}
