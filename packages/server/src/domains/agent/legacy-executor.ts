import type { LlmFunding, LlmModelRef } from "@noname/contracts";
import { DomainError } from "../../kernel/errors/domain-error";
import type { AgentGenerationActor, AIPipeline } from "../ai-generation/ports";
import type { AnalyticsService } from "../analytics/ports";
import { LLM_CHANNELS } from "../llm";
import { AgentRunFatalError, isAgentRunFatalError } from "./run-fatal";
import type { AgentExecutor, AgentToolResult } from "./tools";

function pipelineTaskResult(r: {
  response: unknown;
  model: string;
  tokens: number;
}): AgentToolResult {
  return {
    output: r.response as Record<string, unknown>,
    model: r.model,
    tokens: r.tokens,
  };
}

function readModelRef(value: unknown): LlmModelRef | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.providerId !== "string" || !record.providerId.trim()) return null;
  if (typeof record.modelId !== "string" || !record.modelId.trim()) return null;
  return { providerId: record.providerId.trim(), modelId: record.modelId.trim() };
}

function readFunding(value: unknown): LlmFunding | null {
  return value === "platform" || value === "tenant" ? value : null;
}

/**
 * The run context the worker pinned on the executor input (LLM RFC §6.3/§6.4): the starter user,
 * agent type, run/task id, resolved model/credential/funding and the run-token ceiling. Legacy direct
 * generation task types (`generate_layout`, `generate_content`, `generate_aggregate_type`) used to
 * call the AI pipeline with no actor, leaving `llm_usage` unattributed and the per-user cap bypassed
 * (review round 1 P1-4). The actor is resolved under the SAME `worker` channel the worker preflight
 * used, so preflight and call share one allowlist/limit scope.
 */
function runActorFromInput(input: Record<string, unknown>): AgentGenerationActor {
  const userId =
    typeof input.onBehalfOf === "string" && input.onBehalfOf.trim()
      ? input.onBehalfOf.trim()
      : null;
  const taskId =
    typeof input.taskId === "string" && input.taskId.trim() ? input.taskId.trim() : null;
  const agentType =
    typeof input.agentType === "string" && input.agentType.trim() ? input.agentType.trim() : null;
  const model = readModelRef(input.model);
  const credentialId =
    typeof input.credentialId === "string" && input.credentialId.trim()
      ? input.credentialId.trim()
      : null;
  const funding = readFunding(input.funding);
  return {
    channel: LLM_CHANNELS.worker,
    ...(userId ? { userId } : {}),
    ...(taskId ? { runId: taskId, taskId } : {}),
    ...(agentType ? { agentType } : {}),
    ...(model ? { model } : {}),
    ...(credentialId ? { credentialId } : {}),
    ...(funding ? { funding } : {}),
  };
}

/**
 * A fatal marker thrown by the generation lifecycle (typed llm refusal, failed usage write, I/O
 * failure) must reach the worker as a typed DomainError so the run fails closed with its code; any
 * ordinary DomainError (e.g. model-output validation) passes through unchanged.
 */
function unwrapFatal(cause: unknown): never {
  if (isAgentRunFatalError(cause)) {
    const inner = cause.cause;
    if (inner instanceof DomainError) throw inner;
    throw new DomainError(cause.message, cause.code, 500, { cause: cause.code });
  }
  throw cause;
}

export interface LegacyAgentExecutorDeps {
  aiPipeline: Pick<AIPipeline, "generateLayout" | "generateContent" | "generateAggregateType">;
  analytics: Pick<AnalyticsService, "query" | "aggregate">;
}

export function createLegacyAgentExecutor(deps: LegacyAgentExecutorDeps): AgentExecutor {
  const { aiPipeline, analytics } = deps;

  async function enforceCeiling(
    result: AgentToolResult,
    runTokensLimit: number | null,
  ): Promise<AgentToolResult> {
    if (runTokensLimit !== null && result.tokens > runTokensLimit) {
      throw new DomainError(
        `The run hit its token ceiling (${result.tokens} of ${runTokensLimit} tokens)`,
        "VALIDATION_ERROR",
        400,
        { field: "budget", stopCause: "budget_exhausted" },
      );
    }
    return result;
  }

  function runTokensLimitOf(input: Record<string, unknown>): number | null {
    return typeof input.runTokensLimit === "number" && Number.isFinite(input.runTokensLimit)
      ? input.runTokensLimit
      : null;
  }

  return {
    // Exactly the cases the switch below handles: a type added there without being declared here is a test failure, not a silent fallthrough.
    handles: (type: string) =>
      [
        "generate_layout",
        "generate_content",
        "generate_aggregate_type",
        "analyze_analytics",
      ].includes(type),
    async execute(orgId, type, prompt, input) {
      const actor = runActorFromInput(input);
      const runTokensLimit = runTokensLimitOf(input);
      const options = { actor };
      try {
        switch (type) {
          case "generate_layout": {
            // A zero run ceiling blocks before any provider call; positive ceilings are checked
            // against the actual tokens of the single generation call (no second call exists).
            if (runTokensLimit !== null && runTokensLimit <= 0) {
              throw new DomainError(
                "The run's token ceiling is exhausted; the run stopped before a model call",
                "VALIDATION_ERROR",
                400,
                { field: "budget", stopCause: "budget_exhausted" },
              );
            }
            const result = pipelineTaskResult(
              await aiPipeline.generateLayout(orgId, prompt, input, options),
            );
            return await enforceCeiling(result, runTokensLimit);
          }
          case "generate_content": {
            if (runTokensLimit !== null && runTokensLimit <= 0) {
              throw new DomainError(
                "The run's token ceiling is exhausted; the run stopped before a model call",
                "VALIDATION_ERROR",
                400,
                { field: "budget", stopCause: "budget_exhausted" },
              );
            }
            const result = pipelineTaskResult(
              await aiPipeline.generateContent(orgId, "content", prompt, undefined, options),
            );
            return await enforceCeiling(result, runTokensLimit);
          }
          case "generate_aggregate_type": {
            if (runTokensLimit !== null && runTokensLimit <= 0) {
              throw new DomainError(
                "The run's token ceiling is exhausted; the run stopped before a model call",
                "VALIDATION_ERROR",
                400,
                { field: "budget", stopCause: "budget_exhausted" },
              );
            }
            const result = pipelineTaskResult(
              await aiPipeline.generateAggregateType(orgId, type, prompt, options),
            );
            return await enforceCeiling(result, runTokensLimit);
          }
          case "analyze_analytics": {
            const limit = typeof input.limit === "number" ? input.limit : 50;
            const [events, aggregates] = await Promise.all([
              analytics.query({ orgId, limit }),
              analytics.aggregate({ orgId, groupBy: "eventType", limit: 20 }),
            ]);
            return {
              output: {
                query: prompt,
                eventCount: events.length,
                events,
                aggregates,
              },
              model: "analytics",
              tokens: 0,
            };
          }
          default:
            return { output: {}, model: "mock", tokens: 0 };
        }
      } catch (cause) {
        if (cause instanceof AgentRunFatalError || isAgentRunFatalError(cause)) unwrapFatal(cause);
        // A typed DomainError (LlmError refusal, LlmUsageAccountingError, validation) keeps its
        // code/status; any non-domain I/O failure still fails the run closed as AGENT_RUN_FAILED.
        if (cause instanceof DomainError) throw cause;
        throw new DomainError(
          cause instanceof Error && cause.message
            ? cause.message
            : "The run's model call did not complete",
          "AGENT_RUN_FAILED",
          500,
          { cause: "generation_failed" },
        );
      }
    },
  };
}
