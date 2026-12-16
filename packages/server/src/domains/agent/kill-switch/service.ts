import type { CursorPage } from "@noname/contracts";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import { DomainError } from "../../../kernel/errors/domain-error";
import {
  AGENT_KILL_SWITCHES_CURSOR_KIND,
  type AgentKillSwitchPageRequest,
  agentCursorCodec,
  agentKillSwitchesFingerprint,
  assertAgentKillSwitchCursorPosition,
} from "../pagination";
import type {
  AgentKillSwitchDTO,
  AgentKillSwitchStorage,
  AgentRunStop,
  SetAgentKillSwitchInput,
} from "./ports";

/** The audit call a switch flips and a blocked run need; a narrow port keeps the service testable. */
export type AgentKillSwitchAudit = (input: {
  orgId: string;
  action: string;
  subjectType: string;
  subjectId: string;
  actorId?: string;
  reason?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}) => Promise<unknown>;

export interface AgentKillSwitchServiceDeps {
  storage: AgentKillSwitchStorage;
  audit?: AgentKillSwitchAudit;
  now?: () => Date;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily when a cursor is built. */
  cursorCodec?: CursorCodec;
}

export interface AgentKillSwitchService {
  list(
    orgId: string,
    pageRequest: AgentKillSwitchPageRequest,
  ): Promise<CursorPage<AgentKillSwitchDTO>>;
  /**
   * Which of the supplied registry-page agent ids are stopped right now: every id when the tenant
   * switch is on, otherwise those with an enabled per-agent switch. The id list is the caller's page.
   */
  pausedAgentIds(orgId: string, agentIds: readonly string[]): Promise<Set<string>>;
  set(orgId: string, input: SetAgentKillSwitchInput): Promise<AgentKillSwitchDTO>;
  /**
   * The stop that applies to a run starting now, or null when nothing is stopped.
   *
   * The tenant switch is reported first because it is the broader statement: an operator who stopped the whole
   * tenant does not want to read "agent X stopped" as the cause. A storage failure propagates — callers must treat
   * an unreadable switch as a stop (fail closed), never as "no switch".
   */
  check(orgId: string, agentId: string | null): Promise<AgentRunStop | null>;
  /** Record a blocked run in the audit stream and the run state. */
  auditBlocked(input: {
    orgId: string;
    stop: AgentRunStop;
    taskId?: string | null;
    phase: "enqueue" | "start";
  }): Promise<void>;
}

export function createAgentKillSwitchService(
  deps: AgentKillSwitchServiceDeps,
): AgentKillSwitchService {
  const now = deps.now ?? (() => new Date());

  async function auditSwitch(
    orgId: string,
    row: AgentKillSwitchDTO,
    input: SetAgentKillSwitchInput,
  ): Promise<void> {
    if (!deps.audit) return;
    await deps.audit({
      orgId,
      action: row.enabled ? "agent.kill_switch.enabled" : "agent.kill_switch.cleared",
      subjectType: row.scope === "agent" ? "registered_agent" : "org",
      subjectId: row.agentId ?? orgId,
      actorId: input.actorId,
      reason: row.reason ?? undefined,
      metadata: { scope: row.scope, enabled: row.enabled, agentId: row.agentId },
    });
  }

  return {
    async list(orgId, pageRequest) {
      const position =
        pageRequest.position === null
          ? null
          : assertAgentKillSwitchCursorPosition(pageRequest.position);
      const rows = await deps.storage.listKillSwitches(orgId, {
        limit: pageRequest.limit,
        position,
      });
      const page =
        rows.length <= pageRequest.limit
          ? { items: rows, nextCursor: null }
          : pageFromRows(
              rows,
              pageRequest.limit,
              (row) => [row.scope, row.cursorCreatedAt, row.id] as const,
              {
                codec: deps.cursorCodec ?? agentCursorCodec(),
                kind: AGENT_KILL_SWITCHES_CURSOR_KIND,
                fingerprint: agentKillSwitchesFingerprint(),
              },
            );
      return {
        items: page.items.map(
          ({ cursorCreatedAt: _cursor, id: _id, ...row }) => row as AgentKillSwitchDTO,
        ),
        nextCursor: page.nextCursor,
      };
    },

    async pausedAgentIds(orgId, agentIds) {
      if (agentIds.length === 0) return new Set();
      const stops = await deps.storage.listActiveKillSwitches(orgId, agentIds);
      if (stops.some((row) => row.scope === "tenant" && row.enabled)) return new Set(agentIds);
      return new Set(
        stops
          .filter((row) => row.scope === "agent" && row.enabled && row.agentId !== null)
          .map((row) => row.agentId as string),
      );
    },

    async set(orgId, input) {
      if (input.scope === "agent" && !input.agentId) {
        throw new DomainError("A per-agent kill switch needs an agentId", "VALIDATION_ERROR", 400, {
          field: "agentId",
        });
      }
      const saved = await deps.storage.upsertKillSwitch(orgId, {
        ...input,
        agentId: input.scope === "agent" ? (input.agentId ?? null) : null,
      });
      await auditSwitch(orgId, saved, input);
      return saved;
    },

    async check(orgId, agentId) {
      // Five seconds of protection against a changed switch is not worth a request to the database: read both rows.
      const [tenant, agent] = await Promise.all([
        deps.storage.getKillSwitch(orgId, "tenant", null),
        agentId ? deps.storage.getKillSwitch(orgId, "agent", agentId) : Promise.resolve(null),
      ]);
      if (tenant?.enabled) {
        return { scope: "tenant", agentId: null, reason: tenant.reason };
      }
      if (agent?.enabled) {
        return { scope: "agent", agentId, reason: agent.reason };
      }
      return null;
    },

    async auditBlocked({ orgId, stop, taskId, phase }) {
      if (!deps.audit) return;
      const subjectType = stop.scope === "agent" ? "registered_agent" : "org";
      const at = now();
      await deps.audit({
        orgId,
        action: "agent.run.blocked",
        subjectType,
        subjectId: stop.agentId ?? orgId,
        reason: stop.reason ?? `The ${stop.scope} kill switch is on`,
        // One row per run/phase; an enqueue refusal has no task id, so it is keyed per org+agent+minute — a
        // retry loop cannot flood the audit stream, while a later refusal in the same minute is the same event.
        idempotencyKey: taskId
          ? `agent-run-blocked:${taskId}:${phase}`
          : `agent-run-blocked:${orgId}:${stop.agentId ?? "tenant"}:${at.toISOString().slice(0, 16)}`,
        metadata: {
          scope: stop.scope,
          agentId: stop.agentId,
          taskId: taskId ?? null,
          phase,
          at: at.toISOString(),
        },
      });
    },
  };
}

/**
 * The refusal a stopped run gets at enqueue time.
 *
 * 403 rather than 400: the request is valid, the platform is refusing to start work while an operator has stopped
 * it. `details.scope` tells the caller which switch to clear.
 */
export function agentPausedError(stop: AgentRunStop): DomainError {
  const target = stop.scope === "agent" ? `agent ${stop.agentId}` : "this tenant";
  return new DomainError(
    `Agent runs are stopped for ${target}${stop.reason ? `: ${stop.reason}` : ""}`,
    "AGENT_PAUSED",
    403,
    { scope: stop.scope, agentId: stop.agentId, reason: stop.reason },
  );
}
