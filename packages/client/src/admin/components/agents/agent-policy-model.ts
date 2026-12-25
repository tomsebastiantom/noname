import {
  type AgentActorDto,
  type AgentPolicies,
  type AgentPolicy,
  agentDisplayName,
  DEFAULT_ACTIONS_PER_RUN,
} from "@noname/contracts";
import type { AgentKillSwitch, RegisteredAgent } from "../../../auth/agents";

/**
 * The one agent-mechanic cap a catalogue type may override (F4 D5), in the order the table renders
 * it. Token/rate/concurrency/model limits moved to the `llm` policy (RFC-LLM-PROVIDER-KEYS-MODELS-
 * AND-LIMITS §6.3); the old tenant-settings limit authority was deleted.
 */
export const POLICY_FIELDS = ["actionsPerRun"] as const;

export type PolicyField = (typeof POLICY_FIELDS)[number];

export type PolicyFormValues = Record<PolicyField, string>;

/** The editor starts from the stored override (blank = inherit), never from the resolved number. */
export function policyFormValues(stored?: AgentPolicy | null): PolicyFormValues {
  return {
    actionsPerRun: stored?.actionsPerRun?.toString() ?? "",
  };
}

export function policyHasOverride(stored?: AgentPolicy | null): boolean {
  return Boolean(stored && Object.keys(stored).length > 0);
}

/** A positive integer, or null for a blank/invalid entry. The contract's policy fields are positive integers. */
export function parsePolicyNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export type PolicyDraft = {
  /** `null` means "no override": all fields blank, so the type falls back to the org policy. */
  policy: AgentPolicy | null;
  invalid: PolicyField[];
};

/**
 * Turn the editor's strings into the override the settings route stores.
 *
 * A blank field is omitted (that field inherits, field by field, which is the route's merge shape); all fields blank is
 * a clear. Any non-blank value that is not a positive integer is reported per field and nothing is saved — a typo must
 * not silently become an override.
 */
export function policyDraftFromForm(values: PolicyFormValues): PolicyDraft {
  const policy: AgentPolicy = {};
  const invalid: PolicyField[] = [];
  for (const field of POLICY_FIELDS) {
    if (!values[field].trim()) continue;
    const parsed = parsePolicyNumber(values[field]);
    if (parsed === null) invalid.push(field);
    else policy[field] = parsed;
  }
  if (invalid.length > 0) return { policy: null, invalid };
  return { policy: Object.keys(policy).length > 0 ? policy : null, invalid };
}

/** What the editor's Save button means this time: an override to store, a refusal, or a removal of the override. */
export type PolicyWrite =
  | { kind: "invalid"; fields: PolicyField[] }
  | { kind: "save"; policy: AgentPolicy }
  | { kind: "clear" };

/**
 * The command the panel dispatches for the editor's current values.
 *
 * "Clear" is a **command**, never a `null` policy parameter. The action dispatcher resolves a `null` param to
 * `undefined` (json-render `resolveAction`), `JSON.stringify` then omits the key, and the settings route correctly reads
 * `{"agentPolicies":{}}` as "nothing to change" — so a nullable param silently made Clear override a no-op while the
 * panel still reported success (DEF-L37-1). Both doors to a removal — the Clear override button and a Save with every
 * field blank — take this one command.
 */
export function policyWriteFromForm(values: PolicyFormValues): PolicyWrite {
  const draft = policyDraftFromForm(values);
  if (draft.invalid.length > 0) return { kind: "invalid", fields: draft.invalid };
  return draft.policy ? { kind: "save", policy: draft.policy } : { kind: "clear" };
}

/** The action ceiling the executor enforces for one type: stored override, else the shipped default. */
export function effectivePolicy(
  storedPolicies: AgentPolicies | null | undefined,
  agentType: string,
): AgentPolicy {
  return { actionsPerRun: storedPolicies?.[agentType]?.actionsPerRun ?? DEFAULT_ACTIONS_PER_RUN };
}

export type AgentKillState = "tenant" | "agent" | "off";

/**
 * Why a type's runs would be refused right now (F2): the tenant switch stops everything, a per-agent switch stops that
 * registration only. The registry's own `paused` flag is the same fact, read per registered agent.
 */
export function agentKillState(input: {
  agentType: string;
  registry: readonly RegisteredAgent[];
  switches: readonly AgentKillSwitch[];
}): AgentKillState {
  if (input.switches.some((row) => row.scope === "tenant" && row.enabled)) return "tenant";
  const registeredIds = new Set(
    input.registry.filter((agent) => agent.agentType === input.agentType).map((agent) => agent.id),
  );
  const stopped = input.switches.some(
    (row) =>
      row.scope === "agent" &&
      row.enabled &&
      row.agentId !== null &&
      registeredIds.has(row.agentId),
  );
  return stopped ? "agent" : "off";
}

/** The tenant-wide switch row, if the org ever wrote one (a missing row is "nothing stopped"). */
export function tenantSwitch(switches: readonly AgentKillSwitch[]): AgentKillSwitch | null {
  return switches.find((row) => row.scope === "tenant") ?? null;
}

/** Per-agent switch rows, in the registry's order so the table is stable across reads. */
export function agentSwitchRows(
  switches: readonly AgentKillSwitch[],
  registry: readonly RegisteredAgent[],
): {
  agentId: string;
  label: string;
  enabled: boolean;
  reason: string | null;
  updatedAt: string;
  updatedBy: AgentActorDto | null;
  switch: AgentKillSwitch;
}[] {
  const byId = new Map(registry.map((agent) => [agent.id, agent]));
  return switches
    .filter(
      (row): row is AgentKillSwitch & { agentId: string } =>
        row.scope === "agent" && row.agentId !== null,
    )
    .map((row) => {
      const agent = byId.get(row.agentId);
      return {
        agentId: row.agentId,
        label: agent ? agentDisplayName(agent) : row.agentId,
        enabled: row.enabled,
        reason: row.reason,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
        switch: row,
      };
    });
}
