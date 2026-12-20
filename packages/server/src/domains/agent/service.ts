import {
  DomainError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import type { RuntimeRateCheck } from "../../kernel/runtime/redis-limiter";
import { flushEvents } from "../../platform/aggregate-root";
import { noteSwallowed } from "../../platform/swallowed";
import { taskAuditRecord } from "../../platform/task-audit";
import type { HandlerRunTree } from "../run-tree/handler";
import { parseActorGrant } from "./actor-grant";
import { AgentTask } from "./entity";
import type { AgentRunStop } from "./kill-switch/ports";
import { agentPausedError } from "./kill-switch/service";
import {
  AGENT_TASKS_CURSOR_KIND,
  agentCursorCodec,
  agentTasksFingerprint,
  assertAgentListCursorPosition,
} from "./pagination";
import type { AgentService, AgentTaskStorage } from "./ports";
import { enqueueAgentTask } from "./queue";
import {
  type AgentBudgetPolicy,
  budgetStateFor,
  periodStart,
  type ResolvedAgentPolicy,
} from "./spend";
import { requireAgentTask, requireCompletedTask } from "./task-guards";

export interface AgentBudgetDeps {
  /** The tenant's policy, or the platform defaults when it has none. */
  policy(orgId: string): Promise<AgentBudgetPolicy>;
  /** Emit the warn notice for this period exactly once. */
  warn(orgId: string, state: { spend: number; policy: AgentBudgetPolicy }): Promise<void>;
  /**
   * F4 D5: the effective policy for one catalogue type — its stored overrides over the tenant's org policy.
   *
   * Optional in the type, always wired by the composition (which owns `tenantSettings` and the registry). Absent, the
   * org policy is the only ceiling, which is exactly the pre-F4 behaviour.
   */
  policyForAgentType?(orgId: string, agentType: string): Promise<ResolvedAgentPolicy | null>;
  /**
   * The catalogue type a run would execute as (the registration's `agent_type`, else its slug resolved through the
   * catalogue). Null for an untyped/legacy agent — those keep the org policy only.
   */
  agentTypeOf?(orgId: string, registeredAgentId: string | null): Promise<string | null>;
  /**
   * AR-F1: read-only admission check against the shared Redis limiter. The worker's acquire is the
   * authoritative consumption; this keeps the pre-enqueue 429 signal without double-counting a run.
   */
  runtime?: {
    checkRate(input: {
      orgId: string;
      agentType?: string | null;
      channel?: string | null;
      provider?: string | null;
      scope: string;
    }): Promise<RuntimeRateCheck>;
  };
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

/**
 * AR-B1 run wiring for agent tasks.
 *
 * `agentTypeOf` resolves the catalogue type of the registered agent for the run-tree identity and
 * the per-agent-type budget policy. It is a dedicated dependency rather than a field on the
 * optional budget guard, so run identity does not disappear when evidence/audit sinks are absent.
 */
export interface AgentRunDeps {
  runTree?: HandlerRunTree;
  agentTypeOf?: (orgId: string, registeredAgentId: string | null) => Promise<string | null>;
  /**
   * AR-B2: the agent's resolved tool allowlist (`resolveRunAllowedTools`: registration ∩
   * catalogue). The run-tree authority narrows the internal capability snapshot to it, so a
   * registration that removes a tool also removes its capability from the run's ceiling.
   */
  runToolsOf?: (
    orgId: string,
    registeredAgentId: string | null,
  ) => Promise<readonly string[] | null>;
}

export function createAgentService(
  storage: AgentTaskStorage,
  budget?: AgentBudgetDeps,
  now: () => Date = () => new Date(),
  killSwitch?: AgentKillSwitchGuard,
  /** Shared opaque cursor codec; absent, the lazy env-configured codec is resolved when a cursor is emitted. */
  cursorCodec?: CursorCodec,
  /**
   * AR-B1: the shared run-tree writer and catalogue-type resolver. Composition wires the real
   * capability authority + policy budget; absent keeps unit-test/legacy behaviour.
   */
  runDeps?: AgentRunDeps,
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

      const resolveAgentType = runDeps?.agentTypeOf ?? budget?.agentTypeOf;
      const agentType =
        input.agentType?.trim() ||
        (resolveAgentType ? await resolveAgentType(orgId, registeredAgentId) : null);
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

        // F4 §5.4, enforcement point 1: the per-agent cap. Two separate refusals — a rate (burst) and a budget
        // (period) — because they need different operator reactions: wait a minute, or raise a budget.
        if (agentType) {
          const agentPolicy = budget.policyForAgentType
            ? await budget.policyForAgentType(orgId, agentType)
            : null;
          if (agentPolicy) {
            const agentSpend = await storage.sumTokensSinceForAgentType(orgId, since, agentType);
            if (agentSpend >= agentPolicy.monthlyBudget) {
              throw new ValidationError(
                "budget",
                `The ${agentType} agent's budget for this period is exhausted (${agentSpend} of ${agentPolicy.monthlyBudget} tokens used); new ${agentType} runs are refused until it resets`,
              );
            }
          }
        }

        // AR-F1, enforcement point 1 (admission signal): the shared limiter owns rate/concurrency;
        // this check consumes nothing, because the worker's acquire is the single consumption.
        if (budget.runtime) {
          const verdict = await budget.runtime.checkRate({
            orgId,
            agentType,
            channel: "worker",
            scope: "agent_enqueue",
          });
          if (!verdict.ok) {
            if (verdict.reason === "unavailable") {
              throw new ServiceUnavailableError(
                "Agent run admission is unavailable: the shared runtime limiter is unreachable (fail closed)",
              );
            }
            throw new DomainError(
              `The tenant's agent run rate limit is exhausted; retry after ${Math.ceil(verdict.retryAfterMs / 1000)}s`,
              "AGENT_RATE_LIMITED",
              429,
              {
                ...(agentType ? { agentType } : {}),
                retryAfterMs: verdict.retryAfterMs,
              },
            );
          }
        }
      }

      const entity = AgentTask.create(
        orgId,
        input.type,
        input.prompt,
        input.input || {},
        audit,
        registeredAgentId,
        input.id,
      );
      const dto = entity.toDTO();
      if (runDeps?.runTree && !input.runRefAlreadyCreated) {
        // Record the delegating user's real grant (the route writes `actorGrant`, never the body) and
        // the agent identity on the shared run tree before the task exists: a run-tree failure
        // refuses the creation instead of leaving a task that no authority-aware step will run.
        const grant = parseActorGrant(input.input?.actorGrant);
        const permissions = input.runPermissions
          ? [...input.runPermissions]
          : grant
            ? [...grant.permissions, ...(grant.verticalPermissions ?? [])]
            : [];
        const delegator = input.parentRunId
          ? (input.delegatorUserId ?? undefined)
          : audit?.actorType === "human"
            ? audit.actorId
            : (audit?.onBehalfOf ?? undefined);
        const allowedTools =
          input.allowedTools ??
          (runDeps.runToolsOf ? await runDeps.runToolsOf(orgId, registeredAgentId) : null);
        await runDeps.runTree.create({
          orgId,
          runId: entity.id,
          kind: "agent",
          parentRunId: input.parentRunId ?? null,
          actor: {
            ...(delegator ? { userId: delegator } : {}),
            agent: {
              kind: "internal",
              id: agentType ?? registeredAgentId ?? input.type,
            },
            channel: "internal",
          },
          permissions,
          agentType,
          registeredAgentId,
          ...(allowedTools !== null ? { allowedTools } : {}),
        });
      }
      const saved = await storage.create(orgId, {
        ...dto,
        registeredAgentId,
        createdBy: audit ? taskAuditRecord(audit, dto.createdAt) : null,
        approvedBy: null,
        rejectedBy: null,
      });
      flushEvents(entity);

      await enqueueAgentTask({
        id: entity.id,
        orgId,
        type: entity.type,
        prompt: entity.prompt,
        input: entity.input,
      });

      return saved;
    },

    async list(orgId, filters, pageRequest) {
      const position =
        pageRequest.position === null ? null : assertAgentListCursorPosition(pageRequest.position);
      const rows = await storage.list(orgId, filters, {
        limit: pageRequest.limit,
        position,
      });
      // The store returns at most `limit + 1`; only resolve cursor keys when a continuation exists.
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(rows, pageRequest.limit, (row) => [row.cursorCreatedAt, row.id] as const, {
              codec: cursorCodec ?? agentCursorCodec(),
              kind: AGENT_TASKS_CURSOR_KIND,
              fingerprint: agentTasksFingerprint({
                ...(filters.status ? { status: filters.status } : {}),
                ...(filters.type ? { type: filters.type } : {}),
                ...(filters.targetLayoutDocumentId
                  ? { targetLayoutDocumentId: filters.targetLayoutDocumentId }
                  : {}),
                ...(filters.ownerUserId ? { ownerUserId: filters.ownerUserId } : {}),
              }),
            });
      // Drop the internal exact sort key before any DTO leaves the domain.
      return {
        items: page.items.map(({ cursorCreatedAt: _cursor, ...task }) => task),
        nextCursor: page.nextCursor,
      };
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
