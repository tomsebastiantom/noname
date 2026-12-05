/**
 * Kill switches: the per-tenant and per-agent stop (F2, RFC-AGENTIC-OPERATING-LAYER §3 rule 4).
 *
 * A switch is an additional gate, never an obligation: **no row means the current behaviour**. That rule is why the
 * types here make "on" explicit (`enabled: true`) instead of inferring a stop from the presence of configuration.
 */
export type AgentKillSwitchScope = "tenant" | "agent";

export interface AgentKillSwitchDTO {
  orgId: string;
  scope: AgentKillSwitchScope;
  /** Null for the tenant-wide switch; the registered agent id for a per-agent stop. */
  agentId: string | null;
  /** True means stopped. */
  enabled: boolean;
  reason: string | null;
  updatedBy: string | null;
  updatedAt: Date;
}

export interface SetAgentKillSwitchInput {
  scope: AgentKillSwitchScope;
  agentId?: string | null;
  enabled: boolean;
  reason?: string | null;
  actorId: string;
}

/** A stop that applies to one run, resolved before the run starts. */
export interface AgentRunStop {
  scope: AgentKillSwitchScope;
  agentId: string | null;
  reason: string | null;
}

export interface AgentKillSwitchStorage {
  /** Prefixed so one Postgres adapter can implement the task, draft and kill-switch ports at once. */
  getKillSwitch(
    orgId: string,
    scope: AgentKillSwitchScope,
    agentId: string | null,
  ): Promise<AgentKillSwitchDTO | null>;
  listKillSwitches(orgId: string): Promise<AgentKillSwitchDTO[]>;
  /** One row per (org, scope, agent); a later set replaces it rather than stacking switches. */
  upsertKillSwitch(orgId: string, input: SetAgentKillSwitchInput): Promise<AgentKillSwitchDTO>;
}
