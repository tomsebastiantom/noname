import { createHash } from "node:crypto";
import type { z } from "zod";
import { noteSwallowed } from "../../../platform/swallowed";
import { sanitizeModelErrorMessage } from "./gateway";
import {
  cloneTranscript,
  initialTranscript,
  message,
  textOf,
  toolCallsOf,
  toolResultMessage,
  truncateTranscript,
} from "./transcript";
import {
  type AgentLoopTracer,
  type AgentStopCause,
  type CanonicalMessage,
  type LoopSpan,
  type LoopSpanEnd,
  type ModelAttemptLifecycle,
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelGateway,
  ModelGatewayError,
  type ModelResponse,
  type ModelToolDescriptor,
  type TokenUsage,
  type ToolCall,
} from "./types";
import { chargeableTokens, emptyUsage, sumUsage } from "./usage";

/**
 * AR-C1 native agent loop (synthesis C-1…C-7, C-11).
 *
 * One pure iteration is: one accepted model call + its validated tool batch. Provider-level
 * retries belong to the gateway and failed/re-entered attempts do not consume a step. The loop
 * owns the guardrails: cancellation, kill switch, grant checks, tool allowances, approval gating,
 * helper hooks and the explicit stop cause. It never touches Postgres, a queue or an AI SDK
 * provider; tests drive it with a fake gateway and fake tools.
 */

export const RESERVED_CONTROL_ARGS = [
  "resumeData",
  "background",
  "backgroundTask",
  "backgroundTasks",
] as const;

export const RESERVED_DEPENDENCY_ARGS = [
  "context",
  "deps",
  "actor",
  "grant",
  "capabilityContext",
  "run",
  "runContext",
  "orgId",
  "taskId",
  "capability",
  "signal",
  "abortSignal",
] as const;

export const LOOP_TOOL_EFFECTS = ["read", "propose", "apply"] as const;
export type LoopToolEffect = (typeof LOOP_TOOL_EFFECTS)[number];

export type LoopToolOutcome =
  | { kind: "result"; result: unknown }
  | { kind: "denied"; result: unknown }
  | { kind: "error"; error: { type: string; message: string } }
  | { kind: "abort"; error: { type: string; message: string } };

export interface LoopTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  capabilityName: string;
  /** The capability's exposure metadata (first-slice capabilities are `internal`). */
  exposure: "internal" | "external" | "public";
  effect: LoopToolEffect;
  approval: "none" | "human";
  /** Validate the stripped/validated model arguments; failure is a model-visible error. */
  validate(args: unknown): { ok: true; value: unknown } | { ok: false; message: string };
  execute(args: unknown): Promise<LoopToolOutcome>;
  /** Optional model-visible output schema; a failed validation is a model-visible error. */
  outputSchema?: z.ZodType;
}

export interface LoopToolStep {
  index: number;
  tool: string;
  status: "ok" | "denied" | "error";
  startedAt: string;
  durationMs: number;
  inputSummary?: string;
  outputSummary?: string;
  toolCallId: string;
}

export type HookStage =
  | "before-run"
  | "before-model"
  | "after-model"
  | "before-tool"
  | "after-tool"
  | "after-iteration";

export interface HookVerdict {
  action: "allow" | "block" | "replace" | "retry" | "approve";
  reason?: string;
  value?: unknown;
}

export interface HookBaseState {
  runId: string;
  step: number;
  iteration: number;
  toolCalls: number;
  usage: TokenUsage;
  messages: readonly CanonicalMessage[];
}

export interface BeforeRunState extends HookBaseState {
  system?: string;
  prompt: string;
  maxSteps: number;
  maxToolCalls: number;
}

export interface AgentLoopHooks {
  beforeRun?(state: BeforeRunState): HookVerdict | Promise<HookVerdict>;
  beforeModel?(state: HookBaseState & { retry: number }): HookVerdict | Promise<HookVerdict>;
  afterModel?(
    state: HookBaseState & {
      response: ModelResponse;
      text: string;
      modelToolCalls: readonly ToolCall[];
    },
  ): HookVerdict | Promise<HookVerdict>;
  beforeTool?(
    state: HookBaseState & {
      tool: LoopTool;
      call: ToolCall;
      args: unknown;
      executionAttempt: number;
    },
  ): HookVerdict | Promise<HookVerdict>;
  afterTool?(
    state: HookBaseState & {
      tool: LoopTool;
      call: ToolCall;
      args: unknown;
      outcome: LoopToolOutcome;
      executionAttempt: number;
    },
  ): HookVerdict | Promise<HookVerdict>;
  afterIteration?(
    state: HookBaseState & {
      modelCalls: number;
      toolOutcomes: readonly { call: ToolCall; outcome: LoopToolOutcome }[];
    },
  ): HookVerdict | Promise<HookVerdict>;
}

export interface StopConditionState {
  iteration: number;
  step: number;
  toolCalls: number;
  usage: TokenUsage;
  lastFinishReason?: string;
  lastText?: string;
}

export type StopCondition = (
  state: StopConditionState,
) =>
  | boolean
  | { stop: boolean; reason?: string }
  | Promise<boolean | { stop: boolean; reason?: string }>;

export interface LoopBudgetReserveInput {
  orgId: string;
  runId: string;
  idempotencyKey: string;
  tokens: number;
  costMicros: number;
  provider: string;
  model: string;
  ref?: string;
}

export interface LoopBudget {
  reserve(
    input: LoopBudgetReserveInput,
  ): Promise<
    | { ok: true; reservationId: string }
    | { ok: false; reason: "budget_exhausted" | "unavailable"; message?: string }
  >;
  consume(input: {
    orgId: string;
    reservationId: string;
    tokens: number;
    costMicros: number;
    provider: string;
    model: string;
    ref?: string;
  }): Promise<void>;
  release(input: { orgId: string; reservationId: string }): Promise<void>;
}

export interface StructuredOutputSpec {
  schema: z.ZodType;
  /** Explicit flagged fallback after the one repair turn is exhausted. */
  fallback?: () => unknown;
  name?: string;
}

export interface AgentLoopOptions {
  orgId: string;
  runId: string;
  agentType?: string | null;
  registeredAgentId?: string | null;
  gateway: ModelGateway;
  tools: readonly LoopTool[];
  approvedTools?: readonly string[];
  rejectedTools?: readonly string[];
  system?: string;
  history?: readonly CanonicalMessage[];
  prompt: string;
  modelSpec?: string;
  fallbackSpecs?: readonly string[];
  providerOptions?: Record<string, Record<string, unknown>>;
  maxSteps: number;
  maxToolCalls: number;
  maxParallelTools?: number;
  maxHookRetries?: number;
  maxOutputRepairs?: number;
  maxTranscriptChars?: number;
  maxOutputTokens?: number;
  reserveTokensPerAttempt?: number;
  output?: StructuredOutputSpec;
  hooks?: AgentLoopHooks;
  stopCondition?: StopCondition;
  isCancelled?: () => Promise<boolean> | boolean;
  checkKillSwitch?: () => Promise<{ stop: boolean; reason?: string } | null | undefined>;
  checkGrant?: () => Promise<{ ok: boolean; reason?: string }>;
  budget?: LoopBudget;
  tracer?: AgentLoopTracer;
  abortSignal?: AbortSignal;
  now?: () => number;
  cancellationPollMs?: number;
}

export interface AgentLoopResult {
  stopCause: AgentStopCause;
  reason?: string;
  finalText: string;
  messages: CanonicalMessage[];
  steps: LoopToolStep[];
  usage: TokenUsage;
  /** Tokens actually charged across all provider attempts (unknown usage contributes 0 + flag). */
  chargedTokens: number;
  attempts: readonly ModelAttemptOutcome[];
  iterations: number;
  toolCalls: number;
  truncated: boolean;
  output?: unknown;
  outputSource?: "model" | "fallback";
  usedFallback?: boolean;
  approvalRequired?: { toolCalls: readonly ToolCall[] };
  error?: ModelCallErrorInfo;
  hookFailures: readonly { stage: HookStage; reason: string }[];
}

class LoopStopError extends Error {
  constructor(
    readonly stopCause: AgentStopCause,
    message: string,
    readonly info?: ModelCallErrorInfo,
  ) {
    super(message);
    this.name = "LoopStopError";
  }
}

interface NormalizedVerdict {
  action: HookVerdict["action"];
  reason?: string;
  value?: unknown;
}

function normalizeVerdict(raw: unknown): NormalizedVerdict | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const action = record.action;
  if (
    action !== "allow" &&
    action !== "block" &&
    action !== "replace" &&
    action !== "retry" &&
    action !== "approve"
  ) {
    return null;
  }
  if (record.reason !== undefined && typeof record.reason !== "string") return null;
  return {
    action,
    ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
    value: record.value,
  };
}

function summarize(value: unknown, max = 160): string | undefined {
  if (value === undefined) return undefined;
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (text === undefined) return undefined;
    return text.length > max ? `${text.slice(0, max)}…` : text;
  } catch (cause) {
    void cause;
    return "[unserializable]";
  }
}

function promptHashOf(messages: readonly CanonicalMessage[]): string {
  return createHash("sha256").update(JSON.stringify(messages)).digest("hex");
}

function parsePlainObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

interface ParsedArguments {
  ok: true;
  args: Record<string, unknown>;
  stripped: string[];
}

interface ParsedArgumentsError {
  ok: false;
  type: "invalid_json_arguments" | "invalid_arguments";
  message: string;
}

/** Strip reserved control keys and reject typed-dependency keys before schema validation. */
export function parseToolArguments(raw: unknown): ParsedArguments | ParsedArgumentsError {
  let candidate: unknown = raw;
  if (candidate === undefined || candidate === null) candidate = {};
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch (cause) {
      void cause;
      return {
        ok: false,
        type: "invalid_json_arguments",
        message: "Tool arguments are not valid JSON",
      };
    }
  }
  const record = parsePlainObject(candidate);
  if (!record) {
    return { ok: false, type: "invalid_arguments", message: "Tool arguments must be an object" };
  }
  const args: Record<string, unknown> = {};
  const stripped: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if ((RESERVED_CONTROL_ARGS as readonly string[]).includes(key)) {
      stripped.push(key);
      continue;
    }
    if ((RESERVED_DEPENDENCY_ARGS as readonly string[]).includes(key)) {
      return {
        ok: false,
        type: "invalid_arguments",
        message: `Reserved dependency argument "${key}" is not allowed`,
      };
    }
    args[key] = value;
  }
  return { ok: true, args, stripped };
}

function validationFeedback(error: z.ZodError): string {
  const issues = error.issues
    .slice(0, 12)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `- ${path}: ${issue.message}`;
    })
    .join("\n");
  return issues.slice(0, 2000);
}

function validateStructuredOutput(
  text: string,
  schema: z.ZodType,
): { ok: true; value: unknown } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, message: "The response was empty; expected a JSON value" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (cause) {
    void cause;
    return { ok: false, message: "The response was not valid JSON" };
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, message: validationFeedback(result.error) };
  }
  return { ok: true, value: result.data };
}

function safeEnd(span: LoopSpan | undefined, end: LoopSpanEnd, where: string): Promise<void> {
  if (!span) return Promise.resolve();
  return span.end(end).catch((cause) => {
    noteSwallowed(where, cause);
  });
}

function startSpan(
  start: (() => LoopSpan | undefined) | undefined,
  where: string,
): LoopSpan | undefined {
  if (!start) return undefined;
  try {
    return start();
  } catch (cause) {
    noteSwallowed(where, cause);
    return undefined;
  }
}

interface PendingAttempt {
  reservationId?: string;
  span?: LoopSpan;
}

interface ToolCallResult {
  call: ToolCall;
  tool?: LoopTool;
  outcome: LoopToolOutcome;
  record: LoopToolStep;
  modelMessage: {
    toolCallId: string;
    toolName: string;
    result: unknown;
    error?: { type: string; message: string };
  };
}

export async function runAgentLoop(options: AgentLoopOptions): Promise<AgentLoopResult> {
  const now = options.now ?? (() => Date.now());
  const maxHookRetries = Math.max(0, options.maxHookRetries ?? 1);
  const maxOutputRepairs = Math.max(0, options.maxOutputRepairs ?? 1);
  const maxParallelTools = Math.max(1, options.maxParallelTools ?? 4);
  const maxTranscriptChars = Math.max(1, options.maxTranscriptChars ?? 200_000);
  const reserveTokensPerAttempt = Math.max(1, options.reserveTokensPerAttempt ?? 4096);
  const cancellationPollMs = Math.max(1, options.cancellationPollMs ?? 250);
  const approved = new Set(options.approvedTools ?? []);
  const rejected = new Set(options.rejectedTools ?? []);
  const toolsByName = new Map(options.tools.map((tool) => [tool.name, tool]));
  const offeredTools = options.tools.filter(
    (tool) => tool.approval !== "human" || approved.has(tool.name),
  );
  const offeredDescriptors: ModelToolDescriptor[] = offeredTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
  const offeredNames = offeredTools.map((tool) => tool.name).sort();

  let transcript = initialTranscript({
    ...(options.system ? { system: options.system } : {}),
    prompt: options.prompt,
    ...(options.history ? { history: options.history } : {}),
  });
  let currentModelSpec = options.modelSpec;
  let currentProviderOptions = options.providerOptions;
  let stepsUsed = 0;
  let iterations = 0;
  let toolCallsUsed = 0;
  let outputRepairsUsed = 0;
  let truncated = false;
  let pendingRepair = false;
  let reentry = false;
  let lastFinishReason: string | undefined;
  let lastAssistantText = "";
  let finalText = "";
  let output: unknown;
  let outputSource: AgentLoopResult["outputSource"];
  let usedFallback = false;
  let approvalRequired: AgentLoopResult["approvalRequired"];
  let stopCause: AgentStopCause = "failed";
  let stopReason: string | undefined;
  let runError: ModelCallErrorInfo | undefined;
  let activeIteration = 0;
  let activeStep = 1;
  let activePromptHash: string | undefined;
  let cancelCheckFailed = false;
  const hookFailures: { stage: HookStage; reason: string }[] = [];
  const attempts: ModelAttemptOutcome[] = [];
  const steps: LoopToolStep[] = [];
  const pendingAttempts = new Map<string, PendingAttempt>();
  let reservationSequence = 0;
  let runSpan: LoopSpan | undefined;
  let openStepSpan: LoopSpan | undefined;

  const recordHookFailure = (stage: HookStage, reason: string): LoopStopError => {
    hookFailures.push({ stage, reason });
    return new LoopStopError("failed", `Hook ${stage} failed closed: ${reason}`, {
      type: "hook_fail_closed",
      message: `Hook ${stage} failed closed`,
    });
  };

  const usageNow = (): TokenUsage => sumUsage(attempts.map((attempt) => attempt.usage));

  const baseState = (): HookBaseState => ({
    runId: options.runId,
    step: stepsUsed,
    iteration: activeIteration,
    toolCalls: toolCallsUsed,
    usage: usageNow(),
    messages: transcript,
  });

  const evaluateHook = async <S extends HookBaseState>(
    stage: HookStage,
    hook: ((state: S) => HookVerdict | Promise<HookVerdict>) | undefined,
    state: S,
  ): Promise<NormalizedVerdict> => {
    if (!hook) return { action: "allow" };
    let raw: unknown;
    try {
      raw = await hook(state);
    } catch (cause) {
      noteSwallowed(`agent.native.loop#hook-${stage}`, cause);
      throw recordHookFailure(stage, `${stage} threw`);
    }
    const verdict = normalizeVerdict(raw);
    if (!verdict) throw recordHookFailure(stage, "invalid verdict");
    return verdict;
  };

  const failFill = async (cause: unknown): Promise<void> => {
    if (cause instanceof LoopStopError) {
      stopCause = cause.stopCause;
      stopReason = cause.message;
      runError = cause.info;
      return;
    }
    if (cause instanceof ModelGatewayError) {
      stopCause = cause.info.cancelled ? "cancelled" : "failed";
      stopReason = cause.message;
      runError = cause.info;
      return;
    }
    stopCause = "failed";
    stopReason = "The agent run failed";
    runError = {
      type: cause instanceof Error ? cause.name : "Error",
      message: sanitizeModelErrorMessage(cause instanceof Error ? cause.message : cause),
    };
  };

  const checkCancel = async (): Promise<boolean> => {
    if (!options.isCancelled) return false;
    try {
      return await options.isCancelled();
    } catch (cause) {
      cancelCheckFailed = true;
      noteSwallowed("agent.native.loop#cancel-check", cause);
      throw new LoopStopError("failed", "The run's cancellation state could not be read", {
        type: "cancel_check_failed",
        message: "The run's cancellation state could not be read",
      });
    }
  };

  const guardBeforeCall = async (): Promise<void> => {
    if (await checkCancel()) {
      throw new LoopStopError("cancelled", "Agent run was cancelled", {
        type: "cancelled",
        message: "Agent run was cancelled",
        cancelled: true,
      });
    }
    if (options.checkKillSwitch) {
      let stop: { stop: boolean; reason?: string } | null | undefined;
      try {
        stop = await options.checkKillSwitch();
      } catch (cause) {
        noteSwallowed("agent.native.loop#kill-switch", cause);
        throw new LoopStopError("failed", "The kill-switch state could not be read", {
          type: "kill_switch_unavailable",
          message: "The kill-switch state could not be read",
        });
      }
      if (stop?.stop) {
        throw new LoopStopError(
          "cancelled",
          stop.reason ? `kill_switch: ${stop.reason}` : "kill_switch",
          {
            type: "cancelled",
            message: "Agent run was stopped by the kill switch",
            cancelled: true,
          },
        );
      }
    }
    if (options.checkGrant) {
      let grant: { ok: boolean; reason?: string };
      try {
        grant = await options.checkGrant();
      } catch (cause) {
        noteSwallowed("agent.native.loop#grant", cause);
        throw new LoopStopError("failed", "Capability authority could not be checked", {
          type: "authorization",
          message: "Capability authority could not be checked",
        });
      }
      if (!grant.ok) {
        throw new LoopStopError(
          "failed",
          grant.reason
            ? `Capability grant is no longer valid: ${grant.reason}`
            : "Capability grant is no longer valid",
          { type: "authorization", message: "Capability grant is no longer valid" },
        );
      }
    }
  };

  const lifecycle: ModelAttemptLifecycle = {
    async beforeAttempt(context) {
      await guardBeforeCall();
      let reservationId: string | undefined;
      if (options.budget) {
        reservationSequence += 1;
        const idempotencyKey = `model:${options.runId}:${reservationSequence}`;
        let reserved: Awaited<ReturnType<LoopBudget["reserve"]>>;
        try {
          reserved = await options.budget.reserve({
            orgId: options.orgId,
            runId: options.runId,
            idempotencyKey,
            tokens: reserveTokensPerAttempt,
            costMicros: 0,
            provider: context.provider,
            model: context.model,
            ref: `iteration:${activeIteration}:attempt:${context.attempt}`,
          });
        } catch (cause) {
          noteSwallowed("agent.native.loop#budget-reserve", cause);
          throw new LoopStopError("failed", "The run budget could not be reserved", {
            type: "budget_reserve_failed",
            message: "The run budget could not be reserved",
          });
        }
        if (!reserved.ok) {
          if (reserved.reason === "budget_exhausted") {
            throw new LoopStopError(
              "budget_exhausted",
              reserved.message ?? "The run budget is exhausted",
              { type: "budget_exhausted", message: "The run budget is exhausted" },
            );
          }
          throw new LoopStopError(
            "failed",
            reserved.message ?? "The run budget ledger is unavailable",
            { type: "budget_unavailable", message: "The run budget ledger is unavailable" },
          );
        }
        reservationId = reserved.reservationId;
      }
      const span = startSpan(
        options.tracer?.startModelAttempt
          ? () =>
              options.tracer?.startModelAttempt?.({
                orgId: options.orgId,
                runId: options.runId,
                iteration: activeIteration,
                step: activeStep,
                attempt: context.attempt,
                maxAttempts: context.maxAttempts,
                provider: context.provider,
                model: context.model,
                ...(activePromptHash ? { promptHash: activePromptHash } : {}),
              })
          : undefined,
        "agent.native.loop#model-span-start",
      );
      pendingAttempts.set(`${context.spec}:${context.attempt}`, {
        ...(reservationId ? { reservationId } : {}),
        ...(span ? { span } : {}),
      });
    },

    async afterAttempt(outcome) {
      attempts.push(outcome);
      const key = `${outcome.spec}:${outcome.attempt}`;
      const pending = pendingAttempts.get(key);
      pendingAttempts.delete(key);
      await safeEnd(
        pending?.span,
        {
          status: outcome.status === "ok" ? "ok" : outcome.error?.cancelled ? "cancelled" : "error",
          usage: outcome.usage,
          ...(outcome.finishReason !== undefined ? { finishReason: outcome.finishReason } : {}),
          ...(outcome.error
            ? { error: { type: outcome.error.type, message: outcome.error.message } }
            : {}),
        },
        "agent.native.loop#model-span-end",
      );
      if (!pending?.reservationId || !options.budget) return;
      try {
        const tokens = chargeableTokens(outcome.usage);
        if (outcome.status === "ok" || tokens > 0) {
          await options.budget.consume({
            orgId: options.orgId,
            reservationId: pending.reservationId,
            tokens,
            costMicros: 0,
            provider: outcome.provider,
            model: outcome.model,
            ref: `iteration:${activeIteration}:attempt:${outcome.attempt}:${outcome.status}`,
          });
        } else {
          await options.budget.release({
            orgId: options.orgId,
            reservationId: pending.reservationId,
          });
        }
      } catch (cause) {
        noteSwallowed("agent.native.loop#budget-settle", cause);
        throw new LoopStopError("failed", "The run budget could not be settled", {
          type: "budget_settlement_failed",
          message: "The run budget could not be settled",
        });
      }
    },
  };

  const callModel = async (): Promise<ModelResponse> => {
    const controller = new AbortController();
    const external = options.abortSignal;
    const onExternalAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", onExternalAbort, { once: true });
    }
    let poll: ReturnType<typeof setInterval> | undefined;
    if (options.isCancelled) {
      poll = setInterval(() => {
        void Promise.resolve(options.isCancelled?.())
          .then((cancelled) => {
            if (cancelled) controller.abort();
          })
          .catch((cause) => {
            cancelCheckFailed = true;
            controller.abort();
            noteSwallowed("agent.native.loop#cancel-poll", cause);
          });
      }, cancellationPollMs);
      poll.unref?.();
    }
    try {
      return await options.gateway.generate({
        orgId: options.orgId,
        ...(currentModelSpec ? { modelSpec: currentModelSpec } : {}),
        ...(options.fallbackSpecs ? { fallbackSpecs: options.fallbackSpecs } : {}),
        messages: cloneTranscript(transcript),
        tools: offeredDescriptors,
        ...(options.maxOutputTokens !== undefined
          ? { maxOutputTokens: options.maxOutputTokens }
          : {}),
        ...(currentProviderOptions ? { providerOptions: currentProviderOptions } : {}),
        abortSignal: controller.signal,
        lifecycle,
      });
    } finally {
      clearInterval(poll);
      external?.removeEventListener("abort", onExternalAbort);
    }
  };

  const runModelCall = async (): Promise<ModelResponse> => {
    try {
      return await callModel();
    } catch (cause) {
      if (cause instanceof ModelGatewayError && cause.info.cancelled && cancelCheckFailed) {
        throw new LoopStopError("failed", "The run's cancellation state could not be read", {
          type: "cancel_check_failed",
          message: "The run's cancellation state could not be read",
        });
      }
      throw cause;
    }
  };

  const executeToolCall = async (call: ToolCall, _index: number): Promise<ToolCallResult> => {
    const startedAt = now();
    const startedIso = new Date(startedAt).toISOString();
    const tool = toolsByName.get(call.toolName);
    const span = startSpan(
      options.tracer?.startToolCall
        ? () =>
            options.tracer?.startToolCall?.({
              orgId: options.orgId,
              runId: options.runId,
              step: stepsUsed + 1,
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              ...(tool?.capabilityName ? { capabilityName: tool.capabilityName } : {}),
              args: call.args,
            })
        : undefined,
      "agent.native.loop#tool-span-start",
    );

    const finish = async (result: ToolCallResult): Promise<ToolCallResult> => {
      await safeEnd(
        span,
        {
          status: result.record.status === "ok" ? "ok" : "error",
          args: call.args,
          result:
            result.outcome.kind === "result" || result.outcome.kind === "denied"
              ? result.outcome.result
              : undefined,
          ...(result.outcome.kind === "error" || result.outcome.kind === "abort"
            ? { error: result.outcome.error }
            : {}),
          ...(tool?.capabilityName ? { metadata: { capabilityId: tool.capabilityName } } : {}),
        },
        "agent.native.loop#tool-span-end",
      );
      steps.push(result.record);
      return result;
    };

    const record = (
      status: LoopToolStep["status"],
      outcome: LoopToolOutcome,
      modelMessage: ToolCallResult["modelMessage"],
    ): ToolCallResult => ({
      call,
      ...(tool ? { tool } : {}),
      outcome,
      record: {
        index: steps.length,
        tool: call.toolName,
        status,
        startedAt: startedIso,
        durationMs: Math.max(0, now() - startedAt),
        ...(summarize(call.args) ? { inputSummary: summarize(call.args) } : {}),
        ...(summarize(modelMessage.result ?? modelMessage.error)
          ? { outputSummary: summarize(modelMessage.result ?? modelMessage.error) }
          : {}),
        toolCallId: call.toolCallId,
      },
      modelMessage,
    });

    if (!tool) {
      const outcome: LoopToolOutcome = {
        kind: "error",
        error: {
          type: "unknown_tool",
          message: `Tool "${call.toolName}" is not available. Available tools: ${
            offeredNames.length > 0 ? offeredNames.join(", ") : "(none)"
          }`,
        },
      };
      return finish(
        await Promise.resolve(
          record("error", outcome, {
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            result: null,
            error: outcome.error,
          }),
        ),
      );
    }

    const offered = tool.approval !== "human" || approved.has(tool.name);
    if (!offered) {
      if (rejected.has(tool.name)) {
        const outcome: LoopToolOutcome = {
          kind: "denied",
          result: { allowed: false, denied: true, reason: "approval_rejected", tool: tool.name },
        };
        return finish(
          record("denied", outcome, {
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            result: outcome.result,
          }),
        );
      }
      throw new LoopStopError("approval_required", `Tool "${tool.name}" requires approval`);
    }

    let parsed = parseToolArguments(call.args);
    if (!parsed.ok) {
      const outcome: LoopToolOutcome = {
        kind: "error",
        error: { type: parsed.type, message: parsed.message },
      };
      return finish(
        record("error", outcome, {
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          result: null,
          error: outcome.error,
        }),
      );
    }

    // Before-tool hook (a retry re-invokes the hook, bounded; it never executes the tool twice).
    let hookRetries = 0;
    for (;;) {
      const verdict = await evaluateHook("before-tool", options.hooks?.beforeTool, {
        ...baseState(),
        tool,
        call,
        args: parsed.args,
        executionAttempt: hookRetries,
      });
      if (verdict.action === "allow" || verdict.action === "approve") break;
      if (verdict.action === "retry") {
        if (hookRetries >= maxHookRetries)
          throw recordHookFailure("before-tool", "retry budget exhausted");
        hookRetries += 1;
        continue;
      }
      if (verdict.action === "block") {
        throw new LoopStopError("stop_condition", verdict.reason ?? "Tool call blocked by hook");
      }
      const replacement = parsePlainObject(verdict.value);
      if (!replacement || !("args" in replacement)) {
        throw recordHookFailure("before-tool", "replace is missing args");
      }
      parsed = parseToolArguments(replacement.args);
      if (!parsed.ok) throw recordHookFailure("before-tool", "replacement arguments are invalid");
      // Re-validate after replacement before the tool sees anything.
      const validated = tool.validate(parsed.args);
      if (!validated.ok) {
        const outcome: LoopToolOutcome = {
          kind: "error",
          error: { type: "invalid_arguments", message: validated.message },
        };
        return finish(
          record("error", outcome, {
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            result: null,
            error: outcome.error,
          }),
        );
      }
      break;
    }

    const validatedArgs = tool.validate(parsed.args);
    if (!validatedArgs.ok) {
      const outcome: LoopToolOutcome = {
        kind: "error",
        error: { type: "invalid_arguments", message: validatedArgs.message },
      };
      return finish(
        record("error", outcome, {
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          result: null,
          error: outcome.error,
        }),
      );
    }

    await guardBeforeCall();

    let outcome: LoopToolOutcome;
    let executionAttempt = 0;
    for (;;) {
      try {
        outcome = await tool.execute(validatedArgs.value);
      } catch (cause) {
        noteSwallowed("agent.native.loop#tool-execution", cause);
        outcome = {
          kind: "error",
          error: { type: "tool_execution_failed", message: "Tool execution failed" },
        };
      }
      if (outcome.kind === "abort") {
        throw new LoopStopError("failed", outcome.error.message, outcome.error);
      }
      if (outcome.kind === "result" && tool.outputSchema) {
        const checked = tool.outputSchema.safeParse(outcome.result);
        if (!checked.success) {
          outcome = {
            kind: "error",
            error: {
              type: "invalid_tool_output",
              message: "The tool output did not match its declared schema",
            },
          };
        }
      }
      const after = await evaluateHook("after-tool", options.hooks?.afterTool, {
        ...baseState(),
        tool,
        call,
        args: validatedArgs.value,
        outcome,
        executionAttempt,
      });
      if (after.action === "allow" || after.action === "approve") break;
      if (after.action === "retry") {
        if (tool.effect !== "read") {
          throw new LoopStopError(
            "stop_condition",
            `Hook requested a retry of non-idempotent tool "${tool.name}"`,
          );
        }
        if (executionAttempt >= maxHookRetries) {
          throw recordHookFailure("after-tool", "retry budget exhausted");
        }
        executionAttempt += 1;
        continue;
      }
      if (after.action === "block") {
        throw new LoopStopError("stop_condition", after.reason ?? "Tool result blocked by hook");
      }
      const replacement = parsePlainObject(after.value);
      if (!replacement || (!("result" in replacement) && !("error" in replacement))) {
        throw recordHookFailure("after-tool", "replace is missing result or error");
      }
      if ("error" in replacement) {
        const error = parsePlainObject(replacement.error);
        if (!error || typeof error.type !== "string" || typeof error.message !== "string") {
          throw recordHookFailure("after-tool", "replacement error is malformed");
        }
        outcome = { kind: "error", error: { type: error.type, message: error.message } };
      } else {
        outcome = {
          kind: outcome.kind === "denied" ? "denied" : "result",
          result: replacement.result,
        };
      }
      if (outcome.kind === "result" && tool.outputSchema) {
        const checked = tool.outputSchema.safeParse(outcome.result);
        if (!checked.success) {
          throw recordHookFailure("after-tool", "replacement result failed output validation");
        }
      }
      break;
    }

    if (outcome.kind === "error") {
      return finish(
        record("error", outcome, {
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          result: null,
          error: outcome.error,
        }),
      );
    }
    if (outcome.kind === "abort") {
      throw new LoopStopError("failed", outcome.error.message, outcome.error);
    }
    return finish(
      record(outcome.kind === "denied" ? "denied" : "ok", outcome, {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        result: outcome.result,
      }),
    );
  };

  const executeBatch = async (calls: readonly ToolCall[]): Promise<ToolCallResult[]> => {
    const needsSequential = calls.some((call) => {
      const tool = toolsByName.get(call.toolName);
      return Boolean(tool && (tool.approval === "human" || tool.effect !== "read"));
    });
    const results = new Array<ToolCallResult | undefined>(calls.length);
    if (needsSequential || maxParallelTools === 1) {
      for (let index = 0; index < calls.length; index += 1) {
        const call = calls[index];
        if (!call) continue;
        results[index] = await executeToolCall(call, index);
      }
    } else {
      let cursor = 0;
      let stopped = false;
      const worker = async () => {
        for (;;) {
          if (stopped) return;
          const index = cursor;
          cursor += 1;
          const call = calls[index];
          if (!call) return;
          try {
            const result = await executeToolCall(call, index);
            results[index] = result;
          } catch (cause) {
            stopped = true;
            throw cause;
          }
        }
      };
      const workers = Array.from({ length: Math.min(maxParallelTools, calls.length) }, () =>
        worker(),
      );
      await Promise.all(workers);
    }
    const completed = results.filter((result): result is ToolCallResult => Boolean(result));
    const entries = completed.map((result) => result.modelMessage);
    if (entries.length > 0) transcript.push(toolResultMessage(entries));
    return completed;
  };

  try {
    runSpan = startSpan(
      options.tracer?.startRun
        ? () =>
            options.tracer?.startRun?.({
              orgId: options.orgId,
              runId: options.runId,
              agentType: options.agentType ?? null,
              registeredAgentId: options.registeredAgentId ?? null,
              promptHash: promptHashOf(transcript),
            })
        : undefined,
      "agent.native.loop#run-span-start",
    );

    // before-run hook
    let beforeRunRetries = 0;
    for (;;) {
      const verdict = await evaluateHook("before-run", options.hooks?.beforeRun, {
        ...baseState(),
        ...(options.system ? { system: options.system } : {}),
        prompt: options.prompt,
        maxSteps: options.maxSteps,
        maxToolCalls: options.maxToolCalls,
      });
      if (verdict.action === "retry") {
        if (beforeRunRetries >= maxHookRetries) {
          throw recordHookFailure("before-run", "retry budget exhausted");
        }
        beforeRunRetries += 1;
        continue;
      }
      if (verdict.action === "block") {
        stopCause = "stop_condition";
        stopReason = verdict.reason ?? "Input blocked by hook";
        break;
      }
      if (verdict.action === "replace") {
        const replacement = parsePlainObject(verdict.value);
        if (!replacement || !Array.isArray(replacement.messages)) {
          throw recordHookFailure("before-run", "replace is missing messages");
        }
        transcript = cloneTranscript(replacement.messages as CanonicalMessage[]);
      }
      break;
    }
    if (stopCause === "stop_condition" && stopReason) {
      // before-run blocked: no model call, no tokens, no tools.
    } else {
      for (;;) {
        if (stepsUsed >= options.maxSteps && !pendingRepair && !reentry) {
          stopCause = "max_steps";
          stopReason = `The run reached its step limit (${options.maxSteps})`;
          break;
        }

        activeIteration = iterations + 1;
        activeStep = stepsUsed + 1;
        activePromptHash = promptHashOf(transcript);

        const stepSpan = startSpan(
          options.tracer?.startStep
            ? () =>
                options.tracer?.startStep?.({
                  orgId: options.orgId,
                  runId: options.runId,
                  iteration: activeIteration,
                  step: activeStep,
                  ...(activePromptHash ? { promptHash: activePromptHash } : {}),
                })
            : undefined,
          "agent.native.loop#step-span-start",
        );
        openStepSpan = stepSpan;

        let response: ModelResponse | undefined;
        let modelRetries = 0;
        try {
          for (;;) {
            await guardBeforeCall();
            let beforeModelRetries = 0;
            for (;;) {
              const verdict = await evaluateHook("before-model", options.hooks?.beforeModel, {
                ...baseState(),
                retry: beforeModelRetries,
              });
              if (verdict.action === "retry") {
                if (beforeModelRetries >= maxHookRetries) {
                  throw recordHookFailure("before-model", "retry budget exhausted");
                }
                beforeModelRetries += 1;
                continue;
              }
              if (verdict.action === "block") {
                throw new LoopStopError(
                  "stop_condition",
                  verdict.reason ?? "Model call blocked by hook",
                );
              }
              if (verdict.action === "replace") {
                const replacement = parsePlainObject(verdict.value);
                if (!replacement)
                  throw recordHookFailure("before-model", "replace value is malformed");
                if ("messages" in replacement) {
                  if (!Array.isArray(replacement.messages)) {
                    throw recordHookFailure("before-model", "replacement messages are malformed");
                  }
                  transcript = cloneTranscript(replacement.messages as CanonicalMessage[]);
                }
                if ("modelSpec" in replacement) {
                  if (typeof replacement.modelSpec !== "string" || !replacement.modelSpec.trim()) {
                    throw recordHookFailure("before-model", "replacement modelSpec is malformed");
                  }
                  currentModelSpec = replacement.modelSpec;
                }
                if ("providerOptions" in replacement) {
                  const optionsValue = parsePlainObject(replacement.providerOptions);
                  if (!optionsValue) {
                    throw recordHookFailure(
                      "before-model",
                      "replacement providerOptions is malformed",
                    );
                  }
                  currentProviderOptions = optionsValue as Record<string, Record<string, unknown>>;
                }
              }
              break;
            }

            const truncation = truncateTranscript(transcript, { maxChars: maxTranscriptChars });
            if (truncation.truncated) {
              transcript = truncation.messages;
              truncated = true;
              activePromptHash = promptHashOf(transcript);
            }
            response = await runModelCall();
            const afterModel = await evaluateHook("after-model", options.hooks?.afterModel, {
              ...baseState(),
              response,
              text: textOf(response.message),
              modelToolCalls: toolCallsOf(response.message),
            });
            if (afterModel.action === "retry") {
              if (modelRetries >= maxHookRetries) {
                throw recordHookFailure("after-model", "retry budget exhausted");
              }
              modelRetries += 1;
              reentry = true;
              continue;
            }
            if (afterModel.action === "block") {
              throw new LoopStopError(
                "stop_condition",
                afterModel.reason ?? "Model output blocked by hook",
              );
            }
            if (afterModel.action === "replace") {
              const replacement = parsePlainObject(afterModel.value);
              const replacementMessage = replacement
                ? (replacement.message as CanonicalMessage | undefined)
                : undefined;
              if (
                replacementMessage?.role !== "assistant" ||
                !Array.isArray(replacementMessage.content)
              ) {
                throw recordHookFailure("after-model", "replace is missing an assistant message");
              }
              response = { ...response, message: replacementMessage };
            }
            break;
          }
        } catch (cause) {
          await failFill(cause);
          await safeEnd(
            stepSpan,
            {
              status: (stopCause as string) === "cancelled" ? "cancelled" : "error",
              ...(runError ? { error: { type: runError.type, message: runError.message } } : {}),
              stopReason: stopCause,
              metadata: { iteration: activeIteration, step: activeStep },
            },
            "agent.native.loop#step-span-end",
          );
          openStepSpan = undefined;
          break;
        }

        if (!response) break;
        iterations += 1;
        if (!pendingRepair && !reentry) stepsUsed += 1;
        pendingRepair = false;
        reentry = false;
        const assistant = response.message;
        transcript.push(assistant);
        lastFinishReason = response.finishReason;
        lastAssistantText = textOf(assistant);
        finalText = lastAssistantText;
        const toolCalls = toolCallsOf(assistant);

        let stopThisIteration = false;
        let toolOutcomes: { call: ToolCall; outcome: LoopToolOutcome }[] = [];

        if (toolCalls.length === 0) {
          if (response.finishReason === "tool-calls") {
            throw new LoopStopError("failed", "The model returned an empty tool batch", {
              type: "empty_tool_batch",
              message: "The model returned an empty tool batch",
            });
          }
          if (response.finishReason !== "stop") {
            throw new LoopStopError(
              "failed",
              `The model stopped with finish reason "${response.finishReason}"`,
              {
                type: "provider_finish_reason",
                message: `The model stopped with finish reason "${response.finishReason}"`,
              },
            );
          }
          const stop = await options.stopCondition?.({
            iteration: activeIteration,
            step: stepsUsed,
            toolCalls: toolCallsUsed,
            usage: usageNow(),
            lastFinishReason,
            lastText: lastAssistantText,
          });
          if (stop === true || (typeof stop === "object" && stop?.stop)) {
            stopCause = "stop_condition";
            stopReason =
              typeof stop === "object" && stop.reason ? stop.reason : "Stop condition matched";
            stopThisIteration = true;
          } else if (options.output) {
            const validated = validateStructuredOutput(lastAssistantText, options.output.schema);
            if (validated.ok) {
              output = validated.value;
              outputSource = "model";
              stopCause = "model_finished";
              stopThisIteration = true;
            } else if (outputRepairsUsed < maxOutputRepairs) {
              outputRepairsUsed += 1;
              transcript.push(
                message(
                  "user",
                  `Your previous response did not match the required output schema. Return only the corrected JSON value.\nValidation errors:\n${validated.message}\n(repair ${outputRepairsUsed} of ${maxOutputRepairs})`,
                ),
              );
              pendingRepair = true;
              continue;
            } else if (options.output.fallback) {
              output = options.output.fallback();
              outputSource = "fallback";
              usedFallback = true;
              stopCause = "model_finished";
              stopThisIteration = true;
            } else {
              stopCause = "invalid_output";
              stopReason = validated.message;
              runError = {
                type: "invalid_output",
                message: "The model output did not match the required schema",
              };
              stopThisIteration = true;
            }
          } else {
            stopCause = "model_finished";
            stopThisIteration = true;
          }
        } else {
          if (response.finishReason !== "tool-calls") {
            throw new LoopStopError(
              "failed",
              "The model returned tool calls with a non-tool finish reason",
              {
                type: "unexpected_tool_calls",
                message: "The model returned tool calls with a non-tool finish reason",
              },
            );
          }
          // Atomic against the run's tool allowance: a batch over the remaining allowance runs
          // nothing. Pending approval-gated calls likewise stop before any sibling executes.
          if (toolCallsUsed + toolCalls.length > options.maxToolCalls) {
            stopCause = "stop_condition";
            stopReason = `The run reached its tool-call limit (${options.maxToolCalls})`;
            stopThisIteration = true;
          }
          if (!stopThisIteration) {
            const pendingApproval = toolCalls.filter((call) => {
              const tool = toolsByName.get(call.toolName);
              return Boolean(
                tool &&
                  tool.approval === "human" &&
                  !approved.has(tool.name) &&
                  !rejected.has(tool.name),
              );
            });
            if (pendingApproval.length > 0) {
              approvalRequired = { toolCalls: pendingApproval };
              stopCause = "approval_required";
              stopReason = `Tool approval is required before this batch can run: ${pendingApproval
                .map((call) => call.toolName)
                .join(", ")}`;
              stopThisIteration = true;
            }
          }
          if (!stopThisIteration) {
            try {
              const completed = await executeBatch(toolCalls);
              toolCallsUsed += toolCalls.length;
              toolOutcomes = completed.map((result) => ({
                call: result.call,
                outcome: result.outcome,
              }));
            } catch (cause) {
              await failFill(cause);
              stopThisIteration = true;
            }
          }
        }

        // One iteration is done (or stopped); close its step span and apply the per-iteration
        // stop condition/hook only when the run is still continuing.
        await safeEnd(
          stepSpan,
          {
            status:
              (stopCause as string) === "cancelled"
                ? "cancelled"
                : stopThisIteration && stopCause === "failed"
                  ? "error"
                  : "ok",
            ...(stopThisIteration ? { stopReason: stopCause } : {}),
            metadata: { iteration: activeIteration, step: activeStep, toolCalls: toolCalls.length },
          },
          "agent.native.loop#step-span-end",
        );
        openStepSpan = undefined;

        if (stopThisIteration) break;

        try {
          const stop = await options.stopCondition?.({
            iteration: activeIteration,
            step: stepsUsed,
            toolCalls: toolCallsUsed,
            usage: usageNow(),
            ...(lastFinishReason ? { lastFinishReason } : {}),
            lastText: lastAssistantText,
          });
          if (stop === true || (typeof stop === "object" && stop?.stop)) {
            stopCause = "stop_condition";
            stopReason =
              typeof stop === "object" && stop.reason ? stop.reason : "Stop condition matched";
            break;
          }
          const afterIteration = await evaluateHook(
            "after-iteration",
            options.hooks?.afterIteration,
            {
              ...baseState(),
              modelCalls: iterations,
              toolOutcomes,
            },
          );
          if (afterIteration.action === "block") {
            stopCause = "stop_condition";
            stopReason = afterIteration.reason ?? "Iteration blocked by hook";
            break;
          }
          if (afterIteration.action === "retry") {
            const allRead = toolOutcomes.every(
              (entry) =>
                entry.outcome.kind !== "result" ||
                (entry.call && toolsByName.get(entry.call.toolName)?.effect === "read"),
            );
            if (!allRead) {
              stopCause = "stop_condition";
              stopReason = "Hook requested a retry of an iteration with non-idempotent tools";
              break;
            }
            if (modelRetries >= maxHookRetries) {
              throw recordHookFailure("after-iteration", "retry budget exhausted");
            }
            modelRetries += 1;
            reentry = true;
            continue;
          }
          if (afterIteration.action === "replace") {
            const replacement = parsePlainObject(afterIteration.value);
            if (!replacement || typeof replacement.stop !== "boolean") {
              throw recordHookFailure("after-iteration", "replace is missing stop");
            }
            if (replacement.stop) {
              stopCause = "stop_condition";
              stopReason =
                typeof replacement.reason === "string"
                  ? replacement.reason
                  : "Iteration stopped by hook";
              break;
            }
          }
        } catch (cause) {
          if (cause instanceof LoopStopError) throw cause;
          throw new LoopStopError("failed", "Post-iteration hook failed", {
            type: "hook_fail_closed",
            message: "Post-iteration hook failed",
          });
        }
        if (stopCause !== "failed") continue;
        if (stepsUsed >= options.maxSteps && !pendingRepair && !reentry) {
          stopCause = "max_steps";
          stopReason = `The run reached its step limit (${options.maxSteps})`;
          break;
        }
      }
    }
  } catch (cause) {
    await failFill(cause);
    if (openStepSpan) {
      await safeEnd(
        openStepSpan,
        {
          status: (stopCause as string) === "cancelled" ? "cancelled" : "error",
          ...(runError ? { error: { type: runError.type, message: runError.message } } : {}),
          stopReason: stopCause,
          metadata: { iteration: activeIteration, step: activeStep },
        },
        "agent.native.loop#step-span-end-unwind",
      );
      openStepSpan = undefined;
    }
  } finally {
    // Close the run span with what we know, whatever happened. Trace failures are swallowed by
    // safeEnd and can never replace the loop result.
    try {
      await safeEnd(
        runSpan,
        {
          status:
            (stopCause as string) === "cancelled"
              ? "cancelled"
              : (stopCause as string) === "failed" || (stopCause as string) === "invalid_output"
                ? "error"
                : "ok",
          usage: usageNow(),
          stopReason: stopCause,
          ...(runError ? { error: { type: runError.type, message: runError.message } } : {}),
          metadata: { iterations, steps: stepsUsed, toolCalls: toolCallsUsed },
        },
        "agent.native.loop#run-span-end",
      );
    } catch (cause) {
      noteSwallowed("agent.native.loop#run-span-end", cause);
    }
  }

  const usage = usageNow();
  const chargedTokens = attempts.reduce(
    (total, attempt) => total + chargeableTokens(attempt.usage),
    0,
  );
  return {
    stopCause,
    ...(stopReason ? { reason: stopReason } : {}),
    finalText,
    messages: transcript,
    steps,
    usage,
    chargedTokens,
    attempts,
    iterations,
    toolCalls: toolCallsUsed,
    truncated,
    ...(output !== undefined ? { output } : {}),
    ...(outputSource ? { outputSource } : {}),
    ...(usedFallback ? { usedFallback: true } : {}),
    ...(approvalRequired ? { approvalRequired } : {}),
    ...(runError ? { error: runError } : {}),
    hookFailures,
  };
}

export type { ModelAttemptLifecycle };
export { emptyUsage };
