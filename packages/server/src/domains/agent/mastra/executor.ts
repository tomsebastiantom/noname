import { Agent } from "@mastra/core/agent";
import { agentCatalogueEntry } from "@noname/contracts";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";
import { agentSystemPrompt } from "../../ai-generation/prompts/agent-system";
import { orchestrateSystemPrompt } from "../../ai-generation/prompts/orchestrate-system";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import { layoutCollabSessionOptions } from "../collab/layout-collab-session-options";
import type { AgentTaskStorage } from "../ports";
import { type AgentBudgetPolicy, exceedsRunCeiling, periodStart, stepDecision } from "../spend";

import type { AgentExecuteOptions, AgentExecutor, AgentToolResult } from "../tools";
import { createArtifactCollector } from "./artifacts";
import {
  type AgentRunContext,
  createTokenAccumulator,
  parseAgentRunContext,
  runContextAgentIdentity,
} from "./context";
import { mapMastraSteps, stoppedReasonFromFinish } from "./format-steps";
import { blockedApprovalTools, requiresHumanApproval, resolveActiveTools } from "./guards";
import { runMockOrchestrate, shouldUseMockOrchestrate } from "./mock-orchestrate";
import { assertOrchestrateOutput, parseOrchestrateOutput } from "./orchestrate-output";
import { buildOrchestrateUserPrompt, parseConversationHistory } from "./orchestrate-prompt";
import { resolvePlannerModel } from "./resolve-planner-model";
import type { AgentToolDeps } from "./tools/registry";
import "./tools/modules";
import { buildRunTools } from "./tools/registry";
import type { OrchestrateOutput } from "./types";

/**
 * The step-boundary failure that stops a run at its action ceiling (F4 §5.4).
 *
 * A dedicated type, not a generic `ValidationError`: the executor must tell "the tools ran out of allowance" (a normal
 * stop, recorded as `action_ceiling`) from "the model output was wrong" (a failure).
 */
class ActionCeilingError extends Error {
  constructor(readonly ceiling: number) {
    super(`The run reached its action ceiling (${ceiling} tool calls) and stopped`);
    this.name = "ActionCeilingError";
  }
}

function orchestrateEnabled(): boolean {
  const flag = process.env.AGENT_ORCHESTRATE_ENABLED?.trim().toLowerCase();
  return flag !== "false" && flag !== "0";
}

const tracer = trace.getTracer("agent-mastra");

function recordStepSpans(taskId: string, steps: OrchestrateOutput["steps"]): void {
  for (const step of steps) {
    const span = tracer.startSpan(`agent.tool.${step.tool}`);
    span.setAttribute("agent.task_id", taskId);
    span.setAttribute("agent.tool.name", step.tool);
    span.setAttribute("agent.tool.status", step.status);
    span.setAttribute("agent.tool.duration_ms", step.durationMs);
    if (step.status === "error") {
      span.setStatus({ code: SpanStatusCode.ERROR });
    }
    span.end();
  }
}

function agentCollabDisplayName(runContext: AgentRunContext): string {
  const label = runContext.agentLabel?.trim();
  if (label) return label;
  if (runContext.agentSlug) return `Agent: ${runContext.agentSlug}`;
  return "Agent";
}

function pushAgentTaskActivity(
  rooms: MastraExecutorDeps["layoutCollabRooms"],
  runContext: AgentRunContext,
  phase: "started" | "ended",
): void {
  if (!runContext.targetLayoutDocumentId) return;
  rooms.broadcastAgentTask(runContext.orgId, runContext.targetLayoutDocumentId, {
    type: "agent-task",
    phase,
    taskId: runContext.taskId,
    registeredAgentId: runContextAgentIdentity(runContext),
    displayName: agentCollabDisplayName(runContext),
  });
}

/**
 * The executor's dependencies: the tool surface (`AgentToolDeps`, owned by the seam) plus the run-lifecycle ports this
 * file is the only reader of (approvals, spend, parking).
 */
export interface MastraExecutorDeps extends AgentToolDeps {
  /** Human tool approvals for this run (SRV-EX-08). Absent → no approval-guarded tool may run. */
  approvals?: Pick<AgentTaskStorage, "approvedTools"> &
    Partial<Pick<AgentTaskStorage, "rejectedTools">>;
  /** The tenant's spend policy, so the per-run ceiling is the tenant's own (SRV-EX-09). */
  budget?: {
    policy(orgId: string): Promise<AgentBudgetPolicy>;
    /** Tokens the org spent since an instant; the step hook asks this rather than caching a total (SRV-EX-09). */
    spendSince?(orgId: string, since: Date): Promise<number>;
  };
  /** Parking a run that is waiting for a human decision, and the resume that follows (SRV-EX-08). */
  taskStatus?: {
    parkForApproval(orgId: string, taskId: string, tools: string[]): Promise<boolean>;
  };
}

export function createMastraExecutor(deps: MastraExecutorDeps): AgentExecutor {
  return {
    /** Orchestration is Mastra's; the legacy pipeline owns the single-shot generators. */
    handles: (type) => type === "orchestrate",
    async execute(orgId, type, prompt, input, options?: AgentExecuteOptions) {
      if (type !== "orchestrate") {
        throw new ValidationError(
          "type",
          `Mastra executor only handles orchestrate tasks, got ${type}`,
        );
      }
      if (!orchestrateEnabled()) {
        throw new ServiceUnavailableError(
          "Orchestrate agent tasks are disabled (AGENT_ORCHESTRATE_ENABLED=false)",
        );
      }

      const taskId = String(input.taskId ?? "unknown");
      const maxSteps = Number(input.maxSteps ?? process.env.AGENT_MAX_STEPS ?? "10");
      const modelSpec = process.env.MASTRA_PLANNER_MODEL?.trim() || "openai/gpt-4o-mini";
      const { model, credentialSource } = await resolvePlannerModel(orgId, deps.secrets, modelSpec);
      const runContext = parseAgentRunContext(orgId, input);
      const artifacts = createArtifactCollector();
      const pipelineTokens = createTokenAccumulator();
      const collabRuntime = createAgentCollabRuntime();

      const allowedTools = Array.isArray(input.allowedTools)
        ? input.allowedTools.filter((value): value is string => typeof value === "string")
        : null;

      const sharedToolDeps = {
        artifacts,
        tokens: pipelineTokens,
        runContext,
        // F1: proposals go to the worker's sink; there is deliberately no live-write fallback.
        ...(options?.onDraft ? { drafts: options.onDraft } : {}),
      };

      // F4 §5.1: the tools come from the seam, selected by the run's catalogue type. `scope` carries what one run
      // contributes (its sink, artifacts, token meter, context); `deps` carries what the deployment contributes.
      const agentType =
        typeof input.agentType === "string" && input.agentType.trim()
          ? input.agentType.trim()
          : (runContext?.agentType ?? null);
      const scope = { orgId, collabRuntime, ...sharedToolDeps };
      const tools = buildRunTools(deps, scope, agentType);

      // A run may use an approval-guarded tool only when a person approved that tool for this task. Reading approvals here (rather than trusting the caller) is what
      // makes the five guards a gate: they cannot be enabled by anything except a recorded decision.
      const approved =
        deps.approvals && taskId !== "unknown"
          ? await deps.approvals.approvedTools(orgId, taskId)
          : [];

      // AR-D1/D-3: a rejection is consumed here as the child's explicit terminal outcome. A
      // correction that lands before this worker reads the row replaces the approval row (upsert)
      // and is therefore honoured; a late correction after the child failed cannot revive it.
      const requestedGuarded = (allowedTools ?? []).filter(requiresHumanApproval);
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

      // Park rather than proceed without the tools the caller asked for: a run told it may draft that cannot draft is a run whose output is misleading (SRV-EX-08).
      // The trigger is the *requested* allowlist, not a guess mid-model — "this run was created to draft" is known before it starts.
      // Re-read immediately before the park decision so a decision that landed while the run was
      // being set up is honoured (the narrow race between this read and the park CAS is an
      // accepted residual recorded in docs/progress/L71.md).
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
      const blocked = blockedApprovalTools(allowedTools ?? [], approvedNow);
      if (blocked.length > 0 && deps.taskStatus) {
        const won = await deps.taskStatus.parkForApproval(orgId, taskId, blocked);
        if (!won) {
          // Cancelled/timed out between our claim and the park: never park or continue as if
          // still active; a later approval must not revive the failed child.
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

      // The policy is resolved once, before the run: the ceiling check at the end and the step-boundary check both read it (SRV-EX-09).
      const budgetPolicy = deps.budget ? await deps.budget.policy(orgId) : null;

      const activeTools = resolveActiveTools(allowedTools, { approved: approvedNow }).filter(
        (name) => name in tools,
      );

      if (shouldUseMockOrchestrate()) {
        const mockResult = await runMockOrchestrate(
          deps,
          orgId,
          prompt,
          input,
          activeTools,
          options?.onProgress,
          options?.onDraft,
          agentType,
        );
        const mockOutput = parseOrchestrateOutput(mockResult.output);
        if (mockOutput) recordStepSpans(taskId, mockOutput.steps);
        return mockResult;
      }

      try {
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

        let effectiveActiveTools = activeTools;
        if (layoutSpecJson) {
          // Spec is in the system prompt — skip discovery tools so the planner patches immediately.
          effectiveActiveTools = activeTools.filter(
            (name) => name !== "readDocument" && name !== "listFolderDocuments",
          );
        }

        const instructions = agentType
          ? // A typed agent gets the agent prompt: read, then propose. The editor prompt below tells the model to patch
            // the open page, which is the wrong job *and* a live write it no longer has the tool for (F4 D10).
            agentSystemPrompt({
              orgId,
              taskId,
              agentType,
              ...(runContext?.agentSlug ? { agentSlug: runContext.agentSlug } : {}),
              ...(runContext?.agentLabel ? { agentLabel: runContext.agentLabel } : {}),
              tools: effectiveActiveTools,
              draftKinds: agentCatalogueEntry(agentType)?.draftKinds ?? [],
              ...(layoutSpecJson
                ? { untrusted: [{ label: "layout-spec", value: layoutSpecJson }] }
                : {}),
            })
          : orchestrateSystemPrompt({
              orgId,
              taskId,
              agentSlug: runContext?.agentSlug,
              targetLayoutDocumentId: runContext?.targetLayoutDocumentId,
              layoutSpecJson,
              pageContext,
            });

        const conversationHistory = parseConversationHistory(input);
        const userPrompt = buildOrchestrateUserPrompt(prompt, conversationHistory);

        if (runContext?.targetLayoutDocumentId) {
          await collabRuntime.ensureLayoutSession(
            layoutCollabSessionOptions(runContext, runContext.targetLayoutDocumentId),
          );
          pushAgentTaskActivity(deps.layoutCollabRooms, runContext, "started");
        }

        const agent = new Agent({
          id: "noname-orchestrator",
          name: "Noname Orchestrator",
          instructions,
          model,
          tools,
        });

        await options?.onProgress?.(
          assertOrchestrateOutput({
            summary: `Planning with ${modelSpec}…`,
            steps: [],
            artifacts: [],
            stoppedReason: "completed",
          }) as unknown as Record<string, unknown>,
        );

        // F4 §5.4, enforcement point 3: the per-agent action cap. The worker resolved the ceiling once (point 2) and
        // recorded it on the run; counting happens here because this is the only place that sees every tool call.
        const actionCeiling =
          typeof input.actionCeiling === "number" && Number.isFinite(input.actionCeiling)
            ? Math.max(1, Math.floor(input.actionCeiling))
            : null;
        let actions = 0;

        let result: Awaited<ReturnType<typeof agent.generate>> | null = null;
        let ceilingHit: ActionCeilingError | null = null;
        try {
          result = await agent.generate(userPrompt, {
            maxSteps,
            activeTools: effectiveActiveTools,
            // SRV-EX-09's in-flight half: the budget is checked at each step boundary, and the tenant's policy decides whether work already going may finish.
            ...(budgetPolicy || actionCeiling
              ? {
                  onStepFinish: async (step: { toolCalls?: unknown[] }) => {
                    if (options?.isCancelled && (await options.isCancelled())) {
                      throw new DomainError("Agent run was cancelled", "AGENT_CANCELLED", 409);
                    }
                    if (actionCeiling) {
                      actions += Array.isArray(step?.toolCalls) ? step.toolCalls.length : 0;
                      if (actions >= actionCeiling) {
                        throw new ActionCeilingError(actionCeiling);
                      }
                    }
                    if (!budgetPolicy) return;
                    const spend = deps.budget?.spendSince
                      ? await deps.budget.spendSince(orgId, periodStart(new Date()))
                      : 0;
                    const decision = stepDecision({ spend, policy: budgetPolicy });
                    if (decision.action === "stop") {
                      throw new ValidationError(
                        "budget",
                        `The agent budget for this period was exhausted mid-run (${spend} of ${budgetPolicy.monthlyBudget} tokens); the run stopped at a step boundary`,
                      );
                    }
                  },
                }
              : {}),
          });
        } catch (error) {
          // An action-ceiling stop is a *stop*, not a failure: the run did its job for as long as its policy allowed.
          // Every other error (a budget stop, a provider failure) keeps its own path.
          if (error instanceof ActionCeilingError) {
            ceilingHit = error;
          } else {
            throw error;
          }
        }

        const steps = mapMastraSteps((result?.steps ?? []) as Parameters<typeof mapMastraSteps>[0]);
        recordStepSpans(taskId, steps);
        trace.getActiveSpan()?.setAttribute("agent.planner_credential_source", credentialSource);
        if (ceilingHit)
          trace.getActiveSpan()?.setAttribute("agent.action_ceiling", ceilingHit.ceiling);

        const plannerTokensRaw = result?.totalUsage?.totalTokens ?? result?.usage?.totalTokens ?? 0;
        const tokensSoFar = plannerTokensRaw + pipelineTokens.total();
        // The per-run ceiling (SRV-EX-09): the policy is the tenant's, resolved the same way the pre-enqueue guard resolves it.
        const overCeiling = budgetPolicy ? exceedsRunCeiling(tokensSoFar, budgetPolicy) : false;

        const stoppedReason = ceilingHit
          ? ("action_ceiling" as const)
          : overCeiling
            ? ("token_ceiling" as const)
            : stoppedReasonFromFinish(result?.finishReason);
        const patchedLayout = steps.some(
          (step) => step.tool === "patchLayoutDraft" && step.status === "ok",
        );
        let summary = result?.text?.trim();
        if (!summary) {
          if (stoppedReason === "action_ceiling" && actionCeiling) {
            summary = `This run reached its action ceiling (${actionCeiling} tool calls) and stopped. Review what it proposed and send a narrower request for the rest.`;
          } else if (overCeiling && budgetPolicy) {
            summary = `This run hit its cost ceiling (${tokensSoFar} of ${budgetPolicy.runCeiling} tokens). Clear chat and send a smaller edit.`;
          } else if (stoppedReason === "max_steps") {
            summary =
              "Reached the step limit before applying the edit. Clear chat and try again — the layout spec is already loaded.";
          } else if (!patchedLayout && prompt.toLowerCase().includes("sale")) {
            summary =
              "Could not apply the layout change this run. Clear chat and send the edit again.";
          } else {
            summary = "Run completed";
          }
        }

        const output: OrchestrateOutput = assertOrchestrateOutput({
          summary,
          steps,
          artifacts: artifacts.list(),
          stoppedReason,
        });

        const tokens = tokensSoFar;

        return {
          output: output as unknown as Record<string, unknown>,
          model: modelSpec,
          tokens,
        } satisfies AgentToolResult;
      } finally {
        if (runContext?.targetLayoutDocumentId) {
          pushAgentTaskActivity(deps.layoutCollabRooms, runContext, "ended");
        }
        try {
          await collabRuntime.close();
        } catch (err) {
          console.error("[agent-mastra] collab runtime close failed", err);
        }
      }
    },
  };
}
