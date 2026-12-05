import type { WriteAudit } from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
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
import type { AgentKillSwitchGuard } from "./service";
import { type AgentBudgetPolicy, budgetStateFor, periodStart } from "./spend";
import { requireAgentTask } from "./task-guards";
import { persistAgentTask } from "./task-lifecycle";
import type { AgentExecutor } from "./tools";

export interface AgentWorkerDeps extends AgentWorkerHooks {
  registryStorage?: AgentRegistryStorage;
  /** The tenant's spend policy, for the run's budget outcome (SRV-EX-09). */
  budget?: { policy(orgId: string): Promise<AgentBudgetPolicy> };
  /** F2: the same pre-run gate the enqueue path uses, for a switch flipped while the job waited. */
  killSwitch?: AgentKillSwitchGuard;
  /** F1: where a generated change is recorded instead of being written live. */
  drafts?: Pick<AgentDraftService, "create">;
}

export interface AgentWorkerDeps extends AgentWorkerHooks {
  registryStorage?: AgentRegistryStorage;
  /** The tenant's spend policy, for the run's budget outcome (SRV-EX-09). */
  budget?: { policy(orgId: string): Promise<AgentBudgetPolicy> };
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

export interface AgentWorkerHooks {
  onTaskCompleted?: (ctx: AgentTaskCompletedContext) => Promise<void>;
}

const tracer = trace.getTracer("agent-worker");

/**
 * The run-start half of F2: refuse before the task becomes `running`.
 *
 * Extracted from the BullMQ callback so the decision is testable without a Redis connection: it reads the switch,
 * records a stopped run in the run state, audits it, and returns the stop. A switch that cannot be read throws (the
 * job retries; the run never starts).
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
    // Fail closed: an unreadable switch never lets the run start. The job is retried, which re-checks.
    try {
      await killSwitch.auditBlocked({
        orgId,
        stop: {
          scope: "tenant",
          agentId: null,
          reason: "the kill-switch state could not be read",
        },
        taskId,
        phase: "start",
      });
    } catch (auditCause) {
      noteSwallowed("agent.worker#kill-switch-audit", auditCause);
    }
    throw new ServiceUnavailableError(
      "Agent run not started: the kill-switch state could not be read (fail closed)",
      { cause: err instanceof Error ? err.message : String(err) },
    );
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

export function startAgentWorker(
  storage: AgentTaskStorage,
  executor: AgentExecutor,
  deps: AgentWorkerDeps = {},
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

            // F2: the switch may have been flipped between enqueue and this claim. Refuse before `running` so the
            // run state records a stop, not an execution that started and then failed.
            if (deps.killSwitch) {
              const stop = await stopRunIfSwitched({
                storage,
                killSwitch: deps.killSwitch,
                orgId,
                taskId,
                registeredAgentId: row.registeredAgentId,
              });
              if (stop) {
                span.setAttribute("agent.kill_switch", stop.scope);
                return;
              }
            }

            // The registered agent is loaded once: the executor needs its identity, and a draft needs its type.
            const registeredAgent =
              deps.registryStorage && row.registeredAgentId
                ? await deps.registryStorage.findById(orgId, row.registeredAgentId)
                : null;
            const agentType = registeredAgent
              ? (agentCatalogueEntry(registeredAgent.slug)?.type ?? null)
              : null;

            // F1: every generated change lands here as a draft. The sink is built from the task row so the draft
            // records the agent, the person it acted for, and the run — the same audit the write path carries.
            const drafts = deps.drafts;
            const draftSink = drafts
              ? async (proposal: AgentDraftProposal) => {
                  const audit: WriteAudit = {
                    actorType: row.registeredAgentId ? "agent" : "machine",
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
                executorInput = {
                  ...executorInput,
                  agentSlug: registeredAgent.slug,
                  agentLabel: registeredAgent.label,
                  onBehalfOf: delegatorUserId,
                  ...(registeredAgent.allowedTools.length > 0
                    ? { allowedTools: registeredAgent.allowedTools }
                    : {}),
                };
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
                const stopped =
                  (result.output as { stoppedReason?: unknown }).stoppedReason === "token_ceiling";
                const spend = await storage.sumTokensSince(orgId, periodStart(new Date()));
                await storage.update(orgId, taskId, {
                  usageBudgetState: stopped ? "stopped" : budgetStateFor(spend, policy),
                });
              }
              await persistAgentTask(storage, orgId, entity);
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
