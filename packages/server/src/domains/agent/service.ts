import { DomainError, ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import type { RuntimeRateCheck } from "../../kernel/runtime/redis-limiter";
import { flushEvents } from "../../platform/aggregate-root";
import { noteSwallowed } from "../../platform/swallowed";
import { taskAuditRecord } from "../../platform/task-audit";
import { LLM_CHANNELS, type LlmRunSelection } from "../llm";
import type { HandlerRunTree } from "../run-tree/handler";
import { parseActorGrant } from "./actor-grant";
import { AgentTask } from "./entity";
import type { AgentRunStop } from "./kill-switch/ports";
import { agentPausedError } from "./kill-switch/service";
import type { AgentRunLlm } from "./llm-runtime";
import {
  AGENT_TASKS_CURSOR_KIND,
  agentCursorCodec,
  agentTasksFingerprint,
  assertAgentListCursorPosition,
} from "./pagination";
import type { AgentService, AgentTaskStorage } from "./ports";
import { enqueueAgentTask } from "./queue";
import { isNonLlmAgentTaskType, runTreeTokenLimit, runtimeLimitsFromSelection } from "./run-limits";
import type { ResolvedAgentPolicy } from "./spend";
import { requireAgentTask, requireCompletedTask } from "./task-guards";

/**
 * The agent mechanics that remain in `agent`: the per-agent action ceiling (F4 D5) and the
 * pre-enqueue rate admission signal. Token/rate/concurrency/model limits are resolved by the `llm`
 * domain (the old `agentBudget`/`agentRuntimePolicy` authority was deleted with the LLM RFC).
 */
export interface AgentRunPolicyDeps {
  /** F4 D5: the effective action ceiling for one catalogue type (stored override or default). */
  policyForAgentType?(orgId: string, agentType: string): Promise<ResolvedAgentPolicy | null>;
  /**
   * The catalogue type a run would execute as (the registration's `agent_type`, else its slug resolved through the
   * catalogue). Null for an untyped/legacy agent.
   */
  agentTypeOf?(orgId: string, registeredAgentId: string | null): Promise<string | null>;
  /**
   * AR-F1/LLM RFC: read-only admission check against the shared Redis limiter. The worker's acquire
   * is the authoritative consumption; this keeps the pre-enqueue 429 signal without double-counting.
   * The limits come from the run's `llm` selection when available, else the limiter resolves the
   * org/channel effective limits from `llm` itself.
   */
  runtime?: {
    checkRate(input: {
      orgId: string;
      agentType?: string | null;
      channel?: string | null;
      provider?: string | null;
      userId?: string | null;
      credentialId?: string | null;
      limits?: ReturnType<typeof runtimeLimitsFromSelection>;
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
 * AR-B1 run wiring for agent tasks plus the LLM RFC run path.
 *
 * `agentTypeOf` resolves the catalogue type of the registered agent for the run-tree identity and
 * the per-agent action ceiling. `llm` resolves the run selection (model/credential/funding), enforces
 * org/user/key monthly admission and supplies the run-token ceiling; absent only in unit tests that
 * exercise the task mechanic without an LLM runtime.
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
  /** `llm` selection + admission port (single policy/limit authority). */
  llm?: AgentRunLlm;
}

export function createAgentService(
  storage: AgentTaskStorage,
  options: {
    policyDeps?: AgentRunPolicyDeps;
    killSwitch?: AgentKillSwitchGuard;
    /** Shared opaque cursor codec; absent, the lazy env-configured codec is resolved when a cursor is emitted. */
    cursorCodec?: CursorCodec;
    /**
     * AR-B1: the shared run-tree writer and catalogue-type resolver. Composition wires the real
     * capability authority + LLM-backed token ceiling; absent keeps unit-test/legacy behaviour.
     */
    runDeps?: AgentRunDeps;
  } = {},
): AgentService {
  const { policyDeps, killSwitch, cursorCodec, runDeps } = options;
  return {
    async create(orgId, input, audit) {
      const registeredAgentId = input.registeredAgentId ?? null;

      // F2: a stopped tenant or agent produces no row and no queue item. The check is before the
      // policy so a stopped tenant is never told its budget is the reason.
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

      const resolveAgentType = runDeps?.agentTypeOf ?? policyDeps?.agentTypeOf;
      const agentType =
        input.agentType?.trim() ||
        (resolveAgentType ? await resolveAgentType(orgId, registeredAgentId) : null);
      // The acting human the user/member policy applies to: the authenticated starter, a workflow
      // child's parent actor user, or a human audit actor. Null for an engine-started run.
      const starterUserId =
        input.starterUserId ??
        input.delegatorUserId ??
        (audit?.actorType === "human" ? audit.actorId : (audit?.onBehalfOf ?? null));

      // LLM RFC §6.1–6.4: resolve the run's model/credential/funding against the effective policy
      // and enforce org/user/key monthly admission BEFORE the run exists. A model outside the
      // allowlist, a revoked/disabled/expired credential, no eligible credential or an exhausted
      // cap throws a typed LlmError (400/409/429) and no row/queue item is created. A non-LLM task
      // type (`analyze_analytics`) makes no model call and skips selection/admission/limiter.
      const nonLlmTask = isNonLlmAgentTaskType(input.type);
      let selection: LlmRunSelection | null = null;
      if (runDeps?.llm && !nonLlmTask) {
        selection = await runDeps.llm.assertRunAdmission({
          orgId,
          userId: starterUserId,
          agentType,
          channel: LLM_CHANNELS.worker,
          model: input.requestedModel ?? null,
          credentialId: input.requestedCredentialId ?? null,
        });
      }

      // Pre-enqueue rate admission signal (read-only; the worker's acquire is the single consumption).
      if (policyDeps?.runtime && !nonLlmTask) {
        const verdict = await policyDeps.runtime.checkRate({
          orgId,
          agentType,
          channel: "worker",
          userId: starterUserId,
          credentialId: selection?.defaultCredentialId ?? null,
          ...(selection ? { limits: runtimeLimitsFromSelection(selection) } : {}),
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

      // Pinned run choice: the worker/executor re-resolves from `input.model` (and an explicit BYOK
      // `input.credentialId`) so a mid-run revoke/disable/allowlist change fails closed, while the
      // selected model and default route stay the ones this run was created with.
      const pinnedInput: Record<string, unknown> = { ...(input.input ?? {}) };
      if (selection) {
        pinnedInput.model = selection.model;
        if (selection.explicitCredentialId) {
          pinnedInput.credentialId = selection.explicitCredentialId;
        } else {
          delete pinnedInput.credentialId;
        }
      }
      const entity = AgentTask.create(
        orgId,
        input.type,
        input.prompt,
        pinnedInput,
        audit,
        registeredAgentId,
        input.id,
      );
      const dto = entity.toDTO();
      const attribution = selection
        ? {
            model: selection.model.modelId,
            providerId: selection.model.providerId,
            credentialId: selection.defaultCredentialId,
            funding: selection.funding,
          }
        : {};
      if (runDeps?.runTree && !input.runRefAlreadyCreated) {
        // Record the delegating user's real grant (the route writes `actorGrant`, never the body) and
        // the agent identity on the shared run tree before the task exists: a run-tree failure
        // refuses the creation instead of leaving a task that no authority-aware step will run.
        const grant = parseActorGrant(pinnedInput.actorGrant);
        const permissions = input.runPermissions
          ? [...input.runPermissions]
          : grant
            ? [...grant.permissions, ...(grant.verticalPermissions ?? [])]
            : [];
        const delegator = input.parentRunId
          ? (input.delegatorUserId ?? undefined)
          : (starterUserId ?? audit?.onBehalfOf ?? undefined);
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
          // The run-tree envelope's token ceiling is the llm per-run limit
          // (min(user.runTokens, credential.runTokens)); the worker's budget ledger enforces it.
          ...(selection ? { tokenLimit: runTreeTokenLimit(selection.limits) } : {}),
        });
      }
      const saved = await storage.create(orgId, {
        ...dto,
        ...attribution,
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
