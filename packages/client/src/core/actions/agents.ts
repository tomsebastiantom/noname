import {
  type AgentBudgetStatus,
  type AgentTask,
  approveAgentTask,
  createAgentTask,
  deleteRegisteredAgent,
  loadAgentBudget as fetchAgentBudget,
  fetchAgentTaskById,
  fetchAgentTasks,
  fetchRegisteredAgents,
  fetchToolApprovals,
  grantAgentCollectionEditor,
  mintAgentToken,
  saveAgentBudget as putAgentBudget,
  type RegisteredAgent,
  recordToolApproval,
  registerAgent,
  rejectAgentTask,
  type ToolApproval,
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

const AGENTS = ADMIN_STATE.agents;

type AgentListQuery = Record<string, never>;
type TaskApprovalsQuery = { taskId: string };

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

/** Task list: same shared state machine, independent of the registry page. */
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

/** Per-task tool approvals: the query carries the task id, so switching task resets to page one. */
const agentTaskApprovalsPager = new ActionPager<ToolApproval, TaskApprovalsQuery>(
  async ({ query, cursor, limit, signal }) => {
    const page = await fetchToolApprovals(query.taskId, limit, cursor, {
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(AGENTS.taskApprovals, [...state.items]);
    setState(AGENTS.taskApprovalsNextCursor, state.nextCursor);
    setState(AGENTS.taskApprovalsCursors, pageCursors(state));
    setState(AGENTS.taskApprovalsLoading, state.loading);
    setState(AGENTS.taskApprovalsError, state.error ? messageOf(state.error) : null);
  },
);

/** Test-only reset of the module-scoped pagers between action tests. */
export function resetAgentsPagersForTests(): void {
  agentRegistryPager.reset();
  agentTasksPager.reset();
  agentTaskApprovalsPager.reset();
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

async function reloadTaskApprovals(setState: CatalogSetState, taskId: string): Promise<void> {
  await reloadOrFirst(agentTaskApprovalsPager, setState, { taskId });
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
    const { slug, label } = params as { slug: string; label?: string };
    await registerAgent({ slug, label });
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

  approveAgentTask: (async (params, setState) => {
    const { taskId } = params as { taskId: string };
    await approveAgentTask(taskId);
    await refreshAgents(setState);
  }) satisfies CatalogActionHandler,

  rejectAgentTask: (async (params, setState) => {
    const { taskId } = params as { taskId: string };
    await rejectAgentTask(taskId);
    await refreshAgents(setState);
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

  loadAgentTaskApprovals: (async (params, setState) => {
    const { taskId } = params as { taskId: string };
    const query = { taskId };
    const pager = agentTaskApprovalsPager.attach(setState, query);
    await applyPagerQuery(pager, query);
  }) satisfies CatalogActionHandler,

  nextAgentTaskApprovalsPage: (async (_params, setState) => {
    await nextPagerPage(agentTaskApprovalsPager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentTaskApprovalsPage: (async (_params, setState) => {
    await previousPagerPage(agentTaskApprovalsPager, setState);
  }) satisfies CatalogActionHandler,

  recordAgentTaskToolApproval: (async (params, setState) => {
    const { taskId, tool, decision, reason } = params as {
      taskId: string;
      tool: string;
      decision: "approved" | "rejected";
      reason?: string;
    };
    await recordToolApproval(taskId, { tool, decision, ...(reason ? { reason } : {}) });
    await reloadTaskApprovals(setState, taskId);
  }) satisfies CatalogActionHandler,

  createAgentTask: (async (params, setState) => {
    const { prompt, registeredAgentId, type } = params as {
      prompt: string;
      registeredAgentId: string;
      type?: "orchestrate";
    };
    const task = await createAgentTask({
      type: type ?? "orchestrate",
      prompt: prompt.trim(),
      registeredAgentId,
    });
    setState(ADMIN_STATE.agents.selectedTaskId, task.id);
    setState(ADMIN_STATE.agents.selectedTaskDetail, task);
    await refreshAgents(setState);
  }) satisfies CatalogActionHandler,

  loadAgentTaskDetail: (async (params, setState) => {
    const { taskId } = params as { taskId: string };
    const task = await fetchAgentTaskById(taskId);
    setState(ADMIN_STATE.agents.selectedTaskDetail, task);
    if (
      task.status === "completed" ||
      task.status === "failed" ||
      task.status === "approved" ||
      task.status === "rejected"
    ) {
      await refreshAgents(setState);
    }
  }) satisfies CatalogActionHandler,

  selectAgentTask: (async (params, setState) => {
    const { taskId } = params as { taskId: string | null };
    setState(ADMIN_STATE.agents.selectedTaskId, taskId);
    if (!taskId) {
      setState(ADMIN_STATE.agents.selectedTaskDetail, null);
      return;
    }
    const task = await fetchAgentTaskById(taskId);
    setState(ADMIN_STATE.agents.selectedTaskDetail, task);
  }) satisfies CatalogActionHandler,
};
