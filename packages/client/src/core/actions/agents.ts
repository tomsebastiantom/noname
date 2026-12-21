import {
  type AgentBudgetStatus,
  type AgentTask,
  deleteRegisteredAgent,
  loadAgentBudget as fetchAgentBudget,
  fetchAgentTasks,
  fetchRegisteredAgents,
  grantAgentCollectionEditor,
  mintAgentToken,
  saveAgentBudget as putAgentBudget,
  type RegisteredAgent,
  registerAgent,
} from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
} from "./action-pager";
import type { CatalogActionHandler, CatalogSetState } from "./types";

const AGENTS = ADMIN_STATE.agents;

type AgentListQuery = Record<string, never>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Registry list: the pager owns the cursor stack, reset on refresh and preserve-on-failure. */
const agentRegistryPager = new ActionPager<RegisteredAgent, AgentListQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await fetchRegisteredAgents(limit, cursor, {}, { ...(signal ? { signal } : {}) });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(AGENTS.registry, [...state.items]);
    setState(AGENTS.registryNextCursor, state.nextCursor);
    setState(AGENTS.registryCursors, pageCursors(state));
    setState(AGENTS.registryLoading, state.loading);
    setState(AGENTS.registryError, state.error ? messageOf(state.error) : null);
  },
);

/** Task history: same shared state machine, independent of the registry page. */
const agentTasksPager = new ActionPager<AgentTask, AgentListQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await fetchAgentTasks(undefined, limit, cursor, {
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(AGENTS.tasks, [...state.items]);
    setState(AGENTS.tasksNextCursor, state.nextCursor);
    setState(AGENTS.tasksCursors, pageCursors(state));
    setState(AGENTS.tasksLoading, state.loading);
    setState(AGENTS.tasksError, state.error ? messageOf(state.error) : null);
  },
);

/** Test-only reset of the module-scoped pagers between action tests. */
export function resetAgentsPagersForTests(): void {
  agentRegistryPager.reset();
  agentTasksPager.reset();
}

/**
 * Non-admin writers may create/review only their own agents' runs. The registry is paged, so
 * "do I own any agent?" is a one-row server-scoped probe, never a derivation from one page.
 */
async function refreshOwnedAgentsProbe(setState: CatalogSetState): Promise<void> {
  try {
    const minePage = await fetchRegisteredAgents(1, null, { mine: true });
    setState(AGENTS.hasOwnedAgents, minePage.items.length > 0);
  } catch (error) {
    setState(AGENTS.error, messageOf(error));
  }
}

/** After a write both tables reload the page they are showing (a failure keeps it). */
async function refreshAgents(setState: CatalogSetState): Promise<void> {
  await Promise.all([
    agentRegistryPager.attach(setState, {}).reload(),
    agentTasksPager.attach(setState, {}).reload(),
    refreshOwnedAgentsProbe(setState),
  ]);
}

export const agentActions = {
  loadAgentsAdmin: (async (params, setState) => {
    void params;
    setState(ADMIN_STATE.agents.loading, true);
    setState(ADMIN_STATE.agents.error, null);
    try {
      const registry = agentRegistryPager.attach(setState, {});
      const tasks = agentTasksPager.attach(setState, {});
      await Promise.all([
        applyPagerQuery(registry, {}),
        applyPagerQuery(tasks, {}),
        refreshOwnedAgentsProbe(setState),
      ]);
    } finally {
      setState(ADMIN_STATE.agents.loading, false);
    }
  }) satisfies CatalogActionHandler,

  nextAgentTasksPage: (async (_params, setState) => {
    await nextPagerPage(agentTasksPager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentTasksPage: (async (_params, setState) => {
    await previousPagerPage(agentTasksPager, setState);
  }) satisfies CatalogActionHandler,

  nextAgentRegistryPage: (async (_params, setState) => {
    await nextPagerPage(agentRegistryPager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentRegistryPage: (async (_params, setState) => {
    await previousPagerPage(agentRegistryPager, setState);
  }) satisfies CatalogActionHandler,

  registerAgent: (async (params, setState) => {
    const { slug, label, agentType } = params as {
      slug: string;
      label?: string;
      agentType?: string;
    };
    await registerAgent({
      slug,
      ...(label ? { label } : {}),
      ...(agentType ? { agentType } : {}),
    });
    await refreshAgents(setState);
  }) satisfies CatalogActionHandler,

  deleteRegisteredAgent: (async (params, setState) => {
    const { agentId } = params as { agentId: string };
    await deleteRegisteredAgent(agentId);
    await refreshAgents(setState);
  }) satisfies CatalogActionHandler,

  mintAgentToken: (async (params, setState) => {
    const { agentId } = params as { agentId: string };
    const minted = await mintAgentToken(agentId);
    setState(ADMIN_STATE.agents.mintedToken, minted.token);
    setState(ADMIN_STATE.agents.mintedTokenExpiresAt, minted.expiresAt);
  }) satisfies CatalogActionHandler,

  grantAgentCollectionEditor: (async (params, _setState) => {
    const { agentId, collectionSlug } = params as { agentId: string; collectionSlug: string };
    await grantAgentCollectionEditor(agentId, collectionSlug);
  }) satisfies CatalogActionHandler,

  clearMintedAgentToken: (async (_params, setState) => {
    setState(ADMIN_STATE.agents.mintedToken, null);
    setState(ADMIN_STATE.agents.mintedTokenExpiresAt, null);
  }) satisfies CatalogActionHandler,

  loadAgentBudget: (async (_params, setState) => {
    try {
      setState(ADMIN_STATE.agents.budget, await fetchAgentBudget());
    } catch {
      setState(ADMIN_STATE.agents.budget, null);
    }
  }) satisfies CatalogActionHandler,

  saveAgentBudget: (async (params, setState) => {
    const { policy } = params as { policy: Partial<AgentBudgetStatus["policy"]> };
    await putAgentBudget(policy);
    setState(ADMIN_STATE.agents.budget, await fetchAgentBudget());
    setState(ADMIN_STATE.agents.budgetSaved, true);
  }) satisfies CatalogActionHandler,
};
