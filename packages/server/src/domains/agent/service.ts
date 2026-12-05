import { DEFAULT_RETRY_POLICY, SINGLE_ATTEMPT_POLICY, toBullmqRetry } from "@noname/retry";
import { ServiceUnavailableError, ValidationError } from "../../kernel/errors/domain-error";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import { flushEvents } from "../../platform/aggregate-root";
import { noteSwallowed } from "../../platform/swallowed";
import { taskAuditRecord } from "../../platform/task-audit";
import { AgentTask } from "./entity";
import type { AgentRunStop } from "./kill-switch/ports";
import { agentPausedError } from "./kill-switch/service";
import type { AgentService, AgentTaskStorage } from "./ports";
import { getAgentQueue } from "./queue";
import { type AgentBudgetPolicy, budgetStateFor, periodStart } from "./spend";
import { requireAgentTask, requireCompletedTask } from "./task-guards";

export interface AgentBudgetDeps {
  /** The tenant's policy, or the platform defaults when it has none. */
  policy(orgId: string): Promise<AgentBudgetPolicy>;
  /** Emit the warn notice for this period exactly once. */
  warn(orgId: string, state: { spend: number; policy: AgentBudgetPolicy }): Promise<void>;
}

/** The pre-run half of F2: asked before anything is written or queued. */
export interface AgentKillSwitchGuard {
  check(orgId: string, agentId: string | null): Promise<AgentRunStop | null>;
  auditBlocked(input: {
    orgId: string;
    stop: AgentRunStop;
    taskId?: string | null;
    phase: "enqueue" | "start";
  }): Promise<void>;
}

export function createAgentService(
  storage: AgentTaskStorage,
  budget?: AgentBudgetDeps,
  now: () => Date = () => new Date(),
  killSwitch?: AgentKillSwitchGuard,
): AgentService {
  return {
    async create(orgId, input, audit) {
      const registeredAgentId = input.registeredAgentId ?? null;

      // F2: a stopped tenant or agent produces no row and no queue item. The check is before the budget so a
      // stopped tenant is never told its budget is the reason.
      if (killSwitch) {
        let stop: AgentRunStop | null;
        try {
          stop = await killSwitch.check(orgId, registeredAgentId);
        } catch (cause) {
          // Fail closed: an unreadable switch is not permission to run. The audit attempt is best-effort, because
          // the same storage failure that broke the read may break the write.
          try {
            await killSwitch.auditBlocked({
              orgId,
              stop: {
                scope: "tenant",
                agentId: null,
                reason: "the kill-switch state could not be read",
              },
              phase: "enqueue",
            });
          } catch (auditCause) {
            noteSwallowed("agent.service#kill-switch-audit", auditCause);
          }
          throw new ServiceUnavailableError(
            "Agent run refused: the kill-switch state could not be read (fail closed)",
            { cause: cause instanceof Error ? cause.message : String(cause) },
          );
        }
        if (stop) {
          try {
            await killSwitch.auditBlocked({ orgId, stop, phase: "enqueue" });
          } catch (auditCause) {
            // The refusal is the security decision; a failed audit row must not turn it into a run.
            noteSwallowed("agent.service#kill-switch-blocked-audit", auditCause);
          }
          throw agentPausedError(stop);
        }
      }

      // SRV-EX-09: a new run is refused once the org has spent its budget for the period, and the warn threshold fires once per period rather than per run.
      if (budget) {
        const policy = await budget.policy(orgId);
        const since = periodStart(now());
        const spend = await storage.sumTokensSince(orgId, since);
        const state = budgetStateFor(spend, policy);
        if (state === "blocked") {
          throw new ValidationError(
            "budget",
            `The agent budget for this period is exhausted (${spend} of ${policy.monthlyBudget} tokens used); new runs are refused until it resets`,
          );
        }
        if (state === "warned") await budget.warn(orgId, { spend, policy });
      }

      const entity = AgentTask.create(
        orgId,
        input.type,
        input.prompt,
        input.input || {},
        audit,
        registeredAgentId,
      );
      const dto = entity.toDTO();
      const saved = await storage.create(orgId, {
        ...dto,
        registeredAgentId,
        createdBy: audit ? taskAuditRecord(audit, dto.createdAt) : null,
        approvedBy: null,
        rejectedBy: null,
      });
      flushEvents(entity);

      const queue = getAgentQueue();
      await queue.add(
        entity.type,
        {
          taskId: entity.id,
          orgId,
          type: entity.type,
          prompt: entity.prompt,
          input: entity.input,
          ...injectTraceCarrier(),
        },
        {
          // An orchestrate call already has an answer; retrying it risks a duplicate generation, so it is single-attempt by policy.
          ...toBullmqRetry(
            entity.type === "orchestrate" ? SINGLE_ATTEMPT_POLICY : DEFAULT_RETRY_POLICY,
          ),
        },
      );

      return saved;
    },

    async list(orgId, filters) {
      return storage.list(orgId, filters);
    },

    get: (orgId, id) => requireAgentTask(storage, orgId, id),

    async approve(orgId, id, audit) {
      const task = await requireCompletedTask(storage, orgId, id);
      const entity = AgentTask.fromDTO(task);
      entity.approve(audit);
      const approvedBy = audit ? taskAuditRecord(audit) : null;
      const saved = await storage.update(orgId, id, {
        status: "approved",
        approvedBy,
        rejectedBy: null,
      });
      flushEvents(entity);
      return saved;
    },

    async reject(orgId, id, audit) {
      const task = await requireCompletedTask(storage, orgId, id);
      const entity = AgentTask.fromDTO(task);
      entity.reject(audit);
      const rejectedBy = audit ? taskAuditRecord(audit) : null;
      const saved = await storage.update(orgId, id, {
        status: "rejected",
        rejectedBy,
        approvedBy: null,
      });
      flushEvents(entity);
      return saved;
    },
  };
}
