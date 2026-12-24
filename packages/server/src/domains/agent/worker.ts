import type { WriteAudit } from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import { DelayedError, Worker } from "bullmq";
import { DomainError } from "../../kernel/errors/domain-error";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { registerBullmqWorker } from "../../kernel/runtime/bullmq-workers";
import { recordAgentRunSpend } from "../../kernel/runtime/metrics";
import { getRedisConnection } from "../../kernel/runtime/redis";
import {
  noteRuntimeBackoff,
  type RuntimeLease,
  type TenantRuntimeLimiter,
} from "../../kernel/runtime/redis-limiter";
import { flushEvents } from "../../platform/aggregate-root";
import { noteSwallowed } from "../../platform/swallowed";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import { LLM_CHANNELS, type LlmRunSelection, type ModelReference, runTokenCeilingOf } from "../llm";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import { inferAgentFailurePhase } from "./agent-failure-phase";
import { humanizeAgentTaskErrorFromUnknown } from "./agent-task-error";
import type { AgentDraftProposal } from "./draft/ports";
import type { AgentDraftService } from "./draft/service";
import { AgentTask } from "./entity";
import type { AgentRunStop } from "./kill-switch/ports";
import type { AgentRunLlm } from "./llm-runtime";
import { mergeOrchestrateProgress } from "./orchestrate-progress";
import type { AgentTaskDTO, AgentTaskOutcome, AgentTaskStorage } from "./ports";
import type { AgentJobData } from "./queue";
import { isNonLlmAgentTaskType, runtimeLimitsFromSelection } from "./run-limits";
import { resolveRunAllowedTools } from "./run-tools";
import type { AgentKillSwitchGuard } from "./service";
import type { ResolvedAgentPolicy } from "./spend";
import { requireAgentTask } from "./task-guards";
import type { AgentExecutor } from "./tools";

export interface AgentWorkerDeps extends AgentWorkerHooks {
  registryStorage?: AgentRegistryStorage;
  /** The per-agent action ceiling (F4 D5); the old token/rate budget authority was deleted. */
  budget?: {
    /** F4 D5: the effective action ceiling for one catalogue type, resolved once at run start. */
    policyForAgentType?(orgId: string, agentType: string): Promise<ResolvedAgentPolicy | null>;
  };
  /**
   * F2: required, not optional. A worker without the stop check is a worker that runs what the tenant stopped;
   * the composition root always passes it, and `startAgentWorker` refuses to start without it at the type level.
   */
  killSwitch: AgentKillSwitchGuard;
  /** F1: required for the same reason — without it the generation tools refuse to propose anything. */
  drafts: Pick<AgentDraftService, "create">;
  /**
   * AR-F1/LLM RFC: the shared runtime limiter. The worker acquires the org/user/credential
   * concurrency leases + rate tokens (limits resolved from the `llm` run selection) before claiming
   * the task; the leases are released in `finally` on every exit.
   */
  runtime?: Pick<TenantRuntimeLimiter, "acquire">;
  /**
   * LLM RFC: admission preflight before claim. Resolves the run selection and enforces
   * org/user/key monthly caps + the effective allowlist; a refusal marks the run failed with the
   * typed reason and never calls a provider.
   */
  llm?: AgentRunLlm;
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
    if (err.code === "LLM_LIMIT_EXCEEDED") {
      return outcome("budget_exhausted");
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

/** The structured model reference pinned on a task input by the run path (LLM RFC §6.4). */
function readPinnedModel(input: Record<string, unknown>): ModelReference | null {
  const value = input.model;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.providerId !== "string" ||
    !record.providerId.trim() ||
    typeof record.modelId !== "string" ||
    !record.modelId.trim()
  ) {
    return null;
  }
  return { providerId: record.providerId.trim(), modelId: record.modelId.trim() };
}

function pinnedCredentialId(input: Record<string, unknown>): string | null {
  const value = input.credentialId;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The acting human for user/member policy scope, derived from the task row: the human starter, the
 * workflow parent's actor user (written as `onBehalfOf` by the agent-step adapter), or the
 * registered agent's owner for an agent-identity start.
 */
export function starterUserIdOf(
  row: Pick<AgentTaskDTO, "createdBy" | "input">,
  registeredAgent: { ownerUserId: string } | null,
): string | null {
  if (row.createdBy?.actorType === "human" && row.createdBy.actorId) return row.createdBy.actorId;
  const fromInput = row.input?.onBehalfOf;
  if (typeof fromInput === "string" && fromInput.trim()) return fromInput.trim();
  return registeredAgent?.ownerUserId ?? null;
}

/**
 * The run-start action ceiling (F4 §5.4, enforcement point 2), extracted so it is testable without
 * Redis. Only `actionsPerRun` remains in `agent`; tokens/rate/concurrency are enforced by the `llm`
 * admission and the Redis limiter.
 */
export async function resolveRunStartPolicy(input: {
  budget?: AgentWorkerDeps["budget"];
  orgId: string;
  agentType: string | null;
}): Promise<ResolvedAgentPolicy | null> {
  const { budget, orgId, agentType } = input;
  if (!agentType || !budget?.policyForAgentType) return null;
  return budget.policyForAgentType(orgId, agentType);
}

/**
 * Fail a run that is refused before it is claimed (LLM admission: limit exhausted, no eligible
 * credential, model outside the allowlist, revoked/disabled credential). The refusal is terminal
 * and written on the run itself, exactly like a kill-switch stop; no provider call happens.
 */
export async function failRunBeforeClaim(input: {
  storage: Pick<AgentTaskStorage, "failActive">;
  orgId: string;
  taskId: string;
  err: unknown;
}): Promise<{ written: boolean; message: string; outcome: AgentTaskOutcome }> {
  const message = humanizeAgentTaskErrorFromUnknown(input.err);
  const outcome: AgentTaskOutcome = {
    ...failureOutcome(input.err, message),
    finishedAt: new Date().toISOString(),
  };
  const limitExceeded = input.err instanceof DomainError && input.err.code === "LLM_LIMIT_EXCEEDED";
  let saved: AgentTaskDTO | null = null;
  try {
    saved = await input.storage.failActive(input.orgId, input.taskId, {
      status: "failed",
      error: message,
      output: { __agentOutcome: outcome },
      ...(limitExceeded ? { usageBudgetState: "blocked" } : {}),
    });
  } catch (writeCause) {
    noteSwallowed("agent.worker#preflight-fail-write", writeCause);
  }
  if (saved) {
    // Same event stream as a normal terminal failure: the row is already `failed`, and flushEvents
    // publishes `task.failed` so notification/trace projections see the preflight refusal.
    const entity = AgentTask.fromDTO(saved);
    entity.fail(message);
    flushEvents(entity);
  }
  return { written: Boolean(saved), message, outcome };
}

/**
 * Attribution attached by the executor to a failed run (the winning/last provider attempt, not the
 * creation-time selection). A failure before any attempt carries none and the selected row values
 * stay. Shape-checked because it crosses a DomainError detail boundary.
 */
function failedAttributionOf(err: unknown): {
  providerId: string | null;
  credentialId: string | null;
  funding: AgentTaskDTO["funding"];
  model?: string;
} | null {
  if (!(err instanceof DomainError)) return null;
  const raw = err.details?.attribution;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const providerId = typeof record.providerId === "string" ? record.providerId : null;
  const credentialId = typeof record.credentialId === "string" ? record.credentialId : null;
  const funding =
    record.funding === "platform" || record.funding === "tenant" ? record.funding : null;
  const model = typeof record.model === "string" && record.model ? record.model : undefined;
  if (!providerId && !credentialId && !funding && model === undefined) return null;
  return { providerId, credentialId, funding, ...(model ? { model } : {}) };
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

            // LLM RFC §6.3–6.4: resolve the run selection and enforce org/user/key monthly
            // admission **before** claiming or calling any provider. A refusal is terminal and
            // written on the run row; it never reaches the limiter or the executor, so no provider
            // call happens when the model/credential is not eligible or a cap is exhausted.
            // Non-LLM task types (`analyze_analytics`) skip selection, admission and the LLM
            // limiter: they make no model call and must run even with no credential/cap available.
            const nonLlmTask = isNonLlmAgentTaskType(initial.type);
            const starterUserId = starterUserIdOf(initial, registeredAgent);
            const requestedModel =
              readPinnedModel(initial.input ?? {}) ??
              (initial.providerId && initial.model
                ? { providerId: initial.providerId, modelId: initial.model }
                : null);
            // Only an explicit BYOK credential is pinned as `requestedCredentialId` (→ no candidate
            // fallback). A stored default credential stays a default in both preflight and the
            // executor, so the two cannot disagree about fallback (review round 1 P2-8).
            const requestedCredentialId = pinnedCredentialId(initial.input ?? {});
            let selection: LlmRunSelection | null = null;
            if (deps.llm && !nonLlmTask) {
              try {
                selection = await deps.llm.assertRunAdmission({
                  orgId,
                  userId: starterUserId,
                  agentType,
                  channel: LLM_CHANNELS.worker,
                  model: requestedModel,
                  credentialId: requestedCredentialId,
                });
              } catch (err) {
                const failed = await failRunBeforeClaim({ storage, orgId, taskId, err });
                if (failed.written) {
                  span.setAttribute(
                    "agent.preflight_blocked",
                    err instanceof DomainError ? err.code : "llm_refused",
                  );
                  await notifyTaskTerminal(deps, {
                    orgId,
                    taskId,
                    status: "failed",
                    error: failed.message,
                    outcome: failed.outcome,
                  });
                }
                return;
              }
            }

            // AR-F1: acquire the shared org/user/credential concurrency leases + rate tokens
            // **before** claiming. A denied job is delayed with bounded backoff and never claims
            // the task; the lease is released in `finally` on every exit below.
            let lease: RuntimeLease | null = null;
            if (deps.runtime && !nonLlmTask) {
              const acquired = await deps.runtime.acquire({
                orgId,
                agentType,
                channel: "worker",
                scope: "agent_worker",
                ...(starterUserId ? { userId: starterUserId } : {}),
                ...(selection
                  ? {
                      credentialId: selection.defaultCredentialId,
                      limits: runtimeLimitsFromSelection(selection),
                    }
                  : {}),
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

              // F4 §5.4, enforcement point 2: resolve this agent type's action ceiling once at
              // run start and hand it to the executor. Token/rate/concurrency caps were enforced by
              // the `llm` admission + limiter above; only `actionsPerRun` remains an agent policy.
              const agentPolicy = await resolveRunStartPolicy({
                ...(deps.budget ? { budget: deps.budget } : {}),
                orgId,
                agentType,
              });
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
                // Pin the selection admitted at run start on the executor input: the legacy direct
                // generation executors and tool-called generation resolve under the same model/
                // credential/funding/channel scope as preflight (review round 1 P1-4).
                if (selection) {
                  executorInput = {
                    ...executorInput,
                    model: selection.model,
                    funding: selection.funding,
                    runTokensLimit: runTokenCeilingOf(selection.limits),
                  };
                  if (selection.explicitCredentialId) {
                    executorInput.credentialId = selection.explicitCredentialId;
                  } else {
                    delete executorInput.credentialId;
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
                // The run ceiling stopped it (the old org-budget projection was deleted with the old
                // limit authority; llm usage is the ledger of record).
                const stopReason = (result.output as { stoppedReason?: unknown }).stoppedReason;
                const stopped = stopReason === "token_ceiling" || stopReason === "action_ceiling";
                const usageBudgetState: AgentTaskDTO["usageBudgetState"] | undefined = stopped
                  ? "stopped"
                  : undefined;
                // Attribution (RFC §6.4): the winning attempt's provider/credential/funding replaces
                // the creation-time selection on the task row. Executors that never called a model
                // (legacy) report none and the selected values stay.
                const attribution = {
                  ...(result.providerId !== undefined ? { providerId: result.providerId } : {}),
                  ...(result.credentialId !== undefined
                    ? { credentialId: result.credentialId }
                    : {}),
                  ...(result.funding !== undefined ? { funding: result.funding } : {}),
                };
                const saved = await storage.updateRunning(orgId, taskId, {
                  status: "completed",
                  output: entity.output,
                  model: entity.model,
                  tokens: entity.tokens,
                  ...attribution,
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
                const failedAttribution = failedAttributionOf(err);
                const saved = await storage.updateRunning(orgId, taskId, {
                  status: "failed",
                  error: entity.error,
                  output: entity.output,
                  // A mid-run budget/token stop is recorded the same way as a completion stop
                  // (review round 1 P2-9: consistent `usageBudgetState` for mid-run budget stops).
                  ...(outcome.code === "budget_exhausted" ? { usageBudgetState: "stopped" } : {}),
                  // Failure path records the winning/last attempt's attribution, not the
                  // creation-time selection (review round 1 P2-10).
                  ...(failedAttribution
                    ? {
                        providerId: failedAttribution.providerId,
                        credentialId: failedAttribution.credentialId,
                        funding: failedAttribution.funding,
                        ...(failedAttribution.model ? { model: failedAttribution.model } : {}),
                      }
                    : {}),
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
