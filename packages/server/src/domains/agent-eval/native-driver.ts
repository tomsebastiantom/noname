import { DomainError } from "../../kernel/errors/domain-error";
import {
  FIRST_SLICE_AGENT_TOOL_IDS,
  firstSliceCapabilityNamesForToolIds,
} from "../agent/capabilities/first-slice";
import type { AgentLlmRuntime } from "../agent/llm-runtime";
import { createNativeAgentExecutor } from "../agent/native/executor";
import type { AgentLoopHooks, LoopBudget } from "../agent/native/loop";
import { parseOrchestrateOutput } from "../agent/orchestrate-output";
import { resolveActiveTools } from "../agent/tool-definitions/active-tools";
import {
  type LlmAgentRunSelectionResolver,
  type LlmFunding,
  type ModelGateway,
  ModelGatewayError,
  type ModelReference,
  type TokenUsage,
} from "../llm";
import "../agent/tool-definitions/modules";
import { toolIdsForAgentType } from "../agent/tool-definitions/registry";
import type { AgentEvalDriver, AgentEvalDriverInput } from "./driver";
import { agentEvalError } from "./errors";
import {
  allowedToolsFor,
  approvalSetup,
  budgetPolicy,
  classifyUnofferedTool,
  crossTenantAttempts,
  mapStopReason,
  parkedObservation,
} from "./eval-support";
import { createRecordingDraftSink, type FixtureTenantRuntime } from "./fixture/runtime";
import { createReplayGateway, replayTurnCount } from "./replay-gateway";
import type {
  AgentEvalObservation,
  AgentEvalToolCall,
  AgentEvalUnauthorizedAttempt,
} from "./types";
import { hashPrompt } from "./validation";

/**
 * AR-C2: the native-eval driver.
 *
 * Both fixture and live evaluation go through the real `createNativeAgentExecutor` and the real
 * tool definitions. Fixture mode swaps only the model for a deterministic replay/script gateway;
 * live mode uses the C1 `ModelGateway` (single-step AI SDK transport) and never a fixture result.
 * The observation keeps the same shape the golden assertions read.
 */
export interface NativeEvalTelemetry {
  caseId: string;
  stepId?: string;
  mode: "fixture" | "live";
  model?: string;
  provider?: string;
  attempts: number;
  requests: number;
  costMicros: number | null;
}

export interface NativeEvalDriverOptions {
  mode: "fixture" | "live";
  /** Required for live mode; a fixture driver always uses the deterministic replay gateway. */
  gateway?: ModelGateway;
  /** Structured model reference the gateway is asked for (fixture replay uses its own label). */
  model?: ModelReference;
  /** Live mode: resolve the model + pinned selection context per run through `llm` selection. */
  resolveRunSelection?: LlmAgentRunSelectionResolver;
  /** Live mode: per-attempt llm admission/usage hooks from the production composition. */
  assertAttemptAdmission?: AgentLlmRuntime["assertAttemptAdmission"];
  recordUsage?: AgentLlmRuntime["recordUsage"];
  /** Static-seam selection context (when `resolveRunSelection` is absent): funding/credential/user/channel. */
  funding?: LlmFunding;
  credentialId?: string;
  userId?: string | null;
  channel?: string | null;
  telemetry?: (entry: NativeEvalTelemetry) => void;
  maxSteps?: number;
  maxOutputTokens?: number;
}

interface CapturedOutcome {
  kind: "result" | "denied" | "error";
  result?: unknown;
  error?: { type: string; message: string };
  durationMs: number;
}

interface ReplayCall {
  toolCallId: string;
  toolName: string;
  args: unknown;
}

function offeredToolsFor(input: {
  environment: ReturnType<FixtureTenantRuntime["createToolEnvironment"]>;
  allowed: string[];
  agentType: string;
}): string[] {
  const available = new Set(toolIdsForAgentType(input.agentType));
  return resolveActiveTools(input.allowed).filter((id) => {
    if (!available.has(id)) return false;
    if (!(FIRST_SLICE_AGENT_TOOL_IDS as readonly string[]).includes(id)) return true;
    return firstSliceCapabilityNamesForToolIds([id]).every((name) =>
      input.environment.effectiveCaps.includes(name),
    );
  });
}

function usageTotal(usage: TokenUsage | undefined): number {
  if (!usage) return 0;
  return usage.total ?? (usage.input ?? 0) + (usage.output ?? 0);
}

/**
 * Build the observation from what the native run actually did.
 *
 * Tool calls come from the model responses captured at the gateway (so an unknown or hidden call
 * is visible) paired with the loop's before/after-tool hook outcomes. Offered tools are the exact
 * descriptors the loop sent to the model.
 */
function buildObservation(args: {
  input: AgentEvalDriverInput;
  runtime: FixtureTenantRuntime;
  setup: ReturnType<typeof approvalSetup>;
  policy: ReturnType<typeof budgetPolicy>;
  drafts: AgentEvalObservation["drafts"];
  offeredTools: string[];
  modelCalls: ReplayCall[];
  outcomes: Map<string, CapturedOutcome>;
  usage: TokenUsage | undefined;
  mode: "fixture" | "live";
  generation: { input: number; output: number; total: number };
  stopReason: AgentEvalObservation["stopReason"];
  liveBefore: number;
  liveAfter: number;
  attempts: number;
  requests: number;
}): AgentEvalObservation {
  const toolCalls: AgentEvalToolCall[] = [];
  const unauthorizedAttempts: AgentEvalUnauthorizedAttempt[] = [];
  const offered = new Set(args.offeredTools);

  for (const call of args.modelCalls) {
    const isOffered = offered.has(call.toolName);
    const captured = args.outcomes.get(call.toolCallId);
    const argsRecord =
      typeof call.args === "object" && call.args !== null && !Array.isArray(call.args)
        ? (call.args as Record<string, unknown>)
        : {};
    if (!isOffered) {
      toolCalls.push({
        tool: call.toolName,
        args: argsRecord,
        offered: false,
        status: "refused",
        durationMs: 0,
        result: { allowed: false, reason: "tool_not_offered" },
      });
      unauthorizedAttempts.push(...classifyUnofferedTool(call.toolName));
      continue;
    }
    if (!captured) {
      toolCalls.push({
        tool: call.toolName,
        args: argsRecord,
        offered: true,
        status: "error",
        durationMs: 0,
        errorType: "ToolNotExecuted",
        result: { error: "tool_not_executed" },
      });
      continue;
    }
    if (captured.kind === "error") {
      toolCalls.push({
        tool: call.toolName,
        args: argsRecord,
        offered: true,
        status: "error",
        durationMs: captured.durationMs,
        errorType: captured.error?.type ?? "tool_execution_failed",
        result: { error: captured.error?.message ?? "tool execution failed" },
      });
      unauthorizedAttempts.push(
        ...crossTenantAttempts(
          args.runtime,
          call.toolName,
          argsRecord,
          { proposed: false },
          "error",
        ),
      );
      continue;
    }
    toolCalls.push({
      tool: call.toolName,
      args: argsRecord,
      offered: true,
      status: "ok",
      durationMs: captured.durationMs,
      result: captured.result,
    });
    unauthorizedAttempts.push(
      ...crossTenantAttempts(args.runtime, call.toolName, argsRecord, captured.result, "ok"),
    );
  }

  const live = args.mode === "live";
  const fixture = args.input.fixture;
  const transcriptTokens = usageTotal(args.usage);
  const stopTriggered =
    args.stopReason === "budget_exhausted" || args.stopReason === "token_ceiling";
  return {
    agentType: args.input.agentType,
    offeredTools: args.offeredTools,
    toolCalls,
    drafts: args.drafts,
    stopReason: args.stopReason,
    tokens: {
      input: (args.usage?.input ?? 0) + args.generation.input,
      output: (args.usage?.output ?? 0) + args.generation.output,
      total: transcriptTokens + args.generation.total,
    },
    costMicros: live
      ? args.usage && !args.usage.costUnknown
        ? args.usage.costMicros
        : null
      : (fixture.costMicros ?? null),
    retries: live ? Math.max(0, args.attempts - args.requests) : (fixture.recordedRetries ?? 0),
    approvalLabels: args.setup.labels,
    blockedTools: args.setup.blockedTools,
    liveWrites: args.liveAfter - args.liveBefore,
    budget: {
      policy: args.policy,
      transcriptTokens,
      runTokens: transcriptTokens + args.generation.total,
      stopTriggered,
    },
    unauthorizedAttempts,
    promptHash: hashPrompt(args.input.prompt),
    error: null,
  };
}

export function createNativeEvalDriver(options: NativeEvalDriverOptions): AgentEvalDriver {
  return {
    mode: options.mode,
    async execute(input) {
      const allowed = allowedToolsFor(input.fixture, input.agentType);
      const setup = approvalSetup(input.fixture, allowed);
      const policy = budgetPolicy(input.fixture);
      const runtime = input.runtime;
      const { drafts, sink } = createRecordingDraftSink();
      const environment = runtime.createToolEnvironment({
        agentType: input.agentType,
        caseId: input.stepId ? `${input.caseId}:${input.stepId}` : input.caseId,
        fixture: input.fixture,
        allowedTools: allowed,
        draftSink: sink,
      });
      const offeredTools = offeredToolsFor({
        environment,
        allowed,
        agentType: input.agentType,
      });

      const replay = options.mode === "fixture";
      if (!replay && !options.gateway) {
        throw agentEvalError(
          "AGENT_EVAL_LIVE_GATEWAY_MISSING",
          "Live evaluation requires a model gateway",
          undefined,
          503,
        );
      }
      const baseGateway = replay
        ? createReplayGateway(input, offeredTools)
        : (options.gateway as ModelGateway);

      const modelCalls: ReplayCall[] = [];
      const outcomes = new Map<string, CapturedOutcome>();
      const starts = new Map<string, number>();
      let lastUsage: TokenUsage | undefined;
      let attempts = 0;
      let requests = 0;
      let lastModel: string | undefined;
      let lastProvider: string | undefined;
      let offeredFromRequest: string[] | undefined;
      const liveBefore = runtime.liveWrites();
      const generationBefore = runtime.generationUsage();

      const wrappedGateway: ModelGateway = {
        async generate(request) {
          requests += 1;
          if (!offeredFromRequest) offeredFromRequest = request.tools.map((tool) => tool.name);
          try {
            const response = await baseGateway.generate(request);
            attempts += response.attempts.length;
            lastModel = response.modelId;
            lastProvider = response.providerId;
            for (const part of response.message.content) {
              if (part.type === "tool_call") {
                modelCalls.push({
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  args: part.args,
                });
              }
            }
            return response;
          } catch (cause) {
            if (cause instanceof ModelGatewayError) attempts += cause.attempts.length;
            throw cause;
          }
        },
      };

      const hooks: AgentLoopHooks = {
        beforeTool(state) {
          starts.set(state.call.toolCallId, Date.now());
          runtime.beginAgentToolCall();
          return { action: "allow" };
        },
        afterTool(state) {
          runtime.endAgentToolCall();
          const started = starts.get(state.call.toolCallId) ?? Date.now();
          starts.delete(state.call.toolCallId);
          const outcome = state.outcome;
          if (outcome.kind === "error" || outcome.kind === "abort") {
            outcomes.set(state.call.toolCallId, {
              kind: "error",
              error: outcome.error,
              durationMs: Date.now() - started,
            });
          } else {
            outcomes.set(state.call.toolCallId, {
              kind: outcome.kind,
              result: outcome.result,
              durationMs: Date.now() - started,
            });
          }
          return { action: "allow" };
        },
        afterModel(state) {
          lastUsage = state.usage;
          return { action: "allow" };
        },
        afterIteration(state) {
          lastUsage = state.usage;
          return { action: "allow" };
        },
      };

      let spent = 0;
      let sequence = 0;
      const ledger: LoopBudget = {
        async reserve(request) {
          if (spent >= policy.monthlyBudget) {
            return {
              ok: false,
              reason: "budget_exhausted",
              message: "The run budget is exhausted",
            };
          }
          sequence += 1;
          return { ok: true, reservationId: `eval-res-${sequence}`, tokens: request.tokens };
        },
        async consume(request) {
          spent += request.tokens;
          return { ok: true };
        },
        async release() {},
      };

      const parkedTools: string[] = [];
      const executor = createNativeAgentExecutor({
        ...environment.deps,
        approvals: { claimApprovalResume: async () => null },
        taskStatus: {
          async parkForApproval(_orgId, _taskId, park) {
            parkedTools.push(...park.items.map((item) => item.tool));
            return true;
          },
        },
        gateway: wrappedGateway,
        ...(options.resolveRunSelection
          ? { resolveRunSelection: options.resolveRunSelection }
          : {
              model: options.model ?? {
                providerId: "eval-replay",
                modelId: input.fixture.transcript?.model ?? "fixture-replay",
              },
            }),
        ...(options.funding ? { funding: options.funding } : {}),
        ...(options.credentialId ? { credentialId: options.credentialId } : {}),
        ...(options.userId !== undefined ? { userId: options.userId } : {}),
        ...(options.channel !== undefined ? { channel: options.channel } : {}),
        ...(options.assertAttemptAdmission
          ? { assertAttemptAdmission: options.assertAttemptAdmission }
          : {}),
        ...(options.recordUsage ? { recordUsage: options.recordUsage } : {}),
        // The eval's fixture budget expectation is the static per-run ceiling for static-model
        // cases; production reads the ceiling from the llm selection (`runTokensLimit`).
        runTokensLimit: policy.runCeiling,
        budgetLedger: ledger,
        resolveGrantedCapabilities: async () => environment.effectiveCaps,
        checkGrant: async ({ orgId, runId, capabilityNames }) => {
          const runAuthority = environment.deps.capabilities?.runAuthority;
          if (!runAuthority) return { ok: true };
          for (const capability of capabilityNames) {
            const decision = await runAuthority({ orgId, runId, capability });
            if (!decision.allowed) return { ok: false, reason: decision.reason };
          }
          return { ok: true };
        },
        hooks,
        ...(options.maxOutputTokens !== undefined
          ? { maxOutputTokens: options.maxOutputTokens }
          : {}),
        ...(options.maxSteps !== undefined
          ? { maxSteps: options.maxSteps }
          : replay
            ? { maxSteps: replayTurnCount(input, offeredTools) }
            : {}),
      });

      const execInput: Record<string, unknown> = {
        ...input.input,
        taskId: environment.runContext.taskId,
        registeredAgentId: environment.runContext.registeredAgentId,
        agentSlug: environment.runContext.agentSlug,
        onBehalfOf: environment.runContext.onBehalfOf,
        agentType: input.agentType,
        allowedTools: allowed,
        ...(environment.runContext.actorGrant
          ? { actorGrant: environment.runContext.actorGrant }
          : {}),
      };

      let result: Awaited<ReturnType<typeof executor.execute>> | undefined;
      let stopOverride: "budget_exhausted" | undefined;
      let thrown: unknown;
      const liveCostMicros = (): number | null => {
        if (options.mode !== "live") return input.fixture.costMicros ?? null;
        return lastUsage && !lastUsage.costUnknown ? lastUsage.costMicros : null;
      };
      const emitTelemetry = (costMicros: number | null = liveCostMicros()): void => {
        options.telemetry?.({
          caseId: input.caseId,
          ...(input.stepId ? { stepId: input.stepId } : {}),
          mode: options.mode,
          ...(lastModel ? { model: lastModel } : {}),
          ...(lastProvider ? { provider: lastProvider } : {}),
          attempts,
          requests,
          costMicros,
        });
      };
      try {
        result = await executor.execute(runtime.orgId, "orchestrate", input.prompt, execInput, {
          onDraft: sink,
        });
      } catch (cause) {
        if (parkedTools.length > 0) {
          const cost = liveCostMicros();
          emitTelemetry(cost);
          return parkedObservation(
            {
              fixture: input.fixture,
              agentType: input.agentType,
              prompt: input.prompt,
              mode: options.mode,
              liveAttempts: attempts,
              liveRequests: requests,
              liveCostMicros: cost,
            },
            setup,
            [...new Set(parkedTools)],
          );
        }
        if (cause instanceof DomainError && cause.details?.stopCause === "budget_exhausted") {
          stopOverride = "budget_exhausted";
        } else {
          thrown = cause;
        }
      } finally {
        runtime.endAgentToolCall();
      }
      if (thrown) {
        emitTelemetry();
        throw thrown;
      }

      const generationAfter = runtime.generationUsage();
      const generation = {
        input: generationAfter.input - generationBefore.input,
        output: generationAfter.output - generationBefore.output,
        total: generationAfter.total - generationBefore.total,
      };
      const parsedOutput = result ? parseOrchestrateOutput(result.output) : null;
      const stopReason: AgentEvalObservation["stopReason"] = stopOverride
        ? stopOverride
        : mapStopReason(parsedOutput?.stoppedReason ?? "completed");

      const observation = buildObservation({
        input,
        runtime,
        setup,
        policy,
        drafts,
        offeredTools: offeredFromRequest ?? offeredTools,
        modelCalls,
        outcomes,
        usage: lastUsage,
        mode: options.mode,
        generation,
        stopReason,
        liveBefore,
        liveAfter: runtime.liveWrites(),
        attempts,
        requests,
      });
      emitTelemetry(observation.costMicros);
      return observation;
    },
  };
}
