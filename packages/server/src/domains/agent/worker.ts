import type { WriteAudit } from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import { DelayedError, Worker } from "bullmq";
import { DomainError, ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { registerBullmqWorker } from "../../kernel/runtime/bullmq-workers";
import { recordAgentRunSpend } from "../../kernel/runtime/metrics";
import { getRedisConnection } from "../../kernel/runtime/redis";
import {
  noteRuntimeBackoff,
  type RuntimeLease,
  type TenantRuntimeLimiter,
} from "../../kernel/runtime/redis-limiter";
import {
  isModelAllowedByPolicy,
  providerOfModelSpec,
  type ResolvedRuntimeLimits,
} from "../../kernel/runtime/runtime-policy";
import { flushEvents } from "../../platform/aggregate-root";
import { noteSwallowed } from "../../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import { inferAgentFailurePhase } from "./agent-failure-phase";
import { humanizeAgentTaskErrorFromUnknown } from "./agent-task-error";
import type { AgentDraftProposal } from "./draft/ports";
import type { AgentDraftService } from "./draft/service";
import { AgentTask } from "./entity";
import type { AgentRunStop } from "./kill-switch/ports";
import { mergeOrchestrateProgress } from "./orchestrate-progress";
import type { AgentTaskDTO, AgentTaskOutcome, AgentTaskStorage } from "./ports";
import type { AgentJobData } from "./queue";
import { resolveRunAllowedTools } from "./run-tools";
import type { AgentKillSwitchGuard } from "./service";
import {
  type AgentBudgetPolicy,
  budgetStateFor,
  periodStart,
  type ResolvedAgentPolicy,
} from "./spend";
import { requireAgentTask } from "./task-guards";
import type { AgentExecutor } from "./tools";

export interface AgentWorkerDeps extends AgentWorkerHooks {
  registryStorage?: AgentRegistryStorage;
  /** The tenant's spend policy, for the run's budget outcome (SRV-EX-09). */
  budget?: {
    policy(orgId: string): Promise<AgentBudgetPolicy>;
    /** F4 D5: the effective policy for one catalogue type, resolved once at run start. */
    policyForAgentType?(orgId: string, agentType: string): Promise<ResolvedAgentPolicy | null>;
    /** F4 §5.4: tokens the org spent on this agent type this period. */
    spendForAgentType?(orgId: string, since: Date, agentType: string): Promise<number>;
  };
  /**
   * F2: required, not optional. A worker without the stop check is a worker that runs what the tenant stopped;
   * the composition root always passes it, and `startAgentWorker` refuses to start without it at the type level.
   */
  killSwitch: AgentKillSwitchGuard;
  /** F1: required for the same reason — without it the generation tools refuse to propose anything. */
  drafts: Pick<AgentDraftService, "create">;
  /**
   * AR-F1: the shared tenant runtime limiter. The worker resolves the policy once, checks the
   * deployment's configured models against it, then acquires the org concurrency lease + rate
   * token before claiming the task; the lease is released in `finally` on every exit.
   */
  runtime?: Pick<TenantRuntimeLimiter, "resolveLimits" | "acquire">;
  /** The model specs the executor can select; every one must be allowed by the tenant policy. */
  configuredModels?: { primary: string; fallbacks?: readonly string[] };
}

const LIMITER_MIN_BACKOFF_MS = 500;
const LIMITER_MAX_BACKOFF_MS = 60_000;

/**
 * Bounded backoff for a limiter denial. Delayed jobs do not advance BullMQ's `attemptsMade`, so
 * the delay is the limiter's retry-after (clamped), never multiplied by a counter that would stay
 * at zero forever; the clamp still guarantees no spin.
 */
export function limiterBackoffMs(retryAfterMs: number): number {
  return Math.min(
    LIMITER_MAX_BACKOFF_MS,
    Math.max(LIMITER_MIN_BACKOFF_MS, Number.isFinite(retryAfterMs) ? retryAfterMs : 5_000),
  );
}

export interface AgentTaskCompletedContext {
  orgId: string;
  taskId: string;
  type: string;
  prompt: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  model: string;
  tokens: number;
}

/** AR-D1: one terminal transition of a task, for explicit workflow-parent wake. */
export interface AgentTaskTerminalContext {
  orgId: string;
  taskId: string;
  status: "completed" | "failed";
  error?: string | null;
  killSwitch?: "tenant" | "agent" | null;
  /** When the terminal row was written (for wake-latency metrics). */
  at?: Date;
  outcome?: AgentTaskOutcome;
}

export interface AgentWorkerHooks {
  onTaskCompleted?: (ctx: AgentTaskCompletedContext) => Promise<void>;
  /**
   * AR-D1: called after a task reaches completed/failed. A workflow parent is woken through its
   * own `claimRun` CAS; the hook is best-effort because the recovery sweep is the safety net.
   */
  onTaskTerminal?: (ctx: AgentTaskTerminalContext) => Promise<void>;
}

const tracer = trace.getTracer("agent-worker");

async function notifyTaskTerminal(
  deps: AgentWorkerHooks,
  ctx: AgentTaskTerminalContext,
): Promise<void> {
  if (!deps.onTaskTerminal) return;
  try {
    await deps.onTaskTerminal(ctx);
  } catch (cause) {
    // Terminal state is already durable; a lost wake is recovered by the stranded-parent sweep.
    noteSwallowed("agent.worker#terminal-hook", cause);
  }
}

export function completionOutcome(output: Record<string, unknown>): AgentTaskOutcome {
  const stopCause = typeof output.stopCause === "string" ? output.stopCause : undefined;
  const stoppedReason =
    typeof output.stoppedReason === "string" ? output.stoppedReason : "completed";
  const code: AgentTaskOutcome["code"] = stopCause
    ? stopCause === "model_finished"
      ? "completed"
      : stopCause === "max_steps"
        ? "max_steps"
        : stopCause === "budget_exhausted"
          ? "budget_exhausted"
          : stopCause === "stop_condition"
            ? stoppedReason === "action_ceiling"
              ? "action_ceiling"
              : "failed"
            : stopCause === "cancelled"
              ? "cancelled"
              : stopCause === "approval_required"
                ? "approval_rejected"
                : "failed"
    : stoppedReason === "token_ceiling"
      ? "budget_exhausted"
      : stoppedReason === "denied"
        ? "approval_rejected"
        : stoppedReason === "error"
          ? "failed"
          : stoppedReason === "max_steps"
            ? "max_steps"
            : stoppedReason === "action_ceiling"
              ? "action_ceiling"
              : "completed";
  return {
    status: code === "failed" ? "failed" : "completed",
    code,
    stoppedReason: stopCause ?? stoppedReason,
  };
}

export function failureOutcome(err: unknown, message: string): AgentTaskOutcome {
  if (err instanceof DomainError) {
    const stopCause =
      typeof err.details?.stopCause === "string" ? err.details.stopCause : undefined;
    const outcome = (code: AgentTaskOutcome["code"]): AgentTaskOutcome => ({
      status: "failed",
      code,
      reason: message,
      ...(stopCause ? { stoppedReason: stopCause } : {}),
    });
    if (err.code === "AGENT_APPROVAL_REJECTED") {
      return outcome("approval_rejected");
    }
    if (err.code === "AGENT_CANCELLED") {
      return outcome("cancelled");
    }
    if (err.code === "AGENT_KILLED") {
      return outcome("killed");
    }
    if (err.details?.field === "budget") {
      return outcome("budget_exhausted");
    }
    if (
      err.code === "AGENT_INVALID_OUTPUT" ||
      err.code === "AGENT_RUN_FAILED" ||
      err.code === "AGENT_BLOCKED" ||
      err.code === "AGENT_STOPPED"
    ) {
      return outcome("failed");
    }
  }
  return { status: "failed", code: "failed", reason: message };
}

/**
 * The run-start half of F2: refuse before the task becomes `running`.
 *
 * Extracted from the BullMQ callback so the decision is testable without a Redis connection. An unreadable switch
 * is fail-closed **and terminal**: the run is marked failed with the reason instead of being retried, because an
 * orchestrate job is single-attempt and a pending row would otherwise never run again.
 */
export async function stopRunIfSwitched(input: {
  storage: Pick<AgentTaskStorage, "failActive">;
  killSwitch: AgentKillSwitchGuard;
  orgId: string;
  taskId: string;
  registeredAgentId: string | null;
}): Promise<(AgentRunStop & { written: boolean }) | null> {
  const { storage, killSwitch, orgId, taskId, registeredAgentId } = input;
  let stop: AgentRunStop | null;
  try {
    stop = await killSwitch.check(orgId, registeredAgentId);
  } catch (err) {
    const reason = "the kill-switch state could not be read";
    let written = false;
    try {
      // Fail closed and finite: record the refusal on the run, then stop. Nothing will retry this row.
      written = Boolean(
        await storage.failActive(orgId, taskId, {
          status: "failed",
          error: `Agent run not started: ${reason} (fail closed)`,
          killSwitch: null,
        }),
      );
    } catch (writeCause) {
      noteSwallowed("agent.worker#kill-switch-fail-closed-write", writeCause);
    }
    try {
      await killSwitch.auditBlocked({
        orgId,
        stop: { scope: "tenant", agentId: null, reason },
        taskId,
        phase: "start",
      });
    } catch (auditCause) {
      noteSwallowed("agent.worker#kill-switch-audit", auditCause);
    }
    // The stop is returned so the caller records it and does not start the run; the cause is in the row + audit.
    return {
      scope: "tenant",
      agentId: null,
      reason: `${reason}${err instanceof Error ? `: ${err.message}` : ""}`,
      written,
    };
  }
  if (!stop) return null;

  const written = Boolean(
    await storage.failActive(orgId, taskId, {
      status: "failed",
      error: `Stopped by the ${stop.scope} kill switch${stop.reason ? `: ${stop.reason}` : ""}`,
      killSwitch: stop.scope,
    }),
  );
  try {
    await killSwitch.auditBlocked({ orgId, stop, taskId, phase: "start" });
  } catch (auditCause) {
    noteSwallowed("agent.worker#kill-switch-blocked-audit", auditCause);
  }
  return { ...stop, written };
}

/**
 * The run-start policy decision (F4 §5.4, enforcement point 2), extracted so the decision is testable without Redis.
 *
 * It resolves the type's policy **once**, records what it found on the run (`usage_budget_state` already exists), and
 * answers whether the run may start. A blocked run is returned rather than thrown: the worker marks the row failed with
 * the reason, exactly as it does for a kill switch — a queued run that never starts must say why on its own row.
 */
export async function resolveRunStartPolicy(input: {
  storage: Pick<AgentTaskStorage, "update" | "sumTokensSinceForAgentType">;
  budget?: AgentWorkerDeps["budget"];
  orgId: string;
  taskId: string;
  agentType: string | null;
  now?: Date;
}): Promise<
  | { ok: true; policy: ResolvedAgentPolicy | null }
  | { ok: false; policy: ResolvedAgentPolicy; reason: string }
> {
  const { storage, budget, orgId, taskId, agentType } = input;
  if (!agentType || !budget?.policyForAgentType) return { ok: true, policy: null };

  const policy = await budget.policyForAgentType(orgId, agentType);
  if (!policy) return { ok: true, policy: null };

  const since = periodStart(input.now ?? new Date());
  const agentSpend = budget.spendForAgentType
    ? await budget.spendForAgentType(orgId, since, agentType)
    : 0;
  // Only "blocked" is a state this check can set; warning is the org guard's job, at enqueue, where a person can act.
  const state = agentSpend >= policy.monthlyBudget ? "blocked" : "ok";
  await storage.update(orgId, taskId, { usageBudgetState: state });
  if (state === "blocked") {
    return {
      ok: false,
      policy,
      reason: `The ${agentType} agent's budget for this period is exhausted (${agentSpend} of ${policy.monthlyBudget} tokens used); the run was refused before it started`,
    };
  }
  return { ok: true, policy };
}

export function startAgentWorker(
  storage: AgentTaskStorage,
  executor: AgentExecutor,
  deps: AgentWorkerDeps,
): Worker<AgentJobData> | null {
  if (!workersEnabled()) return null;

  const worker = new Worker<AgentJobData>(
    BULLMQ_QUEUES.AGENT,
    async (job, token) => {
      const { taskId, orgId, type, prompt, input, traceparent, tracestate } = job.data;

      const parentContext = traceparent
        ? propagation.extract(context.active(), { traceparent, tracestate })
        : context.active();

      return context.with(parentContext, () =>
        tracer.startActiveSpan(`agent.${type}`, async (span) => {
          try {
            span.setAttribute("agent.task_id", taskId);
            span.setAttribute("agent.org_id", orgId);
            span.setAttribute("agent.type", type);

            const initial = await requireAgentTask(storage, orgId, taskId);
            if (initial.status !== "pending") {
              span.setAttribute("agent.skipped_status", initial.status);
              return;
            }

            // F2: the switch may have been flipped between enqueue and this claim. Refuse before
            // `running` so the run state records a stop, not an execution that started and then
            // failed. The write is a conditional active-status update, so a concurrent
            // claim/completion wins and this worker only notifies when it actually won.
            const stop = await stopRunIfSwitched({
              storage,
              killSwitch: deps.killSwitch,
              orgId,
              taskId,
              registeredAgentId: initial.registeredAgentId,
            });
            if (stop) {
              span.setAttribute("agent.kill_switch", stop.scope);
              if (stop.written) {
                await notifyTaskTerminal(deps, {
                  orgId,
                  taskId,
                  status: "failed",
                  error: `Stopped by the ${stop.scope} kill switch${stop.reason ? `: ${stop.reason}` : ""}`,
                  killSwitch: stop.scope,
                });
              }
              return;
            }

            // The registered agent is loaded once: the executor needs its identity, the catalogue constrains its
            // tools, and a draft records its type.
            const registeredAgent = initial.registeredAgentId
              ? ((await deps.registryStorage?.findById(orgId, initial.registeredAgentId)) ?? null)
              : null;
            const catalogue = registeredAgent
              ? agentCatalogueEntry(registeredAgent.agentType ?? registeredAgent.slug)
              : null;
            const workflowMarker =
              typeof input?.__workflow === "object" && input.__workflow !== null
                ? (input.__workflow as Record<string, unknown>)
                : null;
            const inputAgentType =
              typeof workflowMarker?.agentType === "string" ? workflowMarker.agentType.trim() : "";
            // A workflow child names a catalogue type without a registration; the worker resolves
            // the same catalogue entry the registry path uses, so its draft sink can record the type.
            const agentType =
              catalogue?.type ??
              (inputAgentType ? (agentCatalogueEntry(inputAgentType)?.type ?? null) : null);

            // AR-F1: resolve the tenant runtime policy once for this run, check the configured
            // model(s) against it, then acquire the shared org concurrency lease + rate token
            // **before** claiming. A denied job is delayed with bounded backoff and never claims
            // the task; the lease is released in `finally` on every exit below.
            let lease: RuntimeLease | null = null;
            if (deps.runtime) {
              let limits: ResolvedRuntimeLimits;
              try {
                limits = await deps.runtime.resolveLimits({
                  orgId,
                  agentType,
                  channel: "worker",
                });
              } catch (cause) {
                noteSwallowed("agent.worker#runtime-policy", cause);
                const delay = limiterBackoffMs(5_000);
                noteRuntimeBackoff("agent_worker", "unavailable");
                if (typeof job.moveToDelayed === "function") {
                  await job.moveToDelayed(Date.now() + delay, token);
                  throw new DelayedError("Runtime limiter unavailable");
                }
                throw new ServiceUnavailableError("Runtime limiter unavailable");
              }
              const configured = deps.configuredModels;
              if (configured) {
                const specs = [configured.primary, ...(configured.fallbacks ?? [])].filter(
                  (spec) => spec.trim() !== "",
                );
                const blocked = specs.find((spec) => !isModelAllowedByPolicy(limits.scope, spec));
                if (blocked) {
                  const reason = `The tenant's runtime policy does not allow model ${blocked}; the run was refused before it started`;
                  const written = Boolean(
                    await storage.failActive(orgId, taskId, { status: "failed", error: reason }),
                  );
                  span.setAttribute("agent.policy_blocked", "model");
                  if (written) {
                    await notifyTaskTerminal(deps, {
                      orgId,
                      taskId,
                      status: "failed",
                      error: reason,
                    });
                  }
                  return;
                }
              }
              const acquired = await deps.runtime.acquire({
                orgId,
                agentType,
                channel: "worker",
                // The primary configured model's provider; the deployment gateway can still fall back
                // to another configured provider, so this is the pinned scope for the run's quota key.
                ...(configured ? { provider: providerOfModelSpec(configured.primary) } : {}),
                scope: "agent_worker",
                limits,
              });
              if (!acquired.ok) {
                const delay = limiterBackoffMs(acquired.retryAfterMs);
                noteRuntimeBackoff("agent_worker", acquired.reason);
                if (typeof job.moveToDelayed === "function") {
                  await job.moveToDelayed(Date.now() + delay, token);
                  throw new DelayedError(`Runtime limiter denied: ${acquired.reason}`);
                }
                throw new DomainError(
                  `Runtime limiter denied: ${acquired.reason}`,
                  "AGENT_RATE_LIMITED",
                  429,
                  { reason: acquired.reason, retryAfterMs: acquired.retryAfterMs },
                );
              }
              lease = acquired.lease;
              span.setAttribute("agent.runtime_lease", acquired.lease.id);
            }

            try {
              // AR-D1: an agent child has one job per attempt. The claim is an atomic
              // `pending → running` UPDATE: of two duplicate jobs only one gets the row, so the
              // loser must not run the same child a second time.
              const row = await storage.claimPending(orgId, taskId);
              if (!row) {
                span.setAttribute("agent.skipped_status", "not-pending");
                return;
              }

              // F1: a registered agent may only propose through a catalogue entry. A legacy agent with neither a type
              // nor a catalogue slug gets no sink — the tools then refuse to write anything, which is the deny.
              const drafts = deps.drafts;
              const draftSink =
                !registeredAgent || catalogue
                  ? async (proposal: AgentDraftProposal) => {
                      const audit: WriteAudit = {
                        actorType: row.registeredAgentId ? "agent" : "service",
                        actorId: row.registeredAgentId ?? `agent-task:${row.id}`,
                        ...(row.createdBy?.actorType === "human" && row.createdBy.actorId
                          ? { onBehalfOf: row.createdBy.actorId }
                          : {}),
                        taskId: row.id,
                      };
                      const draft = await drafts.create(
                        orgId,
                        {
                          taskId: row.id,
                          registeredAgentId: row.registeredAgentId,
                          agentType,
                          kind: proposal.kind,
                          summary: proposal.summary,
                          payload: proposal.payload,
                        },
                        audit,
                      );
                      return { id: draft.id };
                    }
                  : undefined;

              const entity = AgentTask.fromDTO(row);
              entity.start();
              // The claim already wrote `running` + heartbeat; only the STARTED event remains.
              flushEvents(entity);

              // F4 §5.4, enforcement point 2: resolve this agent type's policy **once** at run start, record it on the
              // row, and hand the action ceiling to the executor. Resolving it once is what makes "what the console shows"
              // and "what stopped this run" the same number even if the tenant edits the policy mid-run.
              const runPolicy = await resolveRunStartPolicy({
                storage,
                ...(deps.budget ? { budget: deps.budget } : {}),
                orgId,
                taskId,
                agentType,
              });
              if (!runPolicy.ok) {
                entity.fail(runPolicy.reason);
                entity.output = {
                  ...(entity.output ?? {}),
                  __agentOutcome: {
                    status: "failed",
                    code: "budget_exhausted",
                    reason: runPolicy.reason,
                    finishedAt: new Date().toISOString(),
                  } satisfies AgentTaskOutcome,
                };
                const saved = await storage.updateRunning(orgId, taskId, {
                  status: "failed",
                  error: entity.error,
                  output: entity.output,
                });
                if (!saved) {
                  span.setAttribute("agent.skipped_status", "not-running");
                  return;
                }
                flushEvents(entity);
                span.setAttribute("agent.policy_blocked", agentType as string);
                await notifyTaskTerminal(deps, {
                  orgId,
                  taskId,
                  status: "failed",
                  error: runPolicy.reason,
                });
                return;
              }
              const agentPolicy = runPolicy.policy;
              const executorLabel: "native" | "legacy" =
                type === "orchestrate" ? "native" : "legacy";

              try {
                let executorInput: Record<string, unknown> = { ...input, taskId };
                // A task without a registration row (a catalogue-typed workflow child) must never
                // take identity or policy fields from its stored input: those are reserved for the
                // trusted marker/policy below. This closes forged registeredAgentId/agentLabel/
                // maxSteps/actionCeiling/onBehalfOf values from request.input.
                if (!row.registeredAgentId) {
                  delete executorInput.registeredAgentId;
                  delete executorInput.agentSlug;
                  delete executorInput.agentLabel;
                  delete executorInput.agentType;
                  delete executorInput.allowedTools;
                  delete executorInput.maxSteps;
                  delete executorInput.actionCeiling;
                  delete executorInput.onBehalfOf;
                  if (row.createdBy?.actorType === "human" && row.createdBy.actorId) {
                    executorInput.onBehalfOf = row.createdBy.actorId;
                  }
                }
                if (row.registeredAgentId) {
                  executorInput.registeredAgentId = row.registeredAgentId;
                }
                if (registeredAgent) {
                  const delegatorUserId =
                    row.createdBy?.actorType === "human" && row.createdBy.actorId
                      ? row.createdBy.actorId
                      : registeredAgent.ownerUserId;
                  // P1-4: the catalogue is the tool ceiling. A slug is not a security boundary; the entry is.
                  const allowedTools = resolveRunAllowedTools({
                    registeredTools: registeredAgent.allowedTools,
                    catalogueTools: catalogue?.tools ?? null,
                    catalogueType: catalogue?.type ?? null,
                  });
                  executorInput = {
                    ...executorInput,
                    agentSlug: registeredAgent.slug,
                    agentLabel: registeredAgent.label,
                    onBehalfOf: delegatorUserId,
                    ...(catalogue ? { agentType: catalogue.type } : {}),
                    ...(agentPolicy ? { actionCeiling: agentPolicy.actionsPerRun } : {}),
                    // Always present, including `[]`: an empty allowlist means "no tools", never "the default set".
                    allowedTools,
                  };
                }
                // AR-D1: a workflow child names its catalogue type without a registration; the
                // per-agent action ceiling still applies to it (the policy was resolved above).
                if (agentPolicy) {
                  executorInput = { ...executorInput, actionCeiling: agentPolicy.actionsPerRun };
                }
                // The workflow child's reserved marker is written by the internal adapter (never by
                // the HTTP route): it is the trusted agent type/allowlist for an unregistered child.
                if (workflowMarker) {
                  if (Array.isArray(workflowMarker.allowedTools)) {
                    executorInput = {
                      ...executorInput,
                      allowedTools: workflowMarker.allowedTools.filter(
                        (tool): tool is string => typeof tool === "string",
                      ),
                    };
                  }
                  if (agentType) {
                    // The child has no registration row; the catalogue type is its slug/identity
                    // for the tool context and collab/audit fallbacks.
                    executorInput = { ...executorInput, agentType, agentSlug: agentType };
                  }
                }

                const result = await executor.execute(orgId, type, prompt, executorInput, {
                  onProgress: async (partialOutput) => {
                    // AR-F1: a long run renews its concurrency lease as it progresses; a stalled
                    // process is reclaimed by the TTL instead of holding a tenant slot forever.
                    if (lease) void lease.renew();
                    entity.setProgressOutput(partialOutput);
                    const saved = await storage.updateRunning(orgId, taskId, {
                      output: entity.output,
                    });
                    if (!saved) {
                      throw new DomainError(
                        "Agent run is no longer active",
                        "AGENT_CANCELLED",
                        409,
                      );
                    }
                  },
                  isCancelled: async () => {
                    let current: AgentTaskDTO | null;
                    try {
                      current = await storage.findById(orgId, taskId);
                    } catch (cause) {
                      noteSwallowed("agent.worker#cancel-check", cause);
                      return false;
                    }
                    return current?.status !== "running";
                  },
                  ...(draftSink ? { onDraft: draftSink } : {}),
                });
                span.setAttribute("agent.model", result.model);
                span.setAttribute("agent.tokens", result.tokens);
                entity.complete(result.output, result.model, result.tokens);
                const outcome = {
                  ...completionOutcome(entity.output ?? {}),
                  finishedAt: new Date().toISOString(),
                };
                entity.output = {
                  ...(entity.output ?? {}),
                  __agentOutcome: outcome,
                };
                // The run's spend outcome (SRV-EX-09): the ceiling stopped it, or the org crossed a threshold once this spend landed.
                let usageBudgetState: AgentTaskDTO["usageBudgetState"] | undefined;
                if (deps.budget) {
                  const policy = await deps.budget.policy(orgId);
                  const stopReason = (result.output as { stoppedReason?: unknown }).stoppedReason;
                  const stopped = stopReason === "token_ceiling" || stopReason === "action_ceiling";
                  const spend = await storage.sumTokensSince(orgId, periodStart(new Date()));
                  usageBudgetState = stopped ? "stopped" : budgetStateFor(spend, policy);
                }
                const saved = await storage.updateRunning(orgId, taskId, {
                  status: "completed",
                  output: entity.output,
                  model: entity.model,
                  tokens: entity.tokens,
                  ...(usageBudgetState ? { usageBudgetState } : {}),
                });
                if (!saved) {
                  span.setAttribute("agent.skipped_status", "not-running");
                  return;
                }
                recordAgentRunSpend({ orgId, tokens: result.tokens });
                flushEvents(entity);
                await notifyTaskTerminal(deps, {
                  orgId,
                  taskId,
                  status: "completed",
                  at: saved.updatedAt,
                  outcome,
                });
                if (deps.onTaskCompleted) {
                  await deps.onTaskCompleted({
                    orgId,
                    taskId,
                    type,
                    prompt,
                    input,
                    output: result.output,
                    model: result.model,
                    tokens: result.tokens,
                  });
                }
              } catch (err) {
                span.recordException(err as Error);
                span.setStatus({ code: SpanStatusCode.ERROR });
                const rawMessage = err instanceof Error ? err.message : String(err);
                const traceId = span.spanContext().traceId;

                // P1-3: a run parked for a human decision is not a failed run. The executor called
                // `parkForApproval` before throwing, so the row is `awaiting_approval`; overwriting it with `failed`
                // is what made park → approve → resume impossible.
                let current: AgentTaskDTO | null = null;
                try {
                  current = await storage.findById(orgId, taskId);
                } catch (cause) {
                  noteSwallowed("agent.worker#catch-status-read", cause);
                }
                if (current?.status === "awaiting_approval") {
                  span.setAttribute("agent.parked", true);
                  return;
                }
                if (current && current.status !== "running") {
                  // Cancelled/timed out (or otherwise terminal) while the executor was running: the
                  // winner owns the outcome; this worker must not overwrite it with `failed`.
                  span.setAttribute("agent.skipped_status", current.status);
                  return;
                }

                const phase = inferAgentFailurePhase(entity.output, rawMessage);
                const failureStopCause =
                  err instanceof DomainError && typeof err.details?.stopCause === "string"
                    ? err.details.stopCause
                    : null;
                entity.output = mergeOrchestrateProgress(entity.output ?? {}, {
                  summary: `Failed during ${phase}`,
                  steps: [],
                  artifacts: [],
                  stoppedReason: "error",
                  diagnostics: {
                    phase,
                    rawError: rawMessage,
                    traceId,
                    executor: executorLabel,
                    ...(failureStopCause ? { stopCause: failureStopCause } : {}),
                    queue: BULLMQ_QUEUES.AGENT,
                  },
                });
                console.error(`[agent-worker] task ${taskId} failed during ${phase}`, {
                  traceId,
                  error: rawMessage,
                });
                const humanized = humanizeAgentTaskErrorFromUnknown(err);
                const outcome = {
                  ...failureOutcome(err, humanized),
                  finishedAt: new Date().toISOString(),
                };
                entity.output = {
                  ...(entity.output ?? {}),
                  __agentOutcome: outcome,
                };
                entity.fail(humanized);
                const saved = await storage.updateRunning(orgId, taskId, {
                  status: "failed",
                  error: entity.error,
                  output: entity.output,
                });
                if (!saved) {
                  span.setAttribute("agent.skipped_status", "not-running");
                  return;
                }
                flushEvents(entity);
                await notifyTaskTerminal(deps, {
                  orgId,
                  taskId,
                  status: "failed",
                  error: entity.error,
                  at: saved.updatedAt,
                  outcome,
                });
              }
            } finally {
              if (lease) await lease.release();
            }
          } finally {
            span.end();
          }
        }),
      );
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("AGENT_WORKER_CONCURRENCY", 4),
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 100 },
    },
  );

  registerBullmqWorker(worker);

  return worker;
}
