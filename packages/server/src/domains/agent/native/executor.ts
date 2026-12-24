import { agentCatalogueEntry, LLM_ERROR_CODES, type LlmErrorCode } from "@noname/contracts";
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
  LLM_CHANNELS,
  type LlmAgentRunSelection,
  type LlmAgentRunSelectionResolver,
  type LlmFunding,
  llmError,
  tokensFromProviderUsage,
} from "../../llm";
import {
  createTraceContext,
  normalizeTraceContext,
  type TraceContext,
  type TraceStore,
} from "../../traces";
import { createArtifactCollector } from "../artifacts";
import { resolveRunAuthority } from "../authority";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import { createTokenAccumulator, parseAgentRunContext } from "../context";
import type { AgentExecutorLifecycleDeps } from "../executor-deps";
import type { AgentLlmRuntime } from "../llm-runtime";
import { assertOrchestrateOutput } from "../orchestrate-output";
import { buildOrchestrateUserPrompt, parseConversationHistory } from "../orchestrate-prompt";
import type { ApprovalResumeClaim } from "../ports";
import { bindGenerationForRun } from "../run-generation";
import { DEFAULT_ACTIONS_PER_RUN } from "../spend";
import { isToolDenied } from "../tool-guards";
import type { AgentExecuteOptions, AgentExecutor, AgentToolResult } from "../tools";
import type { AgentStepRecord } from "../types";
import type { AgentLoopResult } from "./loop";
import {
  type AgentLoopHooks,
  type LoopApprovalDecision,
  type LoopBudget,
  type LoopTool,
  runAgentLoop,
} from "./loop";
import { createNativeTools } from "./tools";
import { createNativeLoopTracer } from "./trace";
import { toolCallsOf } from "./transcript";
import type {
  AgentLoopTracer,
  CanonicalMessage,
  ModelGateway,
  ModelReference,
  TokenUsage,
  ToolCall,
} from "./types";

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

/** The parked model batch: the last assistant message's tool_calls (order preserved). */
function lastAssistantToolCalls(transcript: readonly CanonicalMessage[]): ToolCall[] {
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const message = transcript[index];
    if (message?.role !== "assistant") continue;
    const calls = toolCallsOf(message);
    if (calls.length > 0) return calls;
  }
  return [];
}

/** Read the structured model reference from a run input (L3 validates the request boundary). */
function readModelRef(value: unknown, field: string): ModelReference | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(field, "must be a structured model reference {providerId, modelId}");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.providerId !== "string" ||
    !record.providerId.trim() ||
    typeof record.modelId !== "string" ||
    !record.modelId.trim()
  ) {
    throw new ValidationError(field, "must be a structured model reference {providerId, modelId}");
  }
  return { providerId: record.providerId.trim(), modelId: record.modelId.trim() };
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
    /** AR-AA1: legacy converted tools are re-checked with their declared human permission. */
    toolNames?: readonly string[];
  }) => Promise<{ ok: boolean; reason?: string }>;
  /** The run's stored capability snapshot; narrows offered tools so never-granted ones are not offered. */
  resolveGrantedCapabilities?: (input: {
    orgId: string;
    runId: string;
  }) => Promise<readonly string[] | null>;
  trace?: TraceStore;
  /**
   * Static structured model reference for tests/unit callers; production resolves the run's model
   * (and explicit BYOK credential choice) through `resolveRunSelection` over the `llm` domain.
   * `funding`/`credentialId`/`userId`/`channel` pin the selection context for those static callers
   * (e.g. agent-eval live) so the gateway's call-time re-resolution uses the same path.
   */
  model?: ModelReference;
  funding?: LlmFunding;
  credentialId?: string;
  userId?: string | null;
  channel?: string | null;
  /** Static per-run token ceiling for tests/eval callers (production reads it from selection). */
  runTokensLimit?: number | null;
  /**
   * Resolve the run's model/credential through `llm` selection (effective allowlist + defaults).
   * A missing default / out-of-allowlist choice throws the typed `LlmError` before any model call.
   */
  resolveRunSelection?: LlmAgentRunSelectionResolver;
  /**
   * LLM RFC: per-attempt admission re-check (org/user/key monthly + run ceiling) for the concrete
   * credential/model the gateway is about to call. The executor binds the run's org/user/agent/channel.
   */
  assertAttemptAdmission?: AgentLlmRuntime["assertAttemptAdmission"];
  /** LLM RFC: write one `llm_usage` row per committed provider attempt. */
  recordUsage?: AgentLlmRuntime["recordUsage"];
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
      // AR-AA1/I1: the ONE ceiling resolver for offer and dispatch: actor permissions ∩
      // catalogue ∩ internal channel ∩ the stored capability snapshot. There is no pre-model
      // approval park any more; a guarded effect pauses inside the loop only after the model
      // selected it and its arguments were parsed/validated.
      const authority = resolveRunAuthority({
        agentType,
        allowedTools: requestedTools,
        ...(agentType ? { catalogueTools: agentCatalogueEntry(agentType)?.tools ?? [] } : {}),
        actor: runContext?.actorGrant ?? null,
        channel: "internal",
        grantedCapabilities: grantedCapabilities ?? null,
      });
      const authorityAllowed = new Set(authority.allowedTools);
      let resumeClaim: ApprovalResumeClaim | null = null;
      if (deps.approvals && taskId !== "unknown") {
        try {
          resumeClaim = await deps.approvals.claimApprovalResume(orgId, taskId);
        } catch (cause) {
          noteSwallowed("agent.native.executor#approval-resume-claim", cause);
          throw new DomainError(
            "The agent run approvals could not be resolved",
            "AGENT_RUN_FAILED",
            500,
            { cause: "approval_resume_claim_failed", stopCause: "failed" },
          );
        }
      }
      if (options?.isCancelled && (await options.isCancelled())) {
        throw new DomainError("Agent run was cancelled", "AGENT_CANCELLED", 409);
      }

      // The run's structured model reference is resolved once, before any model call: from the
      // `llm` selection port in production (honoring an explicit run choice), or the static
      // test reference. A missing default is a typed LLM error, never an env/mock fallback.
      const requestedModel = readModelRef(input.model, "model");
      const requestedCredentialId =
        typeof input.credentialId === "string" && input.credentialId.trim()
          ? input.credentialId.trim()
          : null;
      let resolvedModel: ModelReference | undefined;
      let resolvedFallbackModels: LlmAgentRunSelection["fallbackModels"];
      let resolvedCredentialId: string | undefined;
      let resolvedFunding: LlmFunding | undefined;
      let resolvedUserId: string | null | undefined;
      let resolvedChannel: string | null | undefined;
      let resolvedRunTokensLimit: number | null | undefined;
      // Empty `onBehalfOf` means "no user context" (an engine-started run), not a user named "".
      const actorUserId = runContext?.onBehalfOf || null;
      if (deps.resolveRunSelection) {
        const selected = await deps.resolveRunSelection({
          orgId,
          agentType,
          userId: actorUserId,
          ...(requestedModel ? { requestedModel } : {}),
          ...(requestedCredentialId ? { requestedCredentialId } : {}),
        });
        resolvedModel = selected.model;
        resolvedFallbackModels = selected.fallbackModels;
        resolvedCredentialId = selected.credentialId ?? undefined;
        resolvedFunding = selected.funding;
        resolvedUserId = selected.userId;
        resolvedChannel = selected.channel;
        resolvedRunTokensLimit = selected.runTokensLimit;
      } else if (deps.model) {
        resolvedModel = deps.model;
        resolvedFunding = deps.funding;
        resolvedCredentialId = deps.credentialId;
        resolvedUserId = deps.userId ?? actorUserId;
        resolvedChannel = deps.channel ?? LLM_CHANNELS.worker;
        resolvedRunTokensLimit = deps.runTokensLimit;
      }
      if (!resolvedModel) {
        throw llmError("LLM_NO_DEFAULT_MODEL", "No model reference was resolved for this run");
      }

      const artifacts = createArtifactCollector();
      const tokens = createTokenAccumulator();
      // The loop's charged-total mirror (actual usage, else the reserved estimate for a
      // reached-but-unknown planner attempt). Tool-side generation admission reads this plus the
      // tool tokens so its per-run ceiling check sees the same spend the run will report (P2-4).
      let loopChargedTokens = 0;
      const collabRuntime = createAgentCollabRuntime();
      const scope = {
        orgId,
        artifacts,
        tokens,
        runContext,
        ...(options?.onDraft ? { drafts: options.onDraft } : {}),
        collabRuntime,
      };
      // Tool-called generation inherits this run's actor/run context, so a generation tool cannot
      // escape the starter's user/member or per-run limits (LLM RFC §6.3); the composition checks
      // admission and records usage against this actor/run.
      const toolDeps = {
        ...deps,
        aiPipeline: bindGenerationForRun(deps.aiPipeline, () => ({
          ...(actorUserId ? { userId: actorUserId } : {}),
          ...(agentType ? { agentType } : {}),
          channel: resolvedChannel ?? LLM_CHANNELS.worker,
          runId: taskId,
          taskId,
          runTokensUsed: loopChargedTokens + tokens.total(),
          // A tool-called generation is part of the same run, so it must spend on the run's pinned
          // selection (model/credential/funding resolved at task creation) rather than re-resolving
          // the org default. Without this, an explicit BYOK key choice silently fell back to the
          // default key for tool calls: a run could spend across two keys or fail on an exhausted
          // default even though the chosen key had room.
          ...(resolvedModel ? { model: resolvedModel } : {}),
          ...(resolvedCredentialId ? { credentialId: resolvedCredentialId } : {}),
          ...(resolvedFunding ? { funding: resolvedFunding } : {}),
        })),
      };
      const toolset = createNativeTools({
        deps: toolDeps,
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
      // Only tools inside the resolved authority ceiling are handed to the loop; the loop's
      // unknown-tool refusal is therefore the dispatch enforcement. Denied tools never appear.
      const activeTools = toolset.tools.filter(
        (tool) => !isToolDenied(tool.name) && authorityAllowed.has(tool.name),
      );
      const activeCapabilityNames = [
        ...new Set(
          activeTools
            .filter((tool) => toolset.capabilityTools.has(tool.name))
            .map((tool) => tool.capabilityName),
        ),
      ].sort();

      try {
        // Model-facing tool list: every tool inside the ceiling, guarded effects included. A
        // guarded call pauses only when the model actually invokes it with arguments.
        const offeredToolIds = activeTools.map((tool) => tool.name);
        const resumedToolCalls = resumeClaim ? lastAssistantToolCalls(resumeClaim.transcript) : [];
        const resumedApprovalDecisions: LoopApprovalDecision[] = resumeClaim
          ? resumeClaim.items.flatMap((item) =>
              item.decision === "pending"
                ? []
                : [
                    {
                      itemId: item.id,
                      tool: item.tool,
                      toolCallId: item.toolCallId,
                      argsHash: item.argsHash,
                      decision: item.decision,
                    },
                  ],
            )
          : [];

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
              ...(runContext?.targetLocale ? { targetLocale: runContext.targetLocale } : {}),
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
        // tokens are counted in the run's total below and checked against the llm per-run ceiling at
        // completion; they are not retro-reserved on the parent envelope (recorded boundary). The
        // tool actor's run-tokens-so-far DOES include the loop's charged actual-or-reserved total.
        const boundAdmitAttempt = deps.assertAttemptAdmission
          ? async (attemptInput: {
              attempt: number;
              providerId: string;
              modelId: string;
              credentialId: string;
              funding: LlmFunding;
              runTokensUsed: number;
            }) => {
              await deps.assertAttemptAdmission?.({
                orgId,
                userId: actorUserId,
                agentType,
                channel: resolvedChannel ?? LLM_CHANNELS.worker,
                model: { providerId: attemptInput.providerId, modelId: attemptInput.modelId },
                providerId: attemptInput.providerId,
                credentialId: attemptInput.credentialId,
                funding: attemptInput.funding,
                runTokensUsed: attemptInput.runTokensUsed,
                attempt: attemptInput.attempt,
              });
            }
          : undefined;
        const boundRecordUsage = deps.recordUsage
          ? async (usageInput: {
              attempt: number;
              providerId: string;
              modelId: string;
              credentialId: string;
              funding: LlmFunding;
              status: "ok" | "error";
              usage: TokenUsage;
            }) => {
              const mapped = tokensFromProviderUsage(usageInput.usage);
              await deps.recordUsage?.({
                orgId,
                userId: actorUserId,
                agentType,
                runId: taskId,
                taskId,
                credentialId: usageInput.credentialId,
                providerId: usageInput.providerId,
                funding: usageInput.funding,
                model: usageInput.modelId,
                tokensIn: mapped.tokensIn,
                tokensOut: mapped.tokensOut,
                tokensTotal: mapped.tokensTotal,
              });
            }
          : undefined;

        await options?.onProgress?.(
          assertOrchestrateOutput({
            summary: `Planning with ${resolvedModel.modelId}…`,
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
          ...(resumeClaim
            ? {
                history: resumeClaim.transcript,
                resumedToolCalls,
                approvalDecisions: resumedApprovalDecisions,
                initialToolCallsUsed: resumeClaim.toolCallsUsed,
              }
            : { system: instructions }),
          prompt: resumeClaim
            ? "The human has decided the pending guarded tool calls; their results are above. Continue the task and finish."
            : buildOrchestrateUserPrompt(prompt, parseConversationHistory(input)),
          model: resolvedModel,
          ...(resolvedFallbackModels && resolvedFallbackModels.length > 0
            ? { fallbackModels: resolvedFallbackModels }
            : {}),
          ...(resolvedCredentialId ? { credentialId: resolvedCredentialId } : {}),
          // Pin the selected funding path and policy scope for the gateway's call-time credential
          // re-resolution (review S4): the re-check still re-validates credential state and
          // allowlists, but it must not switch BYOK <-> platform or drop agentType/channel/userId.
          ...(resolvedFunding ? { funding: resolvedFunding } : {}),
          ...(resolvedUserId ? { userId: resolvedUserId } : {}),
          ...(resolvedChannel ? { channel: resolvedChannel } : {}),
          ...(deps.maxOutputTokens !== undefined ? { maxOutputTokens: deps.maxOutputTokens } : {}),
          maxSteps,
          maxToolCalls,
          reserveTokensPerAttempt: reservation,
          ...(deps.budgetLedger ? { budget: deps.budgetLedger } : {}),
          ...(boundAdmitAttempt ? { admitAttempt: boundAdmitAttempt } : {}),
          ...(boundRecordUsage ? { recordAttemptUsage: boundRecordUsage } : {}),
          onChargedTokens: (charged) => {
            loopChargedTokens = charged;
          },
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
                    toolNames: activeTools.map((tool) => tool.name),
                  }) ?? Promise.resolve({ ok: true }),
              }
            : {}),
          ...(options?.isCancelled ? { isCancelled: options.isCancelled } : {}),
          ...(deps.cancellationPollMs ? { cancellationPollMs: deps.cancellationPollMs } : {}),
          ...(deps.hooks ? { hooks: deps.hooks } : {}),
          ...(tracer ? { tracer } : {}),
        });

        const stopCause = result.stopCause;
        // Winning/last provider attempt attribution. Success reports it on the result; failure
        // attaches it to the thrown DomainError so the worker records the actual payer/key even on
        // the failure path (review round 1 P2-10).
        const attributionAttempt =
          [...result.attempts].reverse().find((attempt) => attempt.status === "ok") ??
          result.attempts[result.attempts.length - 1];
        const failureAttribution = attributionAttempt
          ? {
              attribution: {
                providerId: attributionAttempt.providerId,
                credentialId: attributionAttempt.credentialId,
                funding: attributionAttempt.funding,
                model: attributionAttempt.modelId,
              },
            }
          : {};
        if (stopCause === "cancelled") {
          if (result.reason?.startsWith("kill_switch")) {
            throw new DomainError("Agent run was stopped by the kill switch", "AGENT_KILLED", 409, {
              stopCause: "cancelled",
              ...failureAttribution,
            });
          }
          throw new DomainError("Agent run was cancelled", "AGENT_CANCELLED", 409, {
            stopCause: "cancelled",
            ...failureAttribution,
          });
        }
        if (stopCause === "approval_required") {
          const parkedCalls = result.approvalRequired?.toolCalls ?? [];
          const blockedTools = [...new Set(parkedCalls.map((call) => call.toolName))];
          if (deps.taskStatus && blockedTools.length > 0) {
            // One request per park, one item per concrete guarded call: the model's real provider
            // toolCallIds + canonical argsHashes. The request also carries the run trace carrier
            // so the decision-time span is parented under this run without a second trace model.
            const won = await deps.taskStatus.parkForApproval(orgId, taskId, {
              items: parkedCalls.map((call) => ({
                tool: call.toolName,
                toolCallId: call.toolCallId,
                argsHash: call.argsHash,
                args: call.args,
                argsPreview: call.argsPreview,
                effect: call.effect,
              })),
              traceContext: runTraceContext(),
              transcript: result.messages,
              toolCallsUsed: result.toolCalls,
              createdBy: runContext?.onBehalfOf || null,
            });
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
              ...failureAttribution,
            },
          );
        }
        if (stopCause === "failed" || stopCause === "invalid_output") {
          // A typed LLM failure (model outside the allowlist, revoked/disabled/expired credential,
          // Vault outage, platform fallback disabled, mid-run limit) keeps its code so the worker
          // and tests can tell it apart from a generic run failure. The loop carries the code in
          // `result.error.type`; nothing here converts it to a plain error.
          const errorType = result.error?.type;
          if (
            stopCause === "failed" &&
            errorType &&
            (LLM_ERROR_CODES as readonly string[]).includes(errorType)
          ) {
            throw llmError(errorType as LlmErrorCode, result.reason ?? "The LLM run failed", {
              stopCause,
              cause: errorType,
              ...failureAttribution,
            });
          }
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
              ...failureAttribution,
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
                ...failureAttribution,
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
        // `agent_tasks.model` carries the model id; `provider_id`/`credential_id`/`funding` come from
        // the winning provider attempt so the run row records who actually paid (RFC §5.4/§6.4).
        const model = attributionAttempt ? attributionAttempt.modelId : resolvedModel.modelId;
        // The llm per-run token ceiling (min(user.runTokens, credential.runTokens), fed into the
        // run-tree envelope for planner attempts) also bounds tool-side generation tokens at
        // completion; an uncapped policy has no ceiling.
        const runCeiling = resolvedRunTokensLimit ?? null;
        const overCeiling = runCeiling !== null && totalTokens > runCeiling;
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
            `This run hit its token ceiling (${totalTokens} of ${runCeiling} tokens).`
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
          ...(attributionAttempt
            ? {
                providerId: attributionAttempt.providerId,
                credentialId: attributionAttempt.credentialId,
                funding: attributionAttempt.funding,
              }
            : {}),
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
