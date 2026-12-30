import type { AgentPolicy } from "@noname/contracts";
import {
  fetchAgentKillSwitches,
  fetchAgentPolicies,
  setAgentKillSwitch as putAgentKillSwitch,
  saveAgentPolicies,
} from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler, CatalogSetState } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Re-read the stored per-agent-type action ceilings (`tenant_settings.agentPolicies`) after a write.
 *
 * The table is rendered from this read, so the row an operator sees is what the server would answer
 * the next reader — not an echo of the request. Token/rate/concurrency/model limits live in the
 * `llm` policy surface, not here.
 */
async function refreshPolicy(setState: CatalogSetState): Promise<void> {
  const stored = await fetchAgentPolicies();
  setState(ADMIN_STATE.agentPolicy.storedPolicies, stored);
}

/**
 * The tenant and first-page switches feed the Agents header and per-agent controls. Per-row paused state comes
 * from the server-derived registry row, so this read is not expected to page through every individual switch.
 */
async function refreshRunControls(setState: CatalogSetState): Promise<void> {
  setState(ADMIN_STATE.agentPolicy.killSwitchesLoading, true);
  setState(ADMIN_STATE.agentPolicy.killSwitchesError, null);
  try {
    const page = await fetchAgentKillSwitches(100, null);
    setState(ADMIN_STATE.agentPolicy.killSwitches, [...page.items]);
  } catch (error) {
    setState(ADMIN_STATE.agentPolicy.killSwitchesError, message(error));
  } finally {
    setState(ADMIN_STATE.agentPolicy.killSwitchesLoading, false);
  }
}

export const agentReviewActions = {
  /** The per-agent-type action ceilings are one guarded settings read; stop controls have their own read. */
  loadAgentPolicy: (async (_params, setState) => {
    setState(ADMIN_STATE.agentPolicy.loading, true);
    setState(ADMIN_STATE.agentPolicy.error, null);
    try {
      const stored = await fetchAgentPolicies();
      setState(ADMIN_STATE.agentPolicy.storedPolicies, stored);
    } catch (error) {
      setState(ADMIN_STATE.agentPolicy.storedPolicies, {});
      setState(ADMIN_STATE.agentPolicy.error, message(error));
    } finally {
      setState(ADMIN_STATE.agentPolicy.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadAgentRunControls: (async (_params, setState) => {
    await refreshRunControls(setState);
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
    await refreshRunControls(setState);
  }) satisfies CatalogActionHandler,
};
