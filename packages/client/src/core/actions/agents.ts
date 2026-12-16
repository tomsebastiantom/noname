import {
  type AgentBudgetStatus,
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
  recordToolApproval,
  registerAgent,
  rejectAgentTask,
} from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler, CatalogSetState } from "./types";

async function loadAgentsPage(
  setState: (path: string, value: unknown) => void,
  taskCursor: string | null = null,
  taskCursors: Array<string | null> = [null],
  registryCursor: string | null = null,
  registryCursors: Array<string | null> = [null],
): Promise<void> {
  const [registryPage, page, minePage] = await Promise.all([
    fetchRegisteredAgents(undefined, registryCursor),
    fetchAgentTasks(undefined, undefined, taskCursor),
    // Non-admin writers may create/review only their own agents' runs. The registry is paged now,
    // so "do I own any agent?" is a one-row server-scoped query, not a derivation from one page.
    fetchRegisteredAgents(1, null, { mine: true }),
  ]);
  setState(ADMIN_STATE.agents.registry, registryPage.items);
  setState(ADMIN_STATE.agents.registryNextCursor, registryPage.nextCursor);
  setState(ADMIN_STATE.agents.registryCursors, registryCursors);
  setState(ADMIN_STATE.agents.hasOwnedAgents, minePage.items.length > 0);
  setState(ADMIN_STATE.agents.tasks, page.items);
  setState(ADMIN_STATE.agents.tasksNextCursor, page.nextCursor);
  setState(ADMIN_STATE.agents.tasksCursors, taskCursors);
}

/** After a write the table reloads its first page and drops the old cursor history. */
async function refreshAgents(setState: (path: string, value: unknown) => void): Promise<void> {
  await loadAgentsPage(setState);
}

async function refreshTaskApprovals(
  setState: CatalogSetState,
  taskId: string,
  cursor: string | null = null,
  cursors: Array<string | null> = [null],
): Promise<void> {
  try {
    const page = await fetchToolApprovals(taskId, undefined, cursor);
    setState(ADMIN_STATE.agents.taskApprovals, page.items);
    setState(ADMIN_STATE.agents.taskApprovalsNextCursor, page.nextCursor);
    setState(ADMIN_STATE.agents.taskApprovalsCursors, cursors);
  } catch {
    // A run with no decisions answers with an empty list; a real failure leaves the surface empty rather than blocking the panel.
    setState(ADMIN_STATE.agents.taskApprovals, []);
    setState(ADMIN_STATE.agents.taskApprovalsNextCursor, null);
    setState(ADMIN_STATE.agents.taskApprovalsCursors, [null]);
  }
}

export const agentActions = {
  loadAgentsAdmin: (async (params, setState) => {
    const { cursor, cursors, registryCursor, registryCursors } = (params ?? {}) as {
      cursor?: string | null;
      cursors?: Array<string | null>;
      registryCursor?: string | null;
      registryCursors?: Array<string | null>;
    };
    setState(ADMIN_STATE.agents.loading, true);
    setState(ADMIN_STATE.agents.error, null);
    try {
      await loadAgentsPage(
        setState,
        cursor ?? null,
        Array.isArray(cursors) && cursors.length > 0 ? cursors : [null],
        registryCursor ?? null,
        Array.isArray(registryCursors) && registryCursors.length > 0 ? registryCursors : [null],
      );
    } catch (err) {
      setState(ADMIN_STATE.agents.error, err instanceof Error ? err.message : String(err));
      setState(ADMIN_STATE.agents.tasks, []);
      setState(ADMIN_STATE.agents.tasksNextCursor, null);
      setState(ADMIN_STATE.agents.tasksCursors, [null]);
      setState(ADMIN_STATE.agents.registry, []);
      setState(ADMIN_STATE.agents.registryNextCursor, null);
      setState(ADMIN_STATE.agents.registryCursors, [null]);
      setState(ADMIN_STATE.agents.hasOwnedAgents, false);
    } finally {
      setState(ADMIN_STATE.agents.loading, false);
    }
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
    const { taskId, cursor, cursors } = params as {
      taskId: string;
      cursor?: string | null;
      cursors?: Array<string | null>;
    };
    await refreshTaskApprovals(
      setState,
      taskId,
      cursor ?? null,
      Array.isArray(cursors) && cursors.length > 0 ? cursors : [null],
    );
  }) satisfies CatalogActionHandler,

  recordAgentTaskToolApproval: (async (params, setState) => {
    const { taskId, tool, decision, reason } = params as {
      taskId: string;
      tool: string;
      decision: "approved" | "rejected";
      reason?: string;
    };
    await recordToolApproval(taskId, { tool, decision, ...(reason ? { reason } : {}) });
    await refreshTaskApprovals(setState, taskId);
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
