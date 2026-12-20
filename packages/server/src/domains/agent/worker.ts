import type { WriteAudit } from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import { BULLMQ_QUEUES } from "../../kernel/runtime/bullmq-queues";
import { registerBullmqWorker } from "../../kernel/runtime/bullmq-workers";
import { getRedisConnection } from "../../kernel/runtime/redis";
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
import type { AgentTaskStorage } from "./ports";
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
import { persistAgentTask } from "./task-lifecycle";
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

/**
 * The run-start half of F2: refuse before the task becomes `running`.
 *
 * Extracted from the BullMQ callback so the decision is testable without a Redis connection. An unreadable switch
 * is fail-closed **and terminal**: the run is marked failed with the reason instead of being retried, because an
 * orchestrate job is single-attempt and a pending row would otherwise never run again.
 */
export async function stopRunIfSwitched(input: {
  storage: Pick<AgentTaskStorage, "update">;
  killSwitch: AgentKillSwitchGuard;
  orgId: string;
  taskId: string;
  registeredAgentId: string | null;
}): Promise<AgentRunStop | null> {
  const { storage, killSwitch, orgId, taskId, registeredAgentId } = input;
  let stop: AgentRunStop | null;
  try {
    stop = await killSwitch.check(orgId, registeredAgentId);
  } catch (err) {
    const reason = "the kill-switch state could not be read";
    try {
      // Fail closed and finite: record the refusal on the run, then stop. Nothing will retry this row.
      await storage.update(orgId, taskId, {
        status: "failed",
        error: `Agent run not started: ${reason} (fail closed)`,
        killSwitch: null,
      });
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
    };
  }
  if (!stop) return null;

  await storage.update(orgId, taskId, {
    status: "failed",
    error: `Stopped by the ${stop.scope} kill switch${stop.reason ? `: ${stop.reason}` : ""}`,
    killSwitch: stop.scope,
  });
  try {
    await killSwitch.auditBlocked({ orgId, stop, taskId, phase: "start" });
  } catch (auditCause) {
    noteSwallowed("agent.worker#kill-switch-blocked-audit", auditCause);
  }
  return stop;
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
    async (job) => {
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

            const row = await requireAgentTask(storage, orgId, taskId);

            // AR-D1: an agent child has one job per attempt. A duplicate job (a re-enqueue after a
            // crash before the first tick, or a stale retry) must not run a task that is already
            // running/completed/failed/awaiting_approval.
            if (row.status !== "pending") {
              span.setAttribute("agent.skipped_status", row.status);
              return;
            }

            // F2: the switch may have been flipped between enqueue and this claim. Refuse before `running` so the
            // run state records a stop, not an execution that started and then failed.
            const stop = await stopRunIfSwitched({
              storage,
              killSwitch: deps.killSwitch,
              orgId,
              taskId,
              registeredAgentId: row.registeredAgentId,
            });
            if (stop) {
              span.setAttribute("agent.kill_switch", stop.scope);
              await notifyTaskTerminal(deps, {
                orgId,
                taskId,
                status: "failed",
                error: `Stopped by the ${stop.scope} kill switch${stop.reason ? `: ${stop.reason}` : ""}`,
                killSwitch: stop.scope,
              });
              return;
            }

            // The registered agent is loaded once: the executor needs its identity, the catalogue constrains its
            // tools, and a draft records its type.
            const registeredAgent = row.registeredAgentId
              ? ((await deps.registryStorage?.findById(orgId, row.registeredAgentId)) ?? null)
              : null;
            const catalogue = registeredAgent
              ? agentCatalogueEntry(registeredAgent.agentType ?? registeredAgent.slug)
              : null;
            const inputAgentType =
              typeof input?.agentType === "string" ? input.agentType.trim() : "";
            // A workflow child names a catalogue type without a registration; the worker resolves
            // the same catalogue entry the registry path uses, so its draft sink can record the type.
            const agentType =
              catalogue?.type ??
              (inputAgentType ? (agentCatalogueEntry(inputAgentType)?.type ?? null) : null);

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
            await persistAgentTask(storage, orgId, entity);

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
              await persistAgentTask(storage, orgId, entity);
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

            try {
              let executorInput: Record<string, unknown> = { ...input, taskId };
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

              const result = await executor.execute(orgId, type, prompt, executorInput, {
                onProgress: async (partialOutput) => {
                  entity.setProgressOutput(partialOutput);
                  await persistAgentTask(storage, orgId, entity);
                },
                ...(draftSink ? { onDraft: draftSink } : {}),
              });
              span.setAttribute("agent.model", result.model);
              span.setAttribute("agent.tokens", result.tokens);
              entity.complete(result.output, result.model, result.tokens);
              // The run's spend outcome (SRV-EX-09): the ceiling stopped it, or the org crossed a threshold once this spend landed.
              if (deps.budget) {
                const policy = await deps.budget.policy(orgId);
                const stopReason = (result.output as { stoppedReason?: unknown }).stoppedReason;
                const stopped = stopReason === "token_ceiling" || stopReason === "action_ceiling";
                const spend = await storage.sumTokensSince(orgId, periodStart(new Date()));
                await storage.update(orgId, taskId, {
                  usageBudgetState: stopped ? "stopped" : budgetStateFor(spend, policy),
                });
              }
              await persistAgentTask(storage, orgId, entity);
              await notifyTaskTerminal(deps, { orgId, taskId, status: "completed" });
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
              const parked = await requireAgentTask(storage, orgId, taskId).catch(() => null);
              if (parked?.status === "awaiting_approval") {
                span.setAttribute("agent.parked", true);
                return;
              }

              const phase = inferAgentFailurePhase(entity.output, rawMessage);
              entity.output = mergeOrchestrateProgress(entity.output ?? {}, {
                summary: `Failed during ${phase}`,
                steps: [],
                artifacts: [],
                stoppedReason: "error",
                diagnostics: {
                  phase,
                  rawError: rawMessage,
                  traceId,
                  executor: "mastra",
                  queue: BULLMQ_QUEUES.AGENT,
                },
              });
              console.error(`[agent-worker] task ${taskId} failed during ${phase}`, {
                traceId,
                error: rawMessage,
              });
              entity.fail(humanizeAgentTaskErrorFromUnknown(err));
              await persistAgentTask(storage, orgId, entity);
              await notifyTaskTerminal(deps, {
                orgId,
                taskId,
                status: "failed",
                error: entity.error,
              });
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
