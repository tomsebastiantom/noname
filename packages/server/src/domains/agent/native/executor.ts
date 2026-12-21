import { agentCatalogueEntry } from "@noname/contracts";
import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { agentSystemPrompt } from "../../ai-generation/prompts/agent-system";
import { orchestrateSystemPrompt } from "../../ai-generation/prompts/orchestrate-system";
import { resolveTenantVocabulary } from "../../ai-generation/prompts/tenant-vocabulary";
import {
  createTraceContext,
  normalizeTraceContext,
  type TraceContext,
  type TraceStore,
} from "../../traces";
import { createApprovalParkRecord, syntheticPreModelToolCallId } from "../approval-park";
import { createArtifactCollector } from "../artifacts";
import { firstSliceCapabilityNamesForToolIds } from "../capabilities/first-slice";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import { createTokenAccumulator, parseAgentRunContext } from "../context";
import type { AgentExecutorLifecycleDeps } from "../executor-deps";
import { assertOrchestrateOutput } from "../orchestrate-output";
import { buildOrchestrateUserPrompt, parseConversationHistory } from "../orchestrate-prompt";
import { DEFAULT_ACTIONS_PER_RUN } from "../spend";
import { isToolDenied, requiresHumanApproval } from "../tool-guards";
import type { AgentExecuteOptions, AgentExecutor, AgentToolResult } from "../tools";
import type { AgentStepRecord } from "../types";
import type { AgentLoopResult } from "./loop";
import { type AgentLoopHooks, type LoopBudget, type LoopTool, runAgentLoop } from "./loop";
import { createNativeTools } from "./tools";
import { createNativeLoopTracer } from "./trace";
import type { AgentLoopTracer, ModelGateway } from "./types";

/**
 * AR-C1 native executor behind the existing `AgentExecutor`.
 *
 * Selection is done by the composite predicate (agent type + first-slice allowlist). This file
 * supplies the run-local capability tools, the model gateway, hooks/approval/budget/trace wiring
 * and maps the loop's explicit stop causes onto the existing task/worker/D1 terminologies. AR-C2
 * made this the only orchestrate executor (the legacy framework fallback is deleted).
 */

function orchestrateEnabled(): boolean {
  const flag = process.env.AGENT_ORCHESTRATE_ENABLED?.trim().toLowerCase();
  return flag !== "false" && flag !== "0";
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

export function resolveNativeRunTraceContext(input: {
  taskId: string;
  workflowTrace: TraceContext | null;
}): TraceContext | null {
  if (input.workflowTrace) {
    // D1 carries the child run's own TraceContext in `__workflowTrace` (runId === child task id,
    // parentSpanId === workflow step span, parentRunId === workflow run). It is the run context,
    // not a parent to derive another child from.
    if (input.workflowTrace.runId !== input.taskId) return null;
    return normalizeTraceContext(input.workflowTrace);
  }
  return createTraceContext({ runId: input.taskId, rootRunId: input.taskId });
}

/** Resolve the run trace context once per execution without failing the run on a bad id. */
function executionTraceContext(input: {
  taskId: string;
  workflowTrace: TraceContext | null;
}): TraceContext | null {
  try {
    const context = resolveNativeRunTraceContext(input);
    if (!context) {
      noteSwallowed(
        "agent.native.executor#trace-context-mismatch",
        new Error("__workflowTrace runId does not match the agent task id"),
      );
    }
    return context;
  } catch (cause) {
    // Invalid/absent ids are not a run failure; the run simply has no trace context.
    noteSwallowed("agent.native.executor#trace-context", cause);
    return null;
  }
}

function traceTracer(input: {
  store?: TraceStore;
  /** The run context resolved once for this execution (shared with the approval park). */
  context: TraceContext | null;
  agentType: string | null;
  registeredAgentId: string | null;
}): AgentLoopTracer | undefined {
  if (!input.store || !input.context) return undefined;
  try {
    return createNativeLoopTracer({
      store: input.store,
      context: input.context,
      agentType: input.agentType,
      registeredAgentId: input.registeredAgentId,
    });
  } catch (cause) {
    noteSwallowed("agent.native.executor#trace-context", cause);
    return undefined;
  }
}

export interface NativeAgentExecutorDeps extends AgentExecutorLifecycleDeps {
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
  /** The run's stored capability snapshot; narrows offered tools so never-granted ones are not offered. */
  resolveGrantedCapabilities?: (input: {
    orgId: string;
    runId: string;
  }) => Promise<readonly string[] | null>;
  trace?: TraceStore;
  modelSpec?: string;
  fallbackModelSpecs?: readonly string[];
  /** Hooks are injectable for tests/composition; production has no default hook stack. */
  hooks?: AgentLoopHooks;
  reserveTokensPerAttempt?: number;
  maxSteps?: number;
  maxOutputTokens?: number;
  cancellationPollMs?: number;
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
      const workflowTrace = readWorkflowTrace(input);
      // AR-T1: resolve the run's trace context once per execution and share it between the
      // loop tracer and the approval park, so an approval span is parented under the same run
      // span instead of minting a second random context for the task.
      let resolvedRunTrace: TraceContext | null | undefined;
      const runTraceContext = (): TraceContext | null => {
        if (resolvedRunTrace === undefined) {
          resolvedRunTrace = executionTraceContext({ taskId, workflowTrace });
        }
        return resolvedRunTrace;
      };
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

      let grantedCapabilities: readonly string[] | null | undefined;
      if (deps.resolveGrantedCapabilities) {
        try {
          grantedCapabilities = await deps.resolveGrantedCapabilities({
            orgId,
            runId: taskId,
          });
        } catch (cause) {
          noteSwallowed("agent.native.executor#granted-capabilities", cause);
          throw new DomainError(
            "The agent run authority could not be resolved",
            "AGENT_RUN_FAILED",
            500,
            { cause: "authority_resolution_failed", stopCause: "failed" },
          );
        }
        if (grantedCapabilities === null) {
          throw new DomainError(
            "The agent run has no capability snapshot",
            "AGENT_RUN_FAILED",
            500,
            { cause: "authority_snapshot_missing", stopCause: "failed" },
          );
        }
      }
      // Approval pre-park is computed only from tools the run's snapshot actually grants: a
      // never-granted guarded tool must not park the run waiting for a human.
      const grantedTools = requestedTools.filter((tool) => {
        if (isToolDenied(tool)) return false;
        if (grantedCapabilities == null) return true;
        const names = firstSliceCapabilityNamesForToolIds([tool]);
        // Legacy converted tools are not capability-snapshot members: they keep their own
        // delegator-grant authorization and guard table. Only capability-derived tools are
        // narrowed by the stored A1 snapshot (a never-granted capability cannot park a run).
        return names.length === 0 || names.every((name) => grantedCapabilities.includes(name));
      });

      const approved =
        deps.approvals && taskId !== "unknown"
          ? await deps.approvals.approvedTools(orgId, taskId)
          : [];
      const requestedGuarded = grantedTools.filter(requiresHumanApproval);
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
      // Re-read immediately before the park decision (D-3).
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
      const blocked = grantedTools.filter(
        (tool) => requiresHumanApproval(tool) && !approvedNow.includes(tool),
      );
      if (blocked.length > 0 && deps.taskStatus) {
        // Pre-model park: no provider tool call exists yet, so every parked tool carries the
        // explicit synthetic marker (never a fabricated provider id) plus the park-time trace ref.
        const park = createApprovalParkRecord({
          orgId,
          trace: runTraceContext(),
          // A durable workflow carrier will have a run span later in the same trace; a top-level
          // task's pre-model park has none, so its approval span is a root (no orphan parent).
          parentToRun: workflowTrace !== null,
          toolCalls: blocked.map((toolName) => ({
            toolName,
            toolCallId: syntheticPreModelToolCallId(toolName),
            synthetic: true,
          })),
        });
        const won = await deps.taskStatus.parkForApproval(orgId, taskId, blocked, park);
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
      const toolset = createNativeTools({
        deps,
        scope,
        invocation: deps.capabilities,
        agentType,
        allowedTools: requestedTools,
      });
      if (toolset.unsupportedTools.length > 0) {
        throw new ValidationError(
          "allowedTools",
          `The native loop cannot serve: ${toolset.unsupportedTools.join(", ")}`,
        );
      }
      // A capability the run never held is not offered; a held capability lost later is caught by
      // the loop's grant re-check and aborts. Denied tools are never offered to the model.
      const activeTools = toolset.tools.filter(
        (tool) =>
          !isToolDenied(tool.name) &&
          (!toolset.capabilityTools.has(tool.name) ||
            grantedCapabilities == null ||
            grantedCapabilities.includes(tool.capabilityName)),
      );
      const activeCapabilityNames = [
        ...new Set(
          activeTools
            .filter((tool) => toolset.capabilityTools.has(tool.name))
            .map((tool) => tool.capabilityName),
        ),
      ].sort();

      try {
        // Model-facing tool list: only tools actually offered (denied removed, approval-gated
        // calls not offered until approved). The loop still receives the full allowed set so it
        // can distinguish a rejected/unknown call without leaking a hidden tool.
        const offeredToolIds = activeTools
          .filter((tool) => tool.approval !== "human" || approvedNow.includes(tool.name))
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

        // Mirror the existing prompt's layout-spec shortcut: when the spec is already in the prompt,
        // the read tools are not offered for that run.
        const effectiveToolIds = layoutSpecJson
          ? offeredToolIds.filter(
              (name) => name !== "readDocument" && name !== "listFolderDocuments",
            )
          : offeredToolIds;
        // The typed prompt carries the tenant's real names before any tool runs. Reads are bounded
        // and degrade to an absent block (logged) when storage is unavailable; a run still starts.
        const tenantVocabulary = agentType
          ? await resolveTenantVocabulary(deps.documents, orgId)
          : null;
        const instructions = agentType
          ? agentSystemPrompt({
              orgId,
              taskId,
              agentType,
              ...(runContext?.agentSlug ? { agentSlug: runContext.agentSlug } : {}),
              ...(runContext?.agentLabel ? { agentLabel: runContext.agentLabel } : {}),
              tools: effectiveToolIds,
              draftKinds: agentCatalogueEntry(agentType)?.draftKinds ?? [],
              ...(tenantVocabulary ? { tenantVocabulary } : {}),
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
          ? activeTools.filter(
              (tool) => tool.name !== "readDocument" && tool.name !== "listFolderDocuments",
            )
          : activeTools;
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
          context: deps.trace ? runTraceContext() : null,
          agentType,
          registeredAgentId,
        });
        // The A1 envelope reserves/charges gateway (planner) attempts only. Tool-side generation
        // tokens are counted in the run's total below and checked against the tenant run ceiling at
        // completion; they are not retro-reserved on the parent envelope (recorded boundary).
        const budgetPolicy = deps.budget ? await deps.budget.policy(orgId) : null;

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
          ...(deps.maxOutputTokens !== undefined ? { maxOutputTokens: deps.maxOutputTokens } : {}),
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
                    capabilityNames: activeCapabilityNames,
                  }) ?? Promise.resolve({ ok: true }),
              }
            : {}),
          ...(options?.isCancelled ? { isCancelled: options.isCancelled } : {}),
          ...(deps.cancellationPollMs ? { cancellationPollMs: deps.cancellationPollMs } : {}),
          ...(deps.hooks ? { hooks: deps.hooks } : {}),
          ...(tracer ? { tracer } : {}),
        });

        const stopCause = result.stopCause;
        if (stopCause === "cancelled") {
          if (result.reason?.startsWith("kill_switch")) {
            throw new DomainError("Agent run was stopped by the kill switch", "AGENT_KILLED", 409, {
              stopCause: "cancelled",
            });
          }
          throw new DomainError("Agent run was cancelled", "AGENT_CANCELLED", 409, {
            stopCause: "cancelled",
          });
        }
        if (stopCause === "approval_required") {
          const parkedCalls = result.approvalRequired?.toolCalls ?? [];
          const blockedTools = [...new Set(parkedCalls.map((call) => call.toolName))];
          if (deps.taskStatus && blockedTools.length > 0) {
            // Loop park: the model's pending tool calls carry the provider's real toolCallIds.
            const park = createApprovalParkRecord({
              orgId,
              trace: runTraceContext(),
              toolCalls: parkedCalls.map((call) => ({
                toolName: call.toolName,
                toolCallId: call.toolCallId,
              })),
            });
            const won = await deps.taskStatus.parkForApproval(orgId, taskId, blockedTools, park);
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
          throw new DomainError(
            result.reason ??
              "The agent budget was exhausted mid-run; the run stopped before a model call",
            "VALIDATION_ERROR",
            400,
            {
              field: "budget",
              stopCause: "budget_exhausted",
            },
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
            {
              stopCause,
              ...(result.error ? { cause: result.error.type } : {}),
              ...(result.error?.type === "hook_blocked" ? { blockedBy: "hook" } : {}),
            },
          );
        }
        if (stopCause === "stop_condition") {
          if (!result.reason?.startsWith("The run reached its tool-call limit")) {
            const blocked = result.error?.type === "hook_blocked";
            throw new DomainError(
              result.reason ?? (blocked ? "The run was blocked by a hook" : "The run stopped"),
              blocked ? "AGENT_BLOCKED" : "AGENT_STOPPED",
              409,
              {
                stopCause: "stop_condition",
                ...(blocked ? { blockedBy: "hook" } : {}),
                ...(result.reason ? { reason: result.reason } : {}),
              },
            );
          }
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
        const attributionAttempt =
          [...result.attempts].reverse().find((attempt) => attempt.status === "ok") ??
          result.attempts[result.attempts.length - 1];
        const model = attributionAttempt
          ? `${attributionAttempt.provider}/${attributionAttempt.model}`
          : (deps.modelSpec ?? "native");
        const overCeiling = budgetPolicy ? totalTokens > budgetPolicy.runCeiling : false;
        const stoppedReason: "completed" | "max_steps" | "action_ceiling" | "token_ceiling" =
          overCeiling
            ? "token_ceiling"
            : stopCause === "max_steps"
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
        const finalStopCause = overCeiling ? "budget_exhausted" : result.stopCause;
        const finalSummary = overCeiling
          ? result.finalText.trim() ||
            `This run hit its cost ceiling (${totalTokens} of ${budgetPolicy?.runCeiling} tokens).`
          : summary;
        const base = assertOrchestrateOutput({
          summary: finalSummary,
          steps,
          artifacts: artifacts.list(),
          stoppedReason,
        });
        return {
          output: {
            ...base,
            stopCause: finalStopCause,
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
