/**
 * Agent per-run action ceiling (F4 §5.4).
 *
 * Token, rate, concurrency and model allowlist limits moved to the `llm` domain
 * (RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS §6.3); the old `tenant_settings.agentBudget`,
 * `agentPolicies` limit fields and `agentRuntimePolicy` authority was deleted (fixed target, no
 * second source of truth). What stays here is the agent mechanic: how many tool calls one run of a
 * catalogue type may execute before `action_ceiling` stops it. `maxSteps` stays in the executor
 * options and retry/timeout knobs stay in `composition/agent-executors.ts`.
 */

import {
  AGENT_CATALOGUE,
  type AgentPolicies,
  type AgentPolicy,
  DEFAULT_ACTIONS_PER_RUN,
} from "@noname/contracts";

export { type AgentPolicies, type AgentPolicy, DEFAULT_ACTIONS_PER_RUN } from "@noname/contracts";

/** One catalogue type's resolved agent mechanic policy: every field present. */
export interface ResolvedAgentPolicy {
  /** Tool calls one run of this type may execute; crossing it stops the run with `action_ceiling`. */
  actionsPerRun: number;
}

/**
 * One catalogue type's effective action ceiling: its stored override, then the caller's default, then
 * the shipped default. Field-by-field is trivial here (one field), but the precedence is the same
 * rule the console and the executor share so "what the console shows" and "what stopped this run"
 * cannot disagree.
 */
export function resolveAgentPolicy(input: {
  agentType: string;
  /** The tenant's stored per-type map (`tenant_settings.agentPolicies`); absent fields fall through. */
  stored?: AgentPolicies | null;
  defaults?: { actionsPerRun?: number };
}): ResolvedAgentPolicy {
  const own: AgentPolicy | undefined = input.stored?.[input.agentType];
  return {
    actionsPerRun: own?.actionsPerRun ?? input.defaults?.actionsPerRun ?? DEFAULT_ACTIONS_PER_RUN,
  };
}

/** Every catalogue type's effective action ceiling, in catalogue order. */
export function resolveAgentPolicies(input: {
  stored?: AgentPolicies | null;
  defaults?: { actionsPerRun?: number };
}): Record<string, ResolvedAgentPolicy> {
  const resolved: Record<string, ResolvedAgentPolicy> = {};
  for (const entry of AGENT_CATALOGUE) {
    resolved[entry.type] = resolveAgentPolicy({
      agentType: entry.type,
      stored: input.stored ?? null,
      ...(input.defaults ? { defaults: input.defaults } : {}),
    });
  }
  return resolved;
}

/** Whether a run has used up its action allowance (F4 §5.4). The 25th tool call of a 24-call cap does not happen. */
export function exceedsActionCeiling(actions: number, policy: ResolvedAgentPolicy): boolean {
  return actions >= policy.actionsPerRun;
}
