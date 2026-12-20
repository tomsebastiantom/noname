import { AGENT_TOOL_GUARDS, agentCatalogueEntry } from "@noname/contracts";
import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { agentSystemPrompt } from "../../ai-generation/prompts/agent-system";
import { orchestrateSystemPrompt } from "../../ai-generation/prompts/orchestrate-system";
import {
  createChildRunContext,
  createTraceContext,
  type TraceContext,
  type TraceStore,
} from "../../traces";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import { createArtifactCollector } from "../mastra/artifacts";
import { createTokenAccumulator, parseAgentRunContext } from "../mastra/context";
import type { MastraExecutorDeps } from "../mastra/executor";
import { assertOrchestrateOutput } from "../mastra/orchestrate-output";
import { buildOrchestrateUserPrompt, parseConversationHistory } from "../mastra/orchestrate-prompt";
import { DEFAULT_ACTIONS_PER_RUN } from "../spend";
import type { AgentExecuteOptions, AgentExecutor, AgentToolResult } from "../tools";
import type { AgentStepRecord } from "../types";
import type { AgentLoopResult } from "./loop";
import { type LoopBudget, type LoopTool, runAgentLoop } from "./loop";
import { createNativeCapabilityTools } from "./tools";
import { createNativeLoopTracer } from "./trace";
import type { AgentLoopTracer, AgentStopCause, ModelGateway } from "./types";

/**
 * AR-C1 native executor behind the existing `AgentExecutor`.
 *
 * Selection is done by the composite predicate (agent type + first-slice allowlist). This file
 * supplies the run-local capability tools, the model gateway, hooks/approval/budget/trace wiring
 * and maps the loop's explicit stop causes onto the existing task/worker/D1 terminologies. Mastra
 * remains the fallback for every other agent type and is not touched here.
 */

function orchestrateEnabled(): boolean {
  const flag = process.env.AGENT_ORCHESTRATE_ENABLED?.trim().toLowerCase();
  return flag !== "false" && flag !== "0";
}

function requiresHumanApproval(tool: string): boolean {
  return AGENT_TOOL_GUARDS[tool] === "human_approval";
}

function isDenied(tool: string): boolean {
  return AGENT_TOOL_GUARDS[tool] === "denied";
}

function positiveInt(value: unknown, fallback: number): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function readWorkflowTrace(input: Record<string, unknown>): TraceContext | null {
  const value = input.__workflowTrace;
  if (typeof value !== "object" || value === null) return null;
  const trace = value as Record<string, unknown>;
  return typeof trace.traceId === "string" &&
    typeof trace.spanId === "string" &&
    typeof trace.runId === "string" &&
    typeof trace.rootRunId === "string"
    ? (value as TraceContext)
    : null;
}

function traceTracer(input: {
  store?: TraceStore;
  orgId: string;
  taskId: string;
  workflowTrace: TraceContext | null;
  agentType: string | null;
  registeredAgentId: string | null;
}): AgentLoopTracer | undefined {
  if (!input.store) return undefined;
  try {
    const context = input.workflowTrace
      ? createChildRunContext(input.workflowTrace, input.taskId)
      : createTraceContext({ runId: input.taskId, rootRunId: input.taskId });
    return createNativeLoopTracer({
      store: input.store,
      context,
      agentType: input.agentType,
      registeredAgentId: input.registeredAgentId,
    });
  } catch (cause) {
    // Invalid/absent ids are not a run failure; the run simply has no trace context.
    noteSwallowed("agent.native.executor#trace-context", cause);
    return undefined;
  }
}

export interface NativeAgentExecutorDeps extends MastraExecutorDeps {
  gateway: ModelGateway;
  /** A1 budget ledger; absent in unit tests/some compositions, where usage is still reported. */
  budgetLedger?: LoopBudget;
  /** AR-F2 kill switch re-checked before every model/tool call and retry. */
  killSwitch?: {
    check(
      orgId: string,
      agentId: string | null,
    ): Promise<{ scope: "tenant" | "agent"; agentId: string | null; reason: string | null } | null>;
  };
  /** Run-authority re-check (grant/revocation) before model/tool calls. */
  checkGrant?: (input: {
    orgId: string;
    runId: string;
    capabilityNames: readonly string[];
  }) => Promise<{ ok: boolean; reason?: string }>;
  trace?: TraceStore;
  modelSpec?: string;
  fallbackModelSpecs?: readonly string[];
  reserveTokensPerAttempt?: number;
  maxSteps?: number;
  cancellationPollMs?: number;
}

function stopCauseOf(stop: AgentStopCause): string {
  return stop;
}

export function createNativeAgentExecutor(deps: NativeAgentExecutorDeps): AgentExecutor {
  return {
    handles: (type) => type === "orchestrate",
    async execute(
      orgId,
      type,
      prompt,
      input,
      options?: AgentExecuteOptions,
    ): Promise<AgentToolResult> {
      if (type !== "orchestrate") {
        throw new ValidationError(
          "type",
          `Native agent executor only handles orchestrate tasks, got ${type}`,
        );
      }
      if (!orchestrateEnabled()) {
        throw new ServiceUnavailableError(
          "Orchestrate agent tasks are disabled (AGENT_ORCHESTRATE_ENABLED=false)",
        );
      }

      const taskId = String(input.taskId ?? "unknown");
      const runContext = parseAgentRunContext(orgId, input);
      const inputAgentType =
        typeof input.agentType === "string" && input.agentType.trim()
          ? input.agentType.trim()
          : null;
      const agentType = inputAgentType ?? runContext?.agentType ?? null;
      const registeredAgentId =
        typeof input.registeredAgentId === "string" ? input.registeredAgentId : null;
      const requestedTools = Array.isArray(input.allowedTools)
        ? input.allowedTools.filter((tool): tool is string => typeof tool === "string")
        : null;
      if (!requestedTools) {
        throw new ValidationError(
          "allowedTools",
          "The native loop requires an explicit tool allowlist",
        );
      }

      const approved =
        deps.approvals && taskId !== "unknown"
          ? await deps.approvals.approvedTools(orgId, taskId)
          : [];
      const requestedGuarded = requestedTools.filter(requiresHumanApproval);
      const rejected =
        deps.approvals?.rejectedTools && taskId !== "unknown" && requestedGuarded.length > 0
          ? await deps.approvals.rejectedTools(orgId, taskId, requestedGuarded)
          : [];
      if (rejected.length > 0) {
        throw new DomainError(
          `approval_rejected: ${rejected.join(", ")}`,
          "AGENT_APPROVAL_REJECTED",
          409,
        );
      }
      // Re-read immediately before the park decision, mirroring the Mastra executor (D-3).
      const approvedNow =
        deps.approvals && taskId !== "unknown"
          ? await deps.approvals.approvedTools(orgId, taskId)
          : approved;
      const rejectedNow =
        deps.approvals?.rejectedTools && taskId !== "unknown" && requestedGuarded.length > 0
          ? await deps.approvals.rejectedTools(orgId, taskId, requestedGuarded)
          : rejected;
      if (rejectedNow.length > 0) {
        throw new DomainError(
          `approval_rejected: ${rejectedNow.join(", ")}`,
          "AGENT_APPROVAL_REJECTED",
          409,
        );
      }
      const blocked = requestedTools.filter(
        (tool) => requiresHumanApproval(tool) && !approvedNow.includes(tool),
      );
      if (blocked.length > 0 && deps.taskStatus) {
        const won = await deps.taskStatus.parkForApproval(orgId, taskId, blocked);
        if (!won) {
          throw new DomainError(
            "Agent run was cancelled before parking for approval",
            "AGENT_CANCELLED",
            409,
          );
        }
        throw new ValidationError(
          "approval",
          `This run needs a person's approval before it can use: ${blocked.join(", ")}`,
        );
      }
      if (options?.isCancelled && (await options.isCancelled())) {
        throw new DomainError("Agent run was cancelled", "AGENT_CANCELLED", 409);
      }

      const artifacts = createArtifactCollector();
      const tokens = createTokenAccumulator();
      const collabRuntime = createAgentCollabRuntime();
      const scope = {
        orgId,
        artifacts,
        tokens,
        runContext,
        ...(options?.onDraft ? { drafts: options.onDraft } : {}),
        collabRuntime,
      };
      const toolset = createNativeCapabilityTools({
        deps,
        scope,
        invocation: deps.capabilities,
        allowedTools: requestedTools,
      });
      if (toolset.unsupportedTools.length > 0) {
        throw new ValidationError(
          "allowedTools",
          `The native loop cannot serve: ${toolset.unsupportedTools.join(", ")}`,
        );
      }

      try {
        // Model-facing tool list: only tools actually offered (denied removed, approval-gated
        // calls not offered until approved). The loop still receives the full allowed set so it
        // can distinguish a rejected/unknown call without leaking a hidden tool.
        const offeredToolIds = toolset.tools
          .filter(
            (tool) =>
              !isDenied(tool.name) &&
              (tool.approval !== "human" || approvedNow.includes(tool.name)),
          )
          .map((tool) => tool.name);

        let layoutSpecJson: string | undefined;
        if (runContext?.targetLayoutDocumentId) {
          const layoutDoc = await deps.documents.findDocumentById(
            orgId,
            runContext.targetLayoutDocumentId,
          );
          if (
            layoutDoc &&
            layoutDoc.orgId === orgId &&
            layoutDoc.type === "layout" &&
            layoutDoc.data.spec &&
            typeof layoutDoc.data.spec === "object"
          ) {
            layoutSpecJson = JSON.stringify(layoutDoc.data.spec);
          }
        }
        const pageContextRaw = input.pageContext;
        const pageContext =
          pageContextRaw && typeof pageContextRaw === "object" && !Array.isArray(pageContextRaw)
            ? {
                templateName:
                  typeof (pageContextRaw as Record<string, unknown>).templateName === "string"
                    ? ((pageContextRaw as Record<string, unknown>).templateName as string)
                    : undefined,
                componentType:
                  typeof (pageContextRaw as Record<string, unknown>).componentType === "string"
                    ? ((pageContextRaw as Record<string, unknown>).componentType as string)
                    : null,
                fieldLabel:
                  typeof (pageContextRaw as Record<string, unknown>).fieldLabel === "string"
                    ? ((pageContextRaw as Record<string, unknown>).fieldLabel as string)
                    : null,
              }
            : undefined;

        // Mirror the Mastra prompt's layout-spec shortcut: when the spec is already in the prompt,
        // the read tools are not offered for that run.
        const effectiveToolIds = layoutSpecJson
          ? offeredToolIds.filter(
              (name) => name !== "readDocument" && name !== "listFolderDocuments",
            )
          : offeredToolIds;
        const instructions = agentType
          ? agentSystemPrompt({
              orgId,
              taskId,
              agentType,
              ...(runContext?.agentSlug ? { agentSlug: runContext.agentSlug } : {}),
              ...(runContext?.agentLabel ? { agentLabel: runContext.agentLabel } : {}),
              tools: effectiveToolIds,
              draftKinds: agentCatalogueEntry(agentType)?.draftKinds ?? [],
              ...(layoutSpecJson
                ? { untrusted: [{ label: "layout-spec", value: layoutSpecJson }] }
                : {}),
            })
          : orchestrateSystemPrompt({
              orgId,
              taskId,
              ...(runContext?.agentSlug ? { agentSlug: runContext.agentSlug } : {}),
              targetLayoutDocumentId: runContext?.targetLayoutDocumentId,
              layoutSpecJson,
              pageContext,
            });

        const loopTools: LoopTool[] = layoutSpecJson
          ? toolset.tools.filter(
              (tool) => tool.name !== "readDocument" && tool.name !== "listFolderDocuments",
            )
          : toolset.tools;
        const maxSteps = positiveInt(
          deps.maxSteps ?? input.maxSteps ?? process.env.AGENT_MAX_STEPS,
          10,
        );
        const maxToolCalls = positiveInt(input.actionCeiling, DEFAULT_ACTIONS_PER_RUN);
        const reservation = Math.max(
          1,
          positiveInt(
            deps.reserveTokensPerAttempt ?? process.env.AGENT_MODEL_ATTEMPT_RESERVE_TOKENS,
            4096,
          ),
        );
        const tracer = traceTracer({
          ...(deps.trace ? { store: deps.trace } : {}),
          orgId,
          taskId,
          workflowTrace: readWorkflowTrace(input),
          agentType,
          registeredAgentId,
        });

        await options?.onProgress?.(
          assertOrchestrateOutput({
            summary: `Planning with ${deps.modelSpec ?? "the model"}…`,
            steps: [],
            artifacts: [],
            stoppedReason: "completed",
          }) as unknown as Record<string, unknown>,
        );

        const result: AgentLoopResult = await runAgentLoop({
          orgId,
          runId: taskId,
          agentType,
          registeredAgentId,
          gateway: deps.gateway,
          tools: loopTools,
          approvedTools: approvedNow,
          rejectedTools: rejectedNow,
          system: instructions,
          prompt: buildOrchestrateUserPrompt(prompt, parseConversationHistory(input)),
          ...(deps.modelSpec ? { modelSpec: deps.modelSpec } : {}),
          ...(deps.fallbackModelSpecs ? { fallbackSpecs: deps.fallbackModelSpecs } : {}),
          maxSteps,
          maxToolCalls,
          reserveTokensPerAttempt: reservation,
          ...(deps.budgetLedger ? { budget: deps.budgetLedger } : {}),
          ...(deps.killSwitch
            ? {
                checkKillSwitch: async () => {
                  const stop = await deps.killSwitch?.check(orgId, registeredAgentId);
                  return stop ? { stop: true, reason: stop.reason ?? stop.scope } : { stop: false };
                },
              }
            : {}),
          ...(deps.checkGrant
            ? {
                checkGrant: () =>
                  deps.checkGrant?.({
                    orgId,
                    runId: taskId,
                    capabilityNames: toolset.capabilityNames,
                  }) ?? Promise.resolve({ ok: true }),
              }
            : {}),
          ...(options?.isCancelled ? { isCancelled: options.isCancelled } : {}),
          ...(deps.cancellationPollMs ? { cancellationPollMs: deps.cancellationPollMs } : {}),
          ...(tracer ? { tracer } : {}),
        });

        const stopCause = result.stopCause;
        if (stopCause === "cancelled") {
          if (result.reason?.startsWith("kill_switch")) {
            throw new DomainError("Agent run was stopped by the kill switch", "AGENT_KILLED", 409);
          }
          throw new DomainError("Agent run was cancelled", "AGENT_CANCELLED", 409);
        }
        if (stopCause === "approval_required") {
          const blockedTools = [
            ...new Set((result.approvalRequired?.toolCalls ?? []).map((call) => call.toolName)),
          ];
          if (deps.taskStatus && blockedTools.length > 0) {
            const won = await deps.taskStatus.parkForApproval(orgId, taskId, blockedTools);
            if (!won) {
              throw new DomainError(
                "Agent run was cancelled before parking for approval",
                "AGENT_CANCELLED",
                409,
              );
            }
          }
          throw new ValidationError(
            "approval",
            blockedTools.length > 0
              ? `This run needs a person's approval before it can use: ${blockedTools.join(", ")}`
              : "This run needs a person's approval before it can continue",
          );
        }
        if (stopCause === "budget_exhausted") {
          throw new ValidationError(
            "budget",
            result.reason ??
              "The agent budget was exhausted mid-run; the run stopped before a model call",
          );
        }
        if (stopCause === "failed" || stopCause === "invalid_output") {
          const code = stopCause === "invalid_output" ? "AGENT_INVALID_OUTPUT" : "AGENT_RUN_FAILED";
          throw new DomainError(
            result.reason ??
              (stopCause === "invalid_output"
                ? "The model output did not match the required schema"
                : "The agent run failed"),
            code,
            500,
            result.error
              ? { cause: result.error.type, setup: stopCauseOf(stopCause) }
              : { setup: stopCauseOf(stopCause) },
          );
        }

        const steps: AgentStepRecord[] = result.steps.map((step) => ({
          index: step.index,
          tool: step.tool,
          status: step.status,
          startedAt: step.startedAt,
          durationMs: step.durationMs,
          ...(step.inputSummary ? { inputSummary: step.inputSummary } : {}),
          ...(step.outputSummary ? { outputSummary: step.outputSummary } : {}),
        }));
        const pipelineTokens = tokens.total();
        const totalTokens = result.chargedTokens + pipelineTokens;
        const model =
          deps.modelSpec ??
          (result.attempts.length > 0
            ? `${result.attempts[result.attempts.length - 1]?.provider}/${result.attempts[result.attempts.length - 1]?.model}`
            : "native");
        const stoppedReason: "completed" | "max_steps" | "action_ceiling" =
          stopCause === "max_steps"
            ? "max_steps"
            : result.reason?.startsWith("The run reached its tool-call limit")
              ? "action_ceiling"
              : "completed";
        const summary =
          (result.usedFallback && result.output !== undefined
            ? typeof result.output === "string"
              ? result.output
              : JSON.stringify(result.output)
            : "") ||
          result.finalText.trim() ||
          (result.output !== undefined
            ? typeof result.output === "string"
              ? result.output
              : JSON.stringify(result.output)
            : "") ||
          result.reason ||
          "Run completed";
        const base = assertOrchestrateOutput({
          summary,
          steps,
          artifacts: artifacts.list(),
          stoppedReason,
        });
        return {
          output: {
            ...base,
            stopCause: result.stopCause,
            ...(result.reason ? { stopReason: result.reason } : {}),
            ...(result.output !== undefined ? { structuredOutput: result.output } : {}),
            ...(result.usedFallback ? { usedFallback: true } : {}),
            ...(result.outputSource ? { outputSource: result.outputSource } : {}),
          },
          model,
          tokens: totalTokens,
        };
      } finally {
        try {
          await collabRuntime.close();
        } catch (cause) {
          noteSwallowed("agent.native.executor#collab-close", cause);
        }
      }
    },
  };
}
