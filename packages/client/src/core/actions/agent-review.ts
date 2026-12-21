import type { AgentPolicy } from "@noname/contracts";
import {
  type AgentKillSwitch,
  fetchAgentKillSwitches,
  fetchAgentPolicies,
  fetchRegisteredAgents,
  loadAgentBudget,
  setAgentKillSwitch as putAgentKillSwitch,
  saveAgentPolicies,
} from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
  reloadOrFirst,
} from "./action-pager";
import type { CatalogActionHandler, CatalogSetState } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Tenant-wide first, then per-agent switches; page size 100 is the endpoint cap. */
const agentKillSwitchesPager = new ActionPager<AgentKillSwitch, Record<string, never>>(
  async ({ cursor, signal }) => {
    const page = await fetchAgentKillSwitches(100, cursor, {
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(ADMIN_STATE.agentPolicy.killSwitches, [...state.items]);
    setState(ADMIN_STATE.agentPolicy.killSwitchesNextCursor, state.nextCursor);
    setState(ADMIN_STATE.agentPolicy.killSwitchesCursors, pageCursors(state));
    setState(ADMIN_STATE.agentPolicy.killSwitchesLoading, state.loading);
    setState(ADMIN_STATE.agentPolicy.killSwitchesError, state.error ? message(state.error) : null);
  },
);

/** Test-only reset of the module-scoped kill-switch pager between action tests. */
export function resetAgentReviewPagersForTests(): void {
  agentKillSwitchesPager.reset();
}

/**
 * Re-read both halves of the policy surface after a write: the stored overrides (`tenant_settings.agentPolicies`) and
 * the effective map the guard enforces (`GET /api/agents/budget`).
 *
 * The table is rendered from these two reads, so the row an operator sees is what the server would answer the next
 * reader — not an echo of the request. `stored` is the read that must succeed (the write just needed the same guard);
 * the effective map is a second read of the same tenant, and a failure there keeps the previous numbers rather than
 * failing a write that already committed — the next mount re-reads it.
 */
async function refreshPolicy(setState: CatalogSetState): Promise<void> {
  const stored = await fetchAgentPolicies();
  setState(ADMIN_STATE.agentPolicy.storedPolicies, stored);
  try {
    setState(ADMIN_STATE.agentPolicy.budget, await loadAgentBudget());
  } catch {
    // Deliberate: a committed write must not be reported as failed because the follow-up read was refused.
  }
}

export const agentReviewActions = {
  /**
   * Policy is three reads with different guards: the budget (task-list access), the stored overrides (settings read) and
   * the switches (`agent:manage`). Each is tolerated separately so a reviewer who may not toggle a switch still sees
   * the numbers the guard enforces.
   */
  loadAgentPolicy: (async (_params, setState) => {
    setState(ADMIN_STATE.agentPolicy.loading, true);
    setState(ADMIN_STATE.agentPolicy.error, null);
    setState(ADMIN_STATE.agentPolicy.killSwitchesError, null);
    const killSwitchesPager = agentKillSwitchesPager.attach(setState, {});
    try {
      const [budget, stored, switches, registry] = await Promise.allSettled([
        loadAgentBudget(),
        fetchAgentPolicies(),
        applyPagerQuery(killSwitchesPager, {}),
        fetchRegisteredAgents(100),
      ]);
      if (budget.status === "fulfilled") {
        setState(ADMIN_STATE.agentPolicy.budget, budget.value);
      } else {
        setState(ADMIN_STATE.agentPolicy.budget, null);
        setState(ADMIN_STATE.agentPolicy.error, message(budget.reason));
      }
      setState(
        ADMIN_STATE.agentPolicy.storedPolicies,
        stored.status === "fulfilled" ? stored.value : {},
      );
      // The switch page mirrors itself through `agentKillSwitchesPager` (items, history, loading, error);
      // a refusal or navigation failure keeps the current rows and exposes its own recoverable error.
      void switches;
      // The registry is a label source (agent id → name) and the per-agent `paused` flag; a refusal degrades labels,
      // never the numbers.
      setState(
        ADMIN_STATE.agentPolicy.registry,
        registry.status === "fulfilled" ? registry.value.items : [],
      );
    } finally {
      setState(ADMIN_STATE.agentPolicy.loading, false);
    }
  }) satisfies CatalogActionHandler,

  /** Page the kill-switch table (tenant row first, then per-agent switches). */
  loadAgentPolicyKillSwitches: (async (params, setState) => {
    void params;
    const pager = agentKillSwitchesPager.attach(setState, {});
    await applyPagerQuery(pager, {});
  }) satisfies CatalogActionHandler,

  nextAgentKillSwitchesPage: (async (_params, setState) => {
    await nextPagerPage(agentKillSwitchesPager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentKillSwitchesPage: (async (_params, setState) => {
    await previousPagerPage(agentKillSwitchesPager, setState);
  }) satisfies CatalogActionHandler,

  saveAgentPolicy: (async (params, setState) => {
    const { agentType, policy } = params as { agentType: string; policy: AgentPolicy };
    await saveAgentPolicies({ [agentType]: policy });
    await refreshPolicy(setState);
  }) satisfies CatalogActionHandler,

  /**
   * Remove one type's override so it falls back to the org policy.
   *
   * This is a command, not a nullable `policy` parameter, because the dispatcher does not carry `null`: json-render's
   * `resolveAction` resolves a `null` param to `undefined`, and `JSON.stringify` then omits the key. The panel used to
   * send `policy: null` through `saveAgentPolicy`, the wire body was `{"agentPolicies":{}}`, and the settings merge
   * correctly interpreted that as "no incoming entries" — the success copy was the only thing that happened
   * (DEF-L37-1). The documented removal shape is built here, where nothing can drop it.
   */
  clearAgentPolicy: (async (params, setState) => {
    const { agentType } = params as { agentType: string };
    // A `null` entry deletes that type and nothing else: the settings route's two-level merge (`mergeAgentPolicies`).
    await saveAgentPolicies({ [agentType]: null });
    await refreshPolicy(setState);
  }) satisfies CatalogActionHandler,

  setAgentKillSwitch: (async (params, setState) => {
    const { scope, agentId, enabled, reason } = params as {
      scope: "tenant" | "agent";
      agentId?: string;
      enabled: boolean;
      reason?: string;
    };
    await putAgentKillSwitch({
      scope,
      enabled,
      ...(agentId ? { agentId } : {}),
      ...(reason ? { reason } : {}),
    });
    await reloadOrFirst(agentKillSwitchesPager, setState, {});
  }) satisfies CatalogActionHandler,
};
