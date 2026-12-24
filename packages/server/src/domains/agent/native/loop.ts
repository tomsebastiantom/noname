import { createHash, randomUUID } from "node:crypto";
import { agentToolEffect } from "@noname/contracts";
import type { z } from "zod";
import { DomainError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import {
  chargeableTokens,
  emptyUsage,
  sanitizeModelErrorMessage,
  sumUsage,
} from "../../llm/runtime";
import { argsHashOf, argsPreviewOf } from "../approval-call";
import { effectPolicyForToolCall } from "../effect-policy";
import { isAgentRunFatalError } from "../run-fatal";
import { executeResumedParkedBatch } from "./resume-batch";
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
  type CanonicalPart,
  type LoopSpan,
  type LoopSpanEnd,
  type ModelAttemptLifecycle,
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelCallInput,
  type ModelGateway,
  ModelGatewayError,
  type ModelOutput,
  type ModelReference,
  type ModelToolDescriptor,
  type TokenUsage,
  type ToolCall,
} from "./types";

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

/** Attempt key shared by `beforeAttempt` and `afterAttempt` (provider + model + credential + index). */
function attemptKeyOf(entry: {
  providerId: string;
  modelId: string;
  credentialId: string;
  attempt: number;
}): string {
  return `${entry.providerId}:${entry.modelId}:${entry.credentialId}:${entry.attempt}`;
}

function parseModelReference(value: unknown): ModelReference | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.providerId !== "string" || !record.providerId.trim()) return null;
  if (typeof record.modelId !== "string" || !record.modelId.trim()) return null;
  return { providerId: record.providerId.trim(), modelId: record.modelId.trim() };
}

export const LOOP_TOOL_EFFECTS = ["read", "propose", "apply"] as const;
export type LoopToolEffect = (typeof LOOP_TOOL_EFFECTS)[number];

export type LoopToolOutcome =
  | {
      kind: "result";
      result: unknown;
      trace?: { grantId?: string; idempotencyKey?: string };
    }
  | {
      kind: "denied";
      result: unknown;
      trace?: { grantId?: string; idempotencyKey?: string };
    }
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

/** One guarded call waiting for a person's decision: real provider id + canonical args hash. */
export interface LoopApprovalRequiredCall {
  toolName: string;
  toolCallId: string;
  argsHash: string;
  /** The validated parsed arguments, persisted for durable execution on resume. */
  args: unknown;
  argsPreview: Record<string, unknown>;
  effect: "external_effect" | "live_write";
}

/**
 * A decided concrete call read from the durable approval claim on resume. Binding is by provider
 * `toolCallId` AND `argsHash`, and the decision is consumed once in this execution.
 */
export interface LoopApprovalDecision {
  itemId: string;
  tool: string;
  toolCallId: string;
  argsHash: string;
  decision: "approved" | "rejected" | "expired";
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
      response: ModelOutput;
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
    | { ok: true; reservationId: string; tokens?: number }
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
  }): Promise<
    | { ok: true }
    | { ok: false; reason: "budget_exhausted" | "unavailable" | "error"; message?: string }
  >;
  release(input: { orgId: string; reservationId: string }): Promise<void>;
  /** Release held reservations left by a crashed/reclaimed execution before reserving anew. */
  releaseRunHolds?(input: { orgId: string; runId: string }): Promise<void>;
  /** Preflight for a resumed approved batch: refuse to execute an effect after the run budget is gone. */
  available?(input: { orgId: string; runId: string }): Promise<{ ok: boolean; reason?: string }>;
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
  /** Unique per execution; keeps model reservation keys from colliding with prior settled keys. */
  executionId?: string;
  agentType?: string | null;
  registeredAgentId?: string | null;
  gateway: ModelGateway;
  tools: readonly LoopTool[];
  system?: string;
  history?: readonly CanonicalMessage[];
  prompt: string;
  /** Structured model reference resolved before the loop; required for a real gateway call. */
  model: ModelReference;
  /** Ordered fallback models tried by the gateway after the primary exhausts retryable attempts. */
  fallbackModels?: readonly ModelReference[];
  /** Explicit BYOK credential choice; absent lets the gateway use the ordered policy candidates. */
  credentialId?: string;
  /**
   * Selection context pinned at run start and forwarded to the gateway's call-time credential
   * re-resolution (review S4): the funding path, user, agent type and channel must be the SAME as
   * the selection that produced `model`, so the call cannot silently switch payer/policy scope.
   */
  funding?: ModelCallInput["funding"];
  userId?: ModelCallInput["userId"];
  channel?: ModelCallInput["channel"];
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
  /**
   * LLM RFC §6.3: per-attempt admission re-check for the concrete credential the gateway is about
   * to call. The run's first candidate was admitted before the run started; a fallback credential
   * (or a fallback model on another funding path) has its own per-key cap, so its admission is
   * checked before the provider call. A refusal throws before any request leaves the process.
   */
  admitAttempt?: (input: {
    attempt: number;
    providerId: string;
    modelId: string;
    credentialId: string;
    funding: NonNullable<ModelCallInput["funding"]>;
    runTokensUsed: number;
  }) => Promise<void>;
  /**
   * LLM RFC §5.4: attribution hook for every committed provider attempt (a call that reached the
   * model, whether it succeeded or failed). The executor maps the provider usage and attributes the
   * row to the run/task/user/key/funding.
   */
  recordAttemptUsage?: (input: {
    attempt: number;
    providerId: string;
    modelId: string;
    credentialId: string;
    funding: NonNullable<ModelCallInput["funding"]>;
    status: "ok" | "error";
    usage: TokenUsage;
  }) => Promise<void>;
  /**
   * Called whenever the loop's charged-token total changes: known usage charges the actual
   * chargeable tokens; a reached-but-unknown-usage attempt charges the reserved estimate (or 0 when
   * never reached). Tool-called generation reads this so its per-attempt run-ceiling check sees the
   * same total the run will report, including reserved estimates (review round 2 P2-4).
   */
  onChargedTokens?: (tokens: number) => void;
  /** AR-AA1 resume: the parked model batch (last assistant message's tool_calls) to execute now. */
  resumedToolCalls?: readonly ToolCall[];
  /** AR-AA1 resume: persisted decisions bound to this batch's provider toolCallIds. */
  approvalDecisions?: readonly LoopApprovalDecision[];
  /** AR-AA1: cumulative tool calls already used by earlier parked executions of this run. */
  initialToolCallsUsed?: number;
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
  /** Tokens charged: known usage actual, reached-but-unknown the reserved estimate, never-reached 0. */
  chargedTokens: number;
  attempts: readonly ModelAttemptOutcome[];
  iterations: number;
  toolCalls: number;
  truncated: boolean;
  output?: unknown;
  outputSource?: "model" | "fallback";
  usedFallback?: boolean;
  approvalRequired?: { toolCalls: readonly LoopApprovalRequiredCall[] };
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

function isProviderOptions(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCanonicalPart(value: unknown): value is CanonicalPart {
  if (!isProviderOptions(value)) return false;
  const part = value as Record<string, unknown>;
  if (part.providerOptions !== undefined && !isProviderOptions(part.providerOptions)) {
    return false;
  }
  if (part.type === "text" || part.type === "reasoning") {
    return typeof part.text === "string";
  }
  if (part.type === "tool_call") {
    return typeof part.toolCallId === "string" && typeof part.toolName === "string";
  }
  if (part.type === "tool_result") {
    if (typeof part.toolCallId !== "string" || typeof part.toolName !== "string") return false;
    if (part.error !== undefined) {
      if (!isProviderOptions(part.error)) return false;
      const error = part.error as Record<string, unknown>;
      if (typeof error.type !== "string" || typeof error.message !== "string") return false;
    }
    return true;
  }
  return false;
}

function isCanonicalMessage(value: unknown): value is CanonicalMessage {
  if (!isProviderOptions(value)) return false;
  const entry = value as Record<string, unknown>;
  if (
    entry.role !== "system" &&
    entry.role !== "user" &&
    entry.role !== "assistant" &&
    entry.role !== "tool"
  ) {
    return false;
  }
  if (!Array.isArray(entry.content) || !entry.content.every(isCanonicalPart)) return false;
  if (entry.providerOptions !== undefined && !isProviderOptions(entry.providerOptions)) {
    return false;
  }
  return true;
}

function isCanonicalMessages(value: unknown): value is CanonicalMessage[] {
  return Array.isArray(value) && value.every(isCanonicalMessage);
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
  reservedTokens?: number;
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
  const executionId = options.executionId ?? randomUUID();
  const toolsByName = new Map(options.tools.map((tool) => [tool.name, tool]));
  // Guarded effects are offered within the actor ceiling; they pause only when the model actually
  // calls one with arguments (RFC §5). No allowlist approval gate filters the offer list.
  const offeredTools = [...options.tools];
  const offeredDescriptors: ModelToolDescriptor[] = offeredTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }));
  const offeredNames = offeredTools.map((tool) => tool.name).sort();

  let transcript = initialTranscript({
    ...(options.system ? { system: options.system } : {}),
    // Resume: the continuation prompt is appended AFTER the parked batch's tool results so the
    // transcript order is assistant(tool_calls) -> tool(result) -> user(continuation).
    ...(options.resumedToolCalls?.length ? {} : { prompt: options.prompt }),
    ...(options.history ? { history: options.history } : {}),
  });
  let currentModel: ModelReference = options.model;
  let currentProviderOptions = options.providerOptions;
  let stepsUsed = 0;
  let iterations = 0;
  let toolCallsUsed = Math.max(0, Math.floor(options.initialToolCallsUsed ?? 0));
  const approvalDecisions = [...(options.approvalDecisions ?? [])];
  let resumedBatchExecuted = false;
  let outputRepairsUsed = 0;
  let truncated = false;
  let pendingRepair = false;
  let reentry = false;
  let reentryRetries = 0;
  let chargedTotal = 0;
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

  const releaseHold = async (reservationId: string, where: string): Promise<void> => {
    try {
      await options.budget?.release({ orgId: options.orgId, reservationId });
    } catch (cause) {
      noteSwallowed(where, cause);
    }
  };

  const hasKnownChargeableUsage = (usage: TokenUsage): boolean =>
    usage.total !== null || (usage.input !== null && usage.output !== null);

  const budgetStopFor = (reason: string, message: string | undefined): LoopStopError => {
    if (reason === "budget_exhausted") {
      return new LoopStopError("budget_exhausted", message ?? "The run budget is exhausted", {
        type: "budget_exhausted",
        message: "The run budget is exhausted",
      });
    }
    return new LoopStopError("failed", message ?? "The run budget could not be settled", {
      type: "budget_settlement_failed",
      message: "The run budget could not be settled",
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
    // A typed domain failure (e.g. the `llm` resolver's LLM_VAULT_UNAVAILABLE / revoked-credential
    // error thrown out of the gateway) keeps its code on the run error so the executor can rethrow
    // the typed failure instead of flattening it to a generic run failure.
    if (cause instanceof DomainError) {
      stopCause = cause.code === "LLM_LIMIT_EXCEEDED" ? "budget_exhausted" : "failed";
      stopReason = cause.message;
      runError = { type: cause.code, message: cause.message };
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
      // LLM RFC §6.3: the credential this attempt will use may be a fallback candidate (its own
      // per-key cap) or a fallback model on another funding path. Re-check admission BEFORE the
      // budget reservation and before any provider request.
      if (options.admitAttempt) {
        try {
          await options.admitAttempt({
            attempt: context.attempt,
            providerId: context.providerId,
            modelId: context.modelId,
            credentialId: context.credentialId,
            funding: context.funding,
            runTokensUsed: chargedTotal,
          });
        } catch (cause) {
          if (cause instanceof LoopStopError) throw cause;
          if (cause instanceof DomainError) {
            throw new LoopStopError(
              cause.code === "LLM_LIMIT_EXCEEDED" ? "budget_exhausted" : "failed",
              cause.message,
              { type: cause.code, message: cause.message },
            );
          }
          noteSwallowed("agent.native.loop#attempt-admission", cause);
          throw new LoopStopError("failed", "The run's LLM limit could not be checked", {
            type: "limit_check_failed",
            message: "The run's LLM limit could not be checked",
          });
        }
      }
      let reservationId: string | undefined;
      let reservedTokens: number | undefined;
      if (options.budget) {
        reservationSequence += 1;
        const idempotencyKey = `model:${options.runId}:${executionId}:${reservationSequence}`;
        let reserved: Awaited<ReturnType<LoopBudget["reserve"]>>;
        try {
          reserved = await options.budget.reserve({
            orgId: options.orgId,
            runId: options.runId,
            idempotencyKey,
            tokens: reserveTokensPerAttempt,
            costMicros: 0,
            provider: context.providerId,
            model: context.modelId,
            ref: `execution:${executionId}:iteration:${activeIteration}:attempt:${context.attempt}`,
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
        reservedTokens = reserved.tokens ?? reserveTokensPerAttempt;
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
                provider: context.providerId,
                model: context.modelId,
                ...(activePromptHash ? { promptHash: activePromptHash } : {}),
              })
          : undefined,
        "agent.native.loop#model-span-start",
      );
      pendingAttempts.set(attemptKeyOf(context), {
        ...(reservationId ? { reservationId } : {}),
        ...(reservedTokens !== undefined ? { reservedTokens } : {}),
        ...(span ? { span } : {}),
      });
    },

    async afterAttempt(outcome) {
      attempts.push(outcome);
      const key = attemptKeyOf(outcome);
      const pending = pendingAttempts.get(key);
      pendingAttempts.delete(key);
      const knownUsage = hasKnownChargeableUsage(outcome.usage);
      const reached = outcome.reachedModel ?? outcome.status === "ok";
      const tokensToCharge = knownUsage
        ? chargeableTokens(outcome.usage)
        : reached
          ? (pending?.reservedTokens ?? reserveTokensPerAttempt)
          : 0;
      await safeEnd(
        pending?.span,
        {
          status: outcome.status === "ok" ? "ok" : outcome.error?.cancelled ? "cancelled" : "error",
          usage: outcome.usage,
          ...(outcome.finishReason !== undefined ? { finishReason: outcome.finishReason } : {}),
          ...(outcome.error
            ? { error: { type: outcome.error.type, message: outcome.error.message } }
            : {}),
          metadata: {
            usageKnown: knownUsage,
            reachedModel: reached,
            chargedTokens: tokensToCharge,
            chargedEstimate: !knownUsage && reached,
          },
        },
        "agent.native.loop#model-span-end",
      );
      // LLM RFC §5.4: one usage row per committed provider attempt (an attempt that reached the
      // model, whether it succeeded or failed). Never-reached attempts spent nothing and are not
      // committed. A usage-accounting failure fails the run closed rather than undercounting spend.
      const committed = outcome.status === "ok" || outcome.reachedModel === true;
      if (committed && options.recordAttemptUsage) {
        try {
          await options.recordAttemptUsage({
            attempt: outcome.attempt,
            providerId: outcome.providerId,
            modelId: outcome.modelId,
            credentialId: outcome.credentialId,
            funding: outcome.funding,
            status: outcome.status,
            usage: outcome.usage,
          });
        } catch (cause) {
          if (pending?.reservationId && options.budget) {
            await releaseHold(
              pending.reservationId,
              "agent.native.loop#budget-release-after-usage-error",
            );
          }
          noteSwallowed("agent.native.loop#usage-record", cause);
          throw new LoopStopError("failed", "The run's LLM usage could not be recorded", {
            type: "usage_accounting_failed",
            message: "The run's LLM usage could not be recorded",
          });
        }
      }
      if (!pending?.reservationId || !options.budget) {
        // No envelope ledger: still charge the same amount as with one (actual usage, else the
        // reserved estimate for a reached-but-unknown attempt, else 0) so `chargedTokens` and the
        // tool actor's run-tokens-so-far never under-report.
        chargedTotal += tokensToCharge;
        options.onChargedTokens?.(chargedTotal);
        return;
      }
      try {
        if (outcome.status === "ok" || reached || tokensToCharge > 0) {
          const settled = await options.budget.consume({
            orgId: options.orgId,
            reservationId: pending.reservationId,
            tokens: tokensToCharge,
            costMicros: 0,
            provider: outcome.providerId,
            model: outcome.modelId,
            ref: `iteration:${activeIteration}:attempt:${outcome.attempt}:${outcome.status}`,
          });
          if (!settled.ok) {
            await releaseHold(
              pending.reservationId,
              "agent.native.loop#budget-release-after-consume",
            );
            throw budgetStopFor(settled.reason, settled.message);
          }
          chargedTotal += tokensToCharge;
          options.onChargedTokens?.(chargedTotal);
        } else {
          await releaseHold(pending.reservationId, "agent.native.loop#budget-release");
        }
      } catch (cause) {
        if (cause instanceof LoopStopError) throw cause;
        const code =
          typeof cause === "object" && cause !== null && "code" in cause
            ? String((cause as { code?: unknown }).code)
            : "";
        await releaseHold(pending.reservationId, "agent.native.loop#budget-release-after-error");
        if (code === "BUDGET_EXCEEDED") {
          throw budgetStopFor("budget_exhausted", undefined);
        }
        noteSwallowed("agent.native.loop#budget-settle", cause);
        throw new LoopStopError("failed", "The run budget could not be settled", {
          type: "budget_settlement_failed",
          message: "The run budget could not be settled",
        });
      }
    },
  };

  const callModel = async (): Promise<ModelOutput> => {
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
        model: currentModel,
        ...(options.fallbackModels ? { fallbackModels: options.fallbackModels } : {}),
        ...(options.credentialId ? { credentialId: options.credentialId } : {}),
        ...(options.funding ? { funding: options.funding } : {}),
        ...(options.userId ? { userId: options.userId } : {}),
        ...(options.agentType ? { agentType: options.agentType } : {}),
        ...(options.channel ? { channel: options.channel } : {}),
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

  const runModelCall = async (): Promise<ModelOutput> => {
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

  const executeToolCall = async (call: ToolCall): Promise<ToolCallResult> => {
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

    let spanClosed = false;
    const closeSpan = async (end: LoopSpanEnd): Promise<void> => {
      if (spanClosed) return;
      spanClosed = true;
      await safeEnd(span, end, "agent.native.loop#tool-span-end");
    };
    const finish = async (result: ToolCallResult): Promise<ToolCallResult> => {
      const trace =
        result.outcome.kind === "result" || result.outcome.kind === "denied"
          ? result.outcome.trace
          : undefined;
      await closeSpan({
        status: result.record.status === "ok" ? "ok" : "error",
        args: call.args,
        result:
          result.outcome.kind === "result" || result.outcome.kind === "denied"
            ? result.outcome.result
            : undefined,
        ...(result.outcome.kind === "error" || result.outcome.kind === "abort"
          ? { error: result.outcome.error }
          : {}),
        ...(trace?.grantId ? { grantId: trace.grantId } : {}),
        ...(trace?.idempotencyKey ? { idempotencyKey: trace.idempotencyKey } : {}),
        ...(tool?.capabilityName ? { metadata: { capabilityId: tool.capabilityName } } : {}),
      });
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
        index: 0,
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

    const run = async (): Promise<ToolCallResult> => {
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
          const blocked = verdict.reason ?? "Tool call blocked by hook";
          throw new LoopStopError("stop_condition", blocked, {
            type: "hook_blocked",
            message: blocked,
          });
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

      // AR-AA1: the effect policy decides auto / approval / deny for the concrete validated call.
      const policy = effectPolicyForToolCall({ tool: tool.name, args: validatedArgs.value });
      if (policy === "deny") {
        const outcome: LoopToolOutcome = {
          kind: "denied",
          result: {
            allowed: false,
            denied: true,
            reason: "tool_denied",
            tool: tool.name,
            toolCallId: call.toolCallId,
          },
        };
        return finish(
          record("denied", outcome, {
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            result: outcome.result,
          }),
        );
      }
      if (policy === "approval") {
        // A guarded call executes only when this execution owns a durable decision bound to this
        // exact provider toolCallId AND argsHash. Without it the batch parks; a mismatch is never
        // treated as approval. The decision is consumed once.
        const argsHash = argsHashOf(validatedArgs.value);
        const index = approvalDecisions.findIndex(
          (decision) => decision.toolCallId === call.toolCallId,
        );
        const decision = index >= 0 ? approvalDecisions[index] : undefined;
        if (!decision) {
          throw new LoopStopError("approval_required", `Tool "${tool.name}" requires approval`);
        }
        if (decision.tool !== tool.name || decision.argsHash !== argsHash) {
          throw new LoopStopError(
            "approval_required",
            `Approval decision does not match call ${call.toolCallId}`,
          );
        }
        approvalDecisions.splice(index, 1);
        if (decision.decision !== "approved") {
          const outcome: LoopToolOutcome = {
            kind: "denied",
            result: {
              allowed: false,
              denied: true,
              reason: "approval_rejected",
              tool: tool.name,
              toolCallId: call.toolCallId,
              argsHash,
              approvalItemId: decision.itemId,
              ...(decision.decision === "expired" ? { expired: true } : {}),
            },
          };
          return finish(
            record("denied", outcome, {
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              result: outcome.result,
            }),
          );
        }
      }

      await guardBeforeCall();

      let outcome: LoopToolOutcome;
      let executionAttempt = 0;
      for (;;) {
        try {
          outcome = await tool.execute(validatedArgs.value);
        } catch (cause) {
          // I/O/accounting/policy failures inside a tool-called model call fail the RUN closed; only
          // ordinary tool errors become a model-visible `tool_execution_failed` (review round 1 P1-3).
          if (isAgentRunFatalError(cause)) {
            const inner = cause.cause;
            if (inner instanceof DomainError) {
              throw new LoopStopError(
                inner.code === "LLM_LIMIT_EXCEEDED" ? "budget_exhausted" : "failed",
                inner.message,
                { type: inner.code, message: inner.message },
              );
            }
            throw new LoopStopError("failed", cause.message, {
              type: cause.code,
              message: cause.message,
            });
          }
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
            const blocked = `Hook requested a retry of non-idempotent tool "${tool.name}"`;
            throw new LoopStopError("stop_condition", blocked, {
              type: "hook_blocked",
              message: blocked,
            });
          }
          if (executionAttempt >= maxHookRetries) {
            throw recordHookFailure("after-tool", "retry budget exhausted");
          }
          executionAttempt += 1;
          continue;
        }
        if (after.action === "block") {
          const blocked = after.reason ?? "Tool result blocked by hook";
          throw new LoopStopError("stop_condition", blocked, {
            type: "hook_blocked",
            message: blocked,
          });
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
    try {
      return await run();
    } catch (cause) {
      const stop = cause instanceof LoopStopError ? cause : undefined;
      await closeSpan({
        status: stop?.stopCause === "cancelled" ? "cancelled" : "error",
        args: call.args,
        error: stop?.info
          ? { type: stop.info.type, message: stop.info.message }
          : {
              type:
                stop?.stopCause === "approval_required" ? "approval_required" : "tool_call_stopped",
              message:
                cause instanceof Error
                  ? sanitizeModelErrorMessage(cause.message)
                  : "Tool call stopped",
            },
        ...(tool?.capabilityName ? { metadata: { capabilityId: tool.capabilityName } } : {}),
      });
      throw cause;
    }
  };

  const executeBatch = async (calls: readonly ToolCall[]): Promise<ToolCallResult[]> => {
    const needsSequential = calls.some((call) => {
      const tool = toolsByName.get(call.toolName);
      return Boolean(tool && (tool.approval === "human" || tool.effect !== "read"));
    });
    const results = new Array<ToolCallResult | undefined>(calls.length);
    let firstError: unknown;
    let failed = false;
    if (needsSequential || maxParallelTools === 1) {
      for (let index = 0; index < calls.length; index += 1) {
        const call = calls[index];
        if (!call) continue;
        try {
          results[index] = await executeToolCall(call);
        } catch (cause) {
          firstError = cause;
          failed = true;
          break;
        }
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
            results[index] = await executeToolCall(call);
          } catch (cause) {
            stopped = true;
            if (!failed) {
              firstError = cause;
              failed = true;
            }
          }
        }
      };
      const workers = Array.from({ length: Math.min(maxParallelTools, calls.length) }, () =>
        worker(),
      );
      await Promise.all(workers);
    }
    // Flush records and transcript entries in the original tool-call order, regardless of the
    // order in which parallel reads happened to finish.
    const completed: ToolCallResult[] = [];
    for (const result of results) {
      if (!result) continue;
      result.record.index = steps.length;
      steps.push(result.record);
      completed.push(result);
    }
    const entries = completed.map((result) => result.modelMessage);
    if (entries.length > 0) transcript.push(toolResultMessage(entries));
    if (failed) throw firstError;
    return completed;
  };

  try {
    if (options.budget?.releaseRunHolds) {
      try {
        await options.budget.releaseRunHolds({ orgId: options.orgId, runId: options.runId });
      } catch (cause) {
        noteSwallowed("agent.native.loop#budget-reconcile", cause);
        throw new LoopStopError("failed", "The run's prior budget holds could not be reconciled", {
          type: "budget_reconcile_failed",
          message: "The run's prior budget holds could not be reconciled",
        });
      }
    }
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
        runError = { type: "hook_blocked", message: stopReason };
        break;
      }
      if (verdict.action === "replace") {
        const replacement = parsePlainObject(verdict.value);
        if (!replacement || !isCanonicalMessages(replacement.messages)) {
          throw recordHookFailure("before-run", "replace is missing messages");
        }
        transcript = cloneTranscript(replacement.messages);
      }
      break;
    }
    if (stopCause === "stop_condition" && stopReason) {
      // before-run blocked: no model call, no tokens, no tools.
    } else {
      for (;;) {
        if (!resumedBatchExecuted) {
          resumedBatchExecuted = true;
          if (options.resumedToolCalls?.length) {
            // AR-AA1 resume: execute the parked model batch through the normal tool path (spans,
            // hooks, guards, action ceiling, authority) before the next model call. Every
            // tool_call in the parked assistant message gets its result in order; the continuation
            // prompt is appended AFTER those tool results.
            const outcome = await executeResumedParkedBatch({
              calls: options.resumedToolCalls,
              maxToolCalls: options.maxToolCalls,
              toolCallsUsed,
              executeBatch,
              ...(options.budget ? { budget: options.budget } : {}),
              orgId: options.orgId,
              runId: options.runId,
            });
            // Decisions belong to the parked batch only; never leave them available to later calls.
            approvalDecisions.length = 0;
            if (outcome.kind === "ok") {
              toolCallsUsed = outcome.toolCallsUsed;
              transcript.push(message("user", options.prompt));
            } else if (outcome.kind === "limit") {
              stopCause = "stop_condition";
              stopReason = `The run reached its tool-call limit (${options.maxToolCalls})`;
              runError = { type: "stop_condition", message: stopReason };
              break;
            } else if (outcome.kind === "budget") {
              stopCause = "budget_exhausted";
              stopReason = outcome.reason ?? "The run budget is exhausted";
              runError = { type: "budget_exhausted", message: stopReason };
              break;
            } else if (outcome.kind === "budget_failed") {
              stopCause = "failed";
              stopReason = "The run budget could not be checked";
              runError = { type: "budget_settlement_failed", message: stopReason };
              break;
            } else {
              await failFill(outcome.cause);
              break;
            }
          }
          approvalDecisions.length = 0;
        }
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

        let response: ModelOutput | undefined;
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
                const blocked = verdict.reason ?? "Model call blocked by hook";
                throw new LoopStopError("stop_condition", blocked, {
                  type: "hook_blocked",
                  message: blocked,
                });
              }
              if (verdict.action === "replace") {
                const replacement = parsePlainObject(verdict.value);
                if (!replacement)
                  throw recordHookFailure("before-model", "replace value is malformed");
                if ("messages" in replacement) {
                  if (!isCanonicalMessages(replacement.messages)) {
                    throw recordHookFailure("before-model", "replacement messages are malformed");
                  }
                  transcript = cloneTranscript(replacement.messages);
                }
                if ("model" in replacement) {
                  const model = parseModelReference(replacement.model);
                  if (!model) {
                    throw recordHookFailure("before-model", "replacement model is malformed");
                  }
                  currentModel = model;
                }
                if ("providerOptions" in replacement) {
                  const optionsValue = parsePlainObject(replacement.providerOptions);
                  if (!optionsValue || !Object.values(optionsValue).every(isProviderOptions)) {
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
            if (truncation.overflow) {
              throw new LoopStopError(
                "failed",
                "The transcript could not be bounded to the configured context limit",
                {
                  type: "transcript_overflow",
                  message: "The transcript could not be bounded to the configured context limit",
                },
              );
            }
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
              if (reentryRetries >= maxHookRetries) {
                throw recordHookFailure("after-model", "retry budget exhausted");
              }
              reentryRetries += 1;
              reentry = true;
              continue;
            }
            if (afterModel.action === "block") {
              const blocked = afterModel.reason ?? "Model output blocked by hook";
              throw new LoopStopError("stop_condition", blocked, {
                type: "hook_blocked",
                message: blocked,
              });
            }
            if (afterModel.action === "replace") {
              const replacement = parsePlainObject(afterModel.value);
              const replacementMessage: unknown = replacement ? replacement.message : undefined;
              if (
                !isCanonicalMessage(replacementMessage) ||
                replacementMessage.role !== "assistant"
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
        let repairRestart = false;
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
            runError = { type: "stop_condition", message: stopReason };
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
              repairRestart = true;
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
            // Guarded effect calls pause only here: after the model chose its arguments, with the
            // provider's real toolCallId, the validated args and the canonical args hash.
            const pendingApproval: LoopApprovalRequiredCall[] = [];
            for (const call of toolCalls) {
              const tool = toolsByName.get(call.toolName);
              if (tool?.approval !== "human") continue;
              const parsedArgs = parseToolArguments(call.args);
              if (!parsedArgs.ok) continue; // execution reports the model-visible argument error
              const validated = tool.validate(parsedArgs.args);
              if (!validated.ok) continue;
              const policy = effectPolicyForToolCall({
                tool: tool.name,
                args: validated.value,
              });
              if (policy === "deny") continue; // executeToolCall returns a typed denial
              if (policy !== "approval") continue;
              const argsHash = argsHashOf(validated.value);
              const effect = agentToolEffect(tool.name);
              if (effect !== "external_effect" && effect !== "live_write") continue;
              pendingApproval.push({
                toolName: tool.name,
                toolCallId: call.toolCallId,
                argsHash,
                args: validated.value,
                argsPreview: argsPreviewOf(validated.value),
                effect,
              });
            }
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
        if (repairRestart) continue;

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
            runError = { type: "stop_condition", message: stopReason };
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
            runError = { type: "hook_blocked", message: stopReason };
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
              runError = { type: "hook_blocked", message: stopReason };
              break;
            }
            if (reentryRetries >= maxHookRetries) {
              throw recordHookFailure("after-iteration", "retry budget exhausted");
            }
            reentryRetries += 1;
            reentry = true;
            continue;
          }
          if (afterIteration.action === "replace") {
            const replacement = parsePlainObject(afterIteration.value);
            if (
              !replacement ||
              typeof replacement.stop !== "boolean" ||
              (replacement.reason !== undefined && typeof replacement.reason !== "string")
            ) {
              throw recordHookFailure("after-iteration", "replace is missing stop");
            }
            if (replacement.stop) {
              stopCause = "stop_condition";
              stopReason =
                typeof replacement.reason === "string"
                  ? replacement.reason
                  : "Iteration stopped by hook";
              runError = { type: "hook_blocked", message: stopReason };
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
  const chargedTokens = chargedTotal;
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
