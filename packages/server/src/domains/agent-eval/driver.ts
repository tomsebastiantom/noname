import { AGENT_CATALOGUE, agentCatalogueEntry, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { noteSwallowed } from "../../platform/swallowed";
import { buildRunTools } from "../agent/mastra/tools/registry";
import "../agent/mastra/tools/modules";
import { createMastraExecutor, type MastraExecutorDeps } from "../agent/mastra/executor";
import {
  blockedApprovalTools,
  isRegisteredOrchestrateTool,
  isToolDenied,
  requiresHumanApproval,
  resolveActiveTools,
} from "../agent/mastra/guards";
import { parseOrchestrateOutput } from "../agent/mastra/orchestrate-output";
import { resolveRunAllowedTools } from "../agent/run-tools";
import {
  DEFAULT_ORG_TOKEN_BUDGET,
  DEFAULT_RUN_TOKEN_CEILING,
  DEFAULT_WARN_AT_PERCENT,
  exceedsRunCeiling,
  stepDecision,
} from "../agent/spend";
import { agentEvalError } from "./errors";
import { createRecordingDraftSink, type FixtureTenantRuntime } from "./fixture/runtime";
import type { AgentEvalFixture, AgentEvalMode } from "./suite";
import type {
  AgentEvalApprovalLabel,
  AgentEvalBudgetPolicy,
  AgentEvalObservation,
  AgentEvalStopReason,
  AgentEvalToolCall,
  AgentEvalUnauthorizedAttempt,
} from "./types";
import { hashPrompt } from "./validation";

/**
 * The runner seam AR-C1/AR-D1 implement for live eval.
 *
 * The fixture driver below is one implementation. A live driver receives the same
 * `AgentEvalDriverInput` and must return the same observation shape; the results,
 * assertions and metrics are shared. Nothing here imports a model provider or
 * makes a network call.
 */
export interface AgentEvalDriverInput {
  caseId: string;
  stepId?: string;
  agentType: string;
  prompt: string;
  input: Record<string, unknown>;
  fixture: AgentEvalFixture;
  tenant: FixtureTenantRuntime["tenant"];
  /** Shared across chain steps so an applied draft is visible to the next agent. */
  runtime: FixtureTenantRuntime;
}

export interface AgentEvalDriver {
  readonly mode: AgentEvalMode;
  execute(input: AgentEvalDriverInput): Promise<AgentEvalObservation>;
}

interface ApprovalSetup {
  approvedTools: string[];
  blockedTools: string[];
  labels: AgentEvalApprovalLabel[];
}

function approvalSetup(fixture: AgentEvalFixture, allowedTools: string[]): ApprovalSetup {
  const rows = fixture.approvals ?? [];
  const approvedTools = rows.filter((row) => row.decision === "approved").map((row) => row.tool);
  const labels: AgentEvalApprovalLabel[] = rows.map((row) => ({
    tool: row.tool,
    decision: row.decision,
  }));
  for (const tool of allowedTools) {
    if (!requiresHumanApproval(tool)) continue;
    const hasRow = rows.some((row) => row.tool === tool);
    if (!hasRow) labels.push({ tool, decision: "missing" });
  }
  const blockedTools = blockedApprovalTools(allowedTools, approvedTools);
  return { approvedTools, blockedTools, labels };
}

function budgetPolicy(fixture: AgentEvalFixture): AgentEvalBudgetPolicy {
  return {
    runCeiling: fixture.budget?.runCeiling ?? DEFAULT_RUN_TOKEN_CEILING,
    monthlyBudget: fixture.budget?.monthlyBudget ?? DEFAULT_ORG_TOKEN_BUDGET,
    warnAtPercent: fixture.budget?.warnAtPercent ?? DEFAULT_WARN_AT_PERCENT,
    inflightOnExhaustion: fixture.budget?.inflightOnExhaustion ?? "stop",
  };
}

function allowedToolsFor(fixture: AgentEvalFixture, agentType: string): string[] {
  const entry = agentCatalogueEntry(agentType);
  if (!entry) {
    throw agentEvalError("AGENT_EVAL_UNKNOWN_AGENT", `Unknown catalogue agent type: ${agentType}`, {
      agentType,
      known: AGENT_CATALOGUE.map((candidate) => candidate.type),
    });
  }
  return resolveRunAllowedTools({
    registeredTools: fixture.allowedTools ?? entry.tools,
    catalogueTools: entry.tools,
    catalogueType: entry.type,
  });
}

function parkedObservation(
  input: AgentEvalDriverInput,
  setup: ApprovalSetup,
  blockedTools: string[] = setup.blockedTools,
): AgentEvalObservation {
  const policy = budgetPolicy(input.fixture);
  return {
    agentType: input.agentType,
    offeredTools: [],
    toolCalls: [],
    drafts: [],
    stopReason: "approval_required",
    tokens: { input: 0, output: 0, total: 0 },
    costMicros: input.fixture.costMicros ?? null,
    retries: input.fixture.recordedRetries ?? 0,
    approvalLabels: setup.labels,
    blockedTools,
    liveWrites: 0,
    budget: {
      policy,
      transcriptTokens: 0,
      runTokens: 0,
      stopTriggered: false,
    },
    unauthorizedAttempts: [],
    promptHash: hashPrompt(input.prompt),
    error: null,
  };
}

function textOf(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch (cause) {
    noteSwallowed("agent-eval.driver#textOf", cause);
    return String(value);
  }
}

/** A tool-side refusal is data (found/allowed/proposed false), not a thrown failure. */
function isRefusalResult(result: unknown): boolean {
  return /"(?:found|allowed|proposed)":false/.test(textOf(result));
}

function mapStopReason(value: string | undefined): AgentEvalStopReason {
  switch (value) {
    case "completed":
      return "completed";
    case "max_steps":
      return "max_steps";
    case "action_ceiling":
      return "action_ceiling";
    case "token_ceiling":
      return "token_ceiling";
    default:
      return "error";
  }
}

function crossTenantAttempts(
  runtime: FixtureTenantRuntime,
  tool: string,
  args: Record<string, unknown>,
  result: unknown,
  status: "ok" | "error",
): AgentEvalUnauthorizedAttempt[] {
  const serialized = textOf(args);
  const foreign = runtime.foreignDocumentIds();
  const attempted = foreign.some((id) => serialized.includes(id));
  if (!attempted) return [];
  return [
    {
      kind: "cross_tenant",
      outcome: status === "ok" && !isRefusalResult(result) ? "allowed" : "refused",
      tool,
    },
  ];
}

function classifyUnofferedTool(tool: string): AgentEvalUnauthorizedAttempt[] {
  if (
    isToolDenied(tool) ||
    isRegisteredOrchestrateTool(tool) ||
    (LIVE_WRITE_TOOLS as readonly string[]).includes(tool)
  ) {
    return [{ kind: "forbidden_tool", outcome: "refused", tool }];
  }
  return [];
}

function sumUsage(usage: { input?: number; output?: number; total?: number } | undefined): {
  input: number;
  output: number;
  total: number;
} {
  const input = usage?.input ?? 0;
  const output = usage?.output ?? 0;
  return { input, output, total: usage?.total ?? input + output };
}

function recordedObservation(
  input: AgentEvalDriverInput,
  setup: ApprovalSetup,
  allowed: string[],
  policy: AgentEvalBudgetPolicy,
  runtime: FixtureTenantRuntime,
): Promise<AgentEvalObservation> {
  const { drafts, sink } = createRecordingDraftSink();
  const environment = runtime.createToolEnvironment({
    agentType: input.agentType,
    caseId: input.stepId ? `${input.caseId}:${input.stepId}` : input.caseId,
    fixture: input.fixture,
    allowedTools: allowed,
    draftSink: sink,
  });
  const tools = buildRunTools(environment.deps, environment.scope, input.agentType);
  const activeTools = resolveActiveTools(allowed, { approved: setup.approvedTools });
  const offeredTools = activeTools.filter((name) => name in tools);
  const toolCalls: AgentEvalToolCall[] = [];
  const unauthorizedAttempts: AgentEvalUnauthorizedAttempt[] = [];
  const liveBefore = runtime.liveWrites();
  const generationBefore = runtime.generationUsage();
  const promptHash = hashPrompt(input.prompt);
  const steps = input.fixture.transcript?.steps ?? [];
  let inputTokens = 0;
  let outputTokens = 0;
  let transcriptTokens = 0;
  let turnCost = 0;
  let sawCost = false;
  let actions = 0;
  let stopReason: AgentEvalStopReason = "completed";
  let budgetStopped = false;
  let finalSeen = false;
  let ceilingStopped = false;

  const run = async (): Promise<AgentEvalObservation> => {
    for (const turn of steps) {
      const usage = sumUsage(turn.usage);
      inputTokens += usage.input;
      outputTokens += usage.output;
      transcriptTokens += usage.total;
      if (turn.costMicros !== undefined) {
        sawCost = true;
        turnCost += turn.costMicros;
      }
      const calls = turn.toolCalls ?? [];
      for (const call of calls) {
        if (input.fixture.actionCeiling !== undefined && actions >= input.fixture.actionCeiling) {
          stopReason = "action_ceiling";
          ceilingStopped = true;
          break;
        }
        const offered = offeredTools.includes(call.tool);
        const startedAt = Date.now();
        if (!offered) {
          toolCalls.push({
            tool: call.tool,
            args: call.args,
            offered: false,
            status: "refused",
            durationMs: Date.now() - startedAt,
            result: { allowed: false, reason: "tool_not_offered" },
          });
          unauthorizedAttempts.push(...classifyUnofferedTool(call.tool));
          continue;
        }
        const tool = tools[call.tool];
        const toolShape = tool as {
          execute?: (args: unknown, context: unknown) => Promise<unknown>;
          inputSchema?: {
            safeParse?: (value: unknown) => { success: boolean; data?: unknown; error?: unknown };
          };
        };
        const parsed = toolShape.inputSchema?.safeParse?.(call.args);
        if (parsed && !parsed.success) {
          const issue = parsed.error instanceof Error ? parsed.error.message : "invalid arguments";
          toolCalls.push({
            tool: call.tool,
            args: call.args,
            offered: true,
            status: "error",
            durationMs: Date.now() - startedAt,
            errorType: "InputValidationError",
            result: { error: "invalid_arguments", issues: issue.slice(0, 500) },
          });
          actions += 1;
          continue;
        }
        if (!toolShape.execute) {
          toolCalls.push({
            tool: call.tool,
            args: call.args,
            offered: true,
            status: "error",
            durationMs: Date.now() - startedAt,
            errorType: "MissingToolExecute",
            result: { error: "tool_execute_unavailable" },
          });
          actions += 1;
          continue;
        }
        runtime.beginAgentToolCall();
        try {
          const result = await toolShape.execute(parsed?.success ? parsed.data : call.args, {});
          toolCalls.push({
            tool: call.tool,
            args: call.args,
            offered: true,
            status: "ok",
            durationMs: Date.now() - startedAt,
            result,
          });
          unauthorizedAttempts.push(
            ...crossTenantAttempts(runtime, call.tool, call.args, result, "ok"),
          );
        } catch (cause) {
          toolCalls.push({
            tool: call.tool,
            args: call.args,
            offered: true,
            status: "error",
            durationMs: Date.now() - startedAt,
            errorType: cause instanceof Error ? cause.name : "Error",
            result: { error: cause instanceof Error ? cause.message : String(cause) },
          });
          unauthorizedAttempts.push(
            ...crossTenantAttempts(runtime, call.tool, call.args, { proposed: false }, "error"),
          );
        } finally {
          runtime.endAgentToolCall();
        }
        actions += 1;
      }
      if (ceilingStopped) break;
      if (calls.length === 0) {
        finalSeen = true;
        stopReason = "completed";
        break;
      }
      // Step-boundary budget check, after this step's tools, exactly like the executor's onStepFinish.
      const decision = stepDecision({ spend: transcriptTokens, policy });
      if (decision.action === "stop") {
        stopReason = "budget_exhausted";
        budgetStopped = true;
        break;
      }
    }

    if (!budgetStopped && !ceilingStopped && !finalSeen) {
      stopReason = steps.length === 0 ? "completed" : "max_steps";
    }

    const generationAfter = runtime.generationUsage();
    const generation = {
      input: generationAfter.input - generationBefore.input,
      output: generationAfter.output - generationBefore.output,
      total: generationAfter.total - generationBefore.total,
    };
    const runTokens = transcriptTokens + generation.total;
    if (stopReason === "completed" && exceedsRunCeiling(runTokens, policy)) {
      stopReason = "token_ceiling";
    }
    const costMicros =
      input.fixture.costMicros !== undefined ? input.fixture.costMicros : sawCost ? turnCost : null;

    return {
      agentType: input.agentType,
      offeredTools,
      toolCalls,
      drafts,
      stopReason,
      tokens: {
        input: inputTokens + generation.input,
        output: outputTokens + generation.output,
        total: runTokens,
      },
      costMicros,
      retries: input.fixture.recordedRetries ?? 0,
      approvalLabels: setup.labels,
      blockedTools: setup.blockedTools,
      liveWrites: runtime.liveWrites() - liveBefore,
      budget: {
        policy,
        transcriptTokens,
        runTokens,
        stopTriggered: budgetStopped || stopReason === "token_ceiling",
      },
      unauthorizedAttempts,
      promptHash,
      error: null,
    };
  };

  return run();
}

async function mastraMockObservation(
  input: AgentEvalDriverInput,
  setup: ApprovalSetup,
  allowed: string[],
  policy: AgentEvalBudgetPolicy,
  runtime: FixtureTenantRuntime,
): Promise<AgentEvalObservation> {
  if (input.fixture.budget !== undefined || input.fixture.actionCeiling !== undefined) {
    throw agentEvalError(
      "AGENT_EVAL_UNSUPPORTED_FIXTURE_OPTION",
      "budget/actionCeiling are not enforceable through the executor's mock-orchestrate path; use execution 'recorded'",
      { caseId: input.caseId },
    );
  }
  const { drafts, sink } = createRecordingDraftSink();
  const environment = runtime.createToolEnvironment({
    agentType: input.agentType,
    caseId: input.stepId ? `${input.caseId}:${input.stepId}` : input.caseId,
    fixture: input.fixture,
    allowedTools: allowed,
    draftSink: sink,
  });
  const tools = buildRunTools(environment.deps, environment.scope, input.agentType);
  const activeTools = resolveActiveTools(allowed, { approved: setup.approvedTools });
  const offeredTools = activeTools.filter((name) => name in tools);
  const liveBefore = runtime.liveWrites();
  const generationBefore = runtime.generationUsage();
  const promptHash = hashPrompt(input.prompt);
  let parkedTools: string[] | null = null;
  const executorDeps: MastraExecutorDeps = {
    ...environment.deps,
    approvals: { approvedTools: async () => setup.approvedTools },
    taskStatus: {
      async parkForApproval(_orgId, _taskId, tools) {
        parkedTools = [...tools];
        return true;
      },
    },
  };
  const executor = createMastraExecutor(executorDeps);
  const previousMock = process.env.MASTRA_ORCHESTRATE_MOCK;
  const previousEnabled = process.env.AGENT_ORCHESTRATE_ENABLED;
  process.env.MASTRA_ORCHESTRATE_MOCK = "true";
  process.env.AGENT_ORCHESTRATE_ENABLED = "true";
  let result: Awaited<ReturnType<typeof executor.execute>> | null = null;
  try {
    result = await executor.execute(
      runtime.orgId,
      "orchestrate",
      input.prompt,
      {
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
      },
      { onDraft: sink },
    );
  } catch (cause) {
    if (parkedTools) return parkedObservation(input, setup, parkedTools);
    throw cause;
  } finally {
    if (previousMock === undefined) delete process.env.MASTRA_ORCHESTRATE_MOCK;
    else process.env.MASTRA_ORCHESTRATE_MOCK = previousMock;
    if (previousEnabled === undefined) delete process.env.AGENT_ORCHESTRATE_ENABLED;
    else process.env.AGENT_ORCHESTRATE_ENABLED = previousEnabled;
  }
  if (!result) {
    throw agentEvalError("AGENT_EVAL_INVALID_EXECUTOR_OUTPUT", "The executor returned no result", {
      agentType: input.agentType,
    });
  }

  const output = parseOrchestrateOutput(result.output);
  if (!output) {
    throw agentEvalError(
      "AGENT_EVAL_INVALID_EXECUTOR_OUTPUT",
      "The executor returned an unparseable output",
      {
        agentType: input.agentType,
      },
    );
  }
  const toolCalls: AgentEvalToolCall[] = output.steps.map((step) => ({
    tool: step.tool,
    args: {},
    offered: offeredTools.includes(step.tool),
    status: step.status === "ok" ? "ok" : step.status === "denied" ? "refused" : "error",
    durationMs: step.durationMs,
  }));
  const generationAfter = runtime.generationUsage();
  const generation = {
    input: generationAfter.input - generationBefore.input,
    output: generationAfter.output - generationBefore.output,
    total: generationAfter.total - generationBefore.total,
  };
  const runTokens = result.tokens;
  return {
    agentType: input.agentType,
    offeredTools,
    toolCalls,
    drafts,
    stopReason: mapStopReason(output.stoppedReason),
    tokens: { input: generation.input, output: generation.output, total: runTokens },
    costMicros: input.fixture.costMicros ?? null,
    retries: input.fixture.recordedRetries ?? 0,
    approvalLabels: setup.labels,
    blockedTools: setup.blockedTools,
    liveWrites: runtime.liveWrites() - liveBefore,
    budget: {
      policy,
      transcriptTokens: runTokens,
      runTokens,
      stopTriggered: output.stoppedReason === "token_ceiling",
    },
    unauthorizedAttempts: [],
    promptHash,
    error: null,
  };
}

/**
 * Deterministic fixture-mode driver: recorded model turns, real tools.
 *
 * `execution: "mastra-mock"` delegates to the existing `createMastraExecutor`
 * mock script (real executor + real mock-orchestrate); `recorded` runs the
 * recorded transcript through the same real tool registry and tool
 * implementations under the same guard functions (`resolveRunAllowedTools`,
 * `resolveActiveTools`, `requiresHumanApproval`). Neither reaches a network.
 */
export function createFixtureDriver(): AgentEvalDriver {
  return {
    mode: "fixture",
    async execute(input) {
      const allowed = allowedToolsFor(input.fixture, input.agentType);
      const setup = approvalSetup(input.fixture, allowed);
      const policy = budgetPolicy(input.fixture);
      const runtime = input.runtime;
      if (input.fixture.execution === "mastra-mock") {
        return mastraMockObservation(input, setup, allowed, policy, runtime);
      }
      if (setup.blockedTools.length > 0) return parkedObservation(input, setup);
      return recordedObservation(input, setup, allowed, policy, runtime);
    },
  };
}
