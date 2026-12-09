import type { ToolsInput } from "@mastra/core/agent";
import { Agent } from "@mastra/core/agent";
import { APPROVAL_GUARDED_TOOLS } from "@noname/contracts";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type {
  ContentDocumentService,
  DocumentStorage,
  LayoutDocumentService,
} from "../../../kernel/documents/ports";
import { ServiceUnavailableError, ValidationError } from "../../../kernel/errors/domain-error";
import type { AIPipeline } from "../../ai-generation/ports";
import { orchestrateSystemPrompt } from "../../ai-generation/prompts/orchestrate-system";
import type { AnalyticsService } from "../../analytics/ports";
import type { LayoutCollabRoomManager } from "../../collab";
import type { IntegrationsService } from "../../integrations/ports";
import type { AggregateRuntime } from "../../runtime/ports";
import type { SecretsService } from "../../secrets/ports";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import { layoutCollabSessionOptions } from "../collab/layout-collab-session-options";
import type { AgentTaskStorage } from "../ports";
import { type AgentBudgetPolicy, exceedsRunCeiling, periodStart, stepDecision } from "../spend";

/** Whether a tool needs a person before use — the same table the admin renders (SRV-EX-08). */
function requiresApproval(tool: string): boolean {
  return APPROVAL_GUARDED_TOOLS.includes(tool);
}

import type { AgentExecuteOptions, AgentExecutor, AgentToolResult } from "../tools";
import { createArtifactCollector } from "./artifacts";
import { type AgentRunContext, createTokenAccumulator, parseAgentRunContext } from "./context";
import { mapMastraSteps, stoppedReasonFromFinish } from "./format-steps";
import { resolveActiveTools } from "./guards";
import { runMockOrchestrate, shouldUseMockOrchestrate } from "./mock-orchestrate";
import { assertOrchestrateOutput, parseOrchestrateOutput } from "./orchestrate-output";
import { buildOrchestrateUserPrompt, parseConversationHistory } from "./orchestrate-prompt";
import { resolvePlannerModel } from "./resolve-planner-model";
import { createGenerateAggregateTypeDraftTool } from "./tools/generate-aggregate-type-draft";
import { createGenerateContentDraftTool } from "./tools/generate-content-draft";
import { createGenerateLayoutDraftTool } from "./tools/generate-layout-draft";
import { createListFolderDocumentsTool } from "./tools/list-folder-documents";
import { createNangoTriggerTool } from "./tools/nango-trigger";
import { createPatchLayoutDraftTool } from "./tools/patch-layout-draft";
import { createReadAnalyticsTool } from "./tools/read-analytics";
import { createReadDocumentTool } from "./tools/read-document";
import { createUpdateDraftFieldTool } from "./tools/update-draft-field";
import type { OrchestrateOutput } from "./types";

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
    registeredAgentId: runContext.registeredAgentId,
    displayName: agentCollabDisplayName(runContext),
  });
}

export interface MastraExecutorDeps {
  secrets: Pick<SecretsService, "resolveLlmApiKey">;
  authorization: AuthorizationPort;
  documents: Pick<
    DocumentStorage,
    | "findDocumentById"
    | "findCollectionIdBySlug"
    | "findCollectionSlug"
    | "listDocuments"
    | "recordDocumentOp"
  >;
  /** Human tool approvals for this run (SRV-EX-08). Absent → no approval-guarded tool may run. */
  approvals?: Pick<AgentTaskStorage, "approvedTools">;
  /** The tenant's spend policy, so the per-run ceiling is the tenant's own (SRV-EX-09). */
  budget?: {
    policy(orgId: string): Promise<AgentBudgetPolicy>;
    /** Tokens the org spent since an instant; the step hook asks this rather than caching a total (SRV-EX-09). */
    spendSince?(orgId: string, since: Date): Promise<number>;
  };
  /** Parking a run that is waiting for a human decision, and the resume that follows (SRV-EX-08). */
  taskStatus?: { parkForApproval(orgId: string, taskId: string, tools: string[]): Promise<void> };
  analytics: Pick<AnalyticsService, "query" | "aggregate">;
  integrations: Pick<IntegrationsService, "triggerOAuthAction">;
  aiPipeline: Pick<AIPipeline, "generateLayout" | "generateContent" | "generateAggregateType">;
  layout: Pick<LayoutDocumentService, "create" | "update" | "get">;
  content: Pick<ContentDocumentService, "create" | "updateById">;
  /**
   * Kept in the composition even though F1 moved the aggregate write to the draft applier: removing it would be a
   * `bootstrap.ts` edit, and the engine is still what `apply` calls (through the agent domain, not this executor).
   */
  runtime: Pick<AggregateRuntime, "define">;
  layoutCollabRooms: Pick<
    LayoutCollabRoomManager,
    "getSpec" | "applySpec" | "flushPersist" | "broadcastAgentTask"
  >;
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

      const tools = {
        readAnalytics: createReadAnalyticsTool(deps.analytics, orgId),
        readDocument: createReadDocumentTool(
          { storage: deps.documents, authorization: deps.authorization, runContext },
          orgId,
        ),
        listFolderDocuments: createListFolderDocumentsTool(
          { storage: deps.documents, authorization: deps.authorization, runContext },
          orgId,
        ),
        nango_trigger: createNangoTriggerTool(deps.integrations, orgId),
        generateLayoutDraft: createGenerateLayoutDraftTool(
          { aiPipeline: deps.aiPipeline, ...sharedToolDeps },
          orgId,
        ),
        generateContentDraft: createGenerateContentDraftTool(
          { aiPipeline: deps.aiPipeline, ...sharedToolDeps },
          orgId,
        ),
        generateAggregateTypeDraft: createGenerateAggregateTypeDraftTool(
          {
            aiPipeline: deps.aiPipeline,
            artifacts,
            tokens: pipelineTokens,
            ...(options?.onDraft ? { drafts: options.onDraft } : {}),
          },
          orgId,
        ),
        updateDraftField: createUpdateDraftFieldTool(
          {
            storage: deps.documents,
            content: deps.content,
            authorization: deps.authorization,
            artifacts,
            runContext,
            collabRuntime,
          },
          orgId,
        ),
        patchLayoutDraft: createPatchLayoutDraftTool(
          {
            storage: deps.documents,
            layout: deps.layout,
            authorization: deps.authorization,
            artifacts,
            runContext,
            layoutCollabRooms: deps.layoutCollabRooms,
            collabRuntime,
          },
          orgId,
        ),
      } satisfies ToolsInput;

      // A run may use an approval-guarded tool only when a person approved that tool for this task. Reading approvals here (rather than trusting the caller) is what
      // makes the five guards a gate: they cannot be enabled by anything except a recorded decision.
      const approved =
        deps.approvals && taskId !== "unknown"
          ? await deps.approvals.approvedTools(orgId, taskId)
          : [];

      // Park rather than proceed without the tools the caller asked for: a run told it may draft that cannot draft is a run whose output is misleading (SRV-EX-08).
      // The trigger is the *requested* allowlist, not a guess mid-model — "this run was created to draft" is known before it starts.
      const blocked = (allowedTools ?? []).filter(
        (tool) => requiresApproval(tool) && !approved.includes(tool),
      );
      if (blocked.length > 0 && deps.taskStatus) {
        await deps.taskStatus.parkForApproval(orgId, taskId, blocked);
        throw new ValidationError(
          "approval",
          `This run needs a person's approval before it can use: ${blocked.join(", ")}`,
        );
      }

      // The policy is resolved once, before the run: the ceiling check at the end and the step-boundary check both read it (SRV-EX-09).
      const budgetPolicy = deps.budget ? await deps.budget.policy(orgId) : null;

      const activeTools = resolveActiveTools(allowedTools, { approved }).filter(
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

        const instructions = orchestrateSystemPrompt({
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

        const result = await agent.generate(userPrompt, {
          maxSteps,
          activeTools: effectiveActiveTools,
          // SRV-EX-09's in-flight half: the budget is checked at each step boundary, and the tenant's policy decides whether work already going may finish.
          ...(budgetPolicy
            ? {
                onStepFinish: async () => {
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

        const steps = mapMastraSteps(result.steps ?? []);
        recordStepSpans(taskId, steps);
        trace.getActiveSpan()?.setAttribute("agent.planner_credential_source", credentialSource);

        const plannerTokensRaw = result.totalUsage?.totalTokens ?? result.usage?.totalTokens ?? 0;
        const tokensSoFar = plannerTokensRaw + pipelineTokens.total();
        // The per-run ceiling (SRV-EX-09): the policy is the tenant's, resolved the same way the pre-enqueue guard resolves it.
        const overCeiling = budgetPolicy ? exceedsRunCeiling(tokensSoFar, budgetPolicy) : false;

        const stoppedReason = overCeiling
          ? ("token_ceiling" as const)
          : stoppedReasonFromFinish(result.finishReason);
        const patchedLayout = steps.some(
          (step) => step.tool === "patchLayoutDraft" && step.status === "ok",
        );
        let summary = result.text?.trim();
        if (!summary) {
          if (overCeiling && budgetPolicy) {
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
