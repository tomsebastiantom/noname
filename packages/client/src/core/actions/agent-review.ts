import type { AgentPolicy } from "@noname/contracts";
import { isTerminalRunStatus, mapAgentTaskStatus } from "@noname/contracts";
import {
  type AgentDraft,
  type AgentKillSwitch,
  type AgentTask,
  applyAgentDraft,
  approveAgentDraft,
  fetchAgentDraft,
  fetchAgentDrafts,
  fetchAgentKillSwitches,
  fetchAgentPolicies,
  fetchAgentTaskById,
  fetchAgentTasks,
  fetchRegisteredAgents,
  fetchToolApprovals,
  loadAgentBudget,
  setAgentKillSwitch as putAgentKillSwitch,
  recordToolApproval,
  rejectAgentDraft,
  saveAgentPolicies,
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

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const REVIEW = ADMIN_STATE.agentReview;

type AgentReviewListQuery = Record<string, never>;

/**
 * The draft queue is one server page, newest first. It deliberately lists every lifecycle status:
 * the server cannot merge two per-status pages while keeping a single deterministic order, and
 * the row's status badge tells the reviewer what is still actionable.
 */
const agentDraftsPager = new ActionPager<AgentDraft, AgentReviewListQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await fetchAgentDrafts({
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
      ...(signal ? { signal } : {}),
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(REVIEW.drafts, [...state.items]);
    setState(REVIEW.draftsNextCursor, state.nextCursor);
    setState(REVIEW.draftsCursors, pageCursors(state));
    setState(REVIEW.loading, state.loading);
    setState(REVIEW.error, state.error ? message(state.error) : null);
  },
);

/**
 * The parked-run queue and, per run, the decisions already recorded (SRV-EX-08).
 *
 * One read per parked run is what makes the surface actionable: the approval row is per `(task, tool)`, so a run's
 * pending tools cannot be derived from the run alone.
 */
let approvalQueueDecisions: Record<string, ToolApproval[]> = {};
/** Per-task continuation of the decision history; null means the shown rows are complete. */
let approvalQueueDecisionNextCursors: Record<string, string | null> = {};

const agentApprovalQueuePager = new ActionPager<AgentTask, AgentReviewListQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await fetchAgentTasks(
      "awaiting_approval",
      limit,
      cursor,
      signal ? { signal } : {},
    );
    const tasks = page.items;
    const decisions = await Promise.all(
      tasks.map(
        async (task) => {
          const approvals = await fetchToolApprovals(
            task.id,
            100,
            undefined,
            signal ? { signal } : {},
          );
          return [task.id, approvals.items, approvals.nextCursor] as const;
        },
      ),
    );
    approvalQueueDecisions = Object.fromEntries(
      decisions.map(([taskId, items]) => [taskId, items] as const),
    );
    approvalQueueDecisionNextCursors = Object.fromEntries(
      decisions.map(([taskId, , next]) => [taskId, next] as const),
    );
    return { items: tasks, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(REVIEW.approvalQueue, [...state.items]);
    setState(REVIEW.approvalQueueNextCursor, state.nextCursor);
    setState(REVIEW.approvalQueueCursors, pageCursors(state));
    setState(REVIEW.approvals, approvalQueueDecisions);
    setState(REVIEW.approvalDecisionNextCursors, approvalQueueDecisionNextCursors);
    setState(REVIEW.approvalsLoading, state.loading);
    setState(REVIEW.approvalsError, state.error ? message(state.error) : null);
  },
);

/** Tenant-wide first, then per-agent switches; page size 100 is the endpoint cap. */
const agentKillSwitchesPager = new ActionPager<AgentKillSwitch, AgentReviewListQuery>(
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

/** Test-only reset of the module-scoped pagers between action tests. */
export function resetAgentReviewPagersForTests(): void {
  agentDraftsPager.reset();
  agentApprovalQueuePager.reset();
  agentKillSwitchesPager.reset();
  approvalQueueDecisions = {};
  approvalQueueDecisionNextCursors = {};
}

/** Reload the current drafts page after a decision; a failure keeps the page and shows the error. */
async function refreshDrafts(setState: CatalogSetState): Promise<void> {
  await reloadOrFirst(agentDraftsPager, setState, {});
}

/** Reload the current parked-run page after a decision; a failure keeps the page and shows the error. */
async function refreshApprovalQueue(setState: CatalogSetState): Promise<void> {
  await reloadOrFirst(agentApprovalQueuePager, setState, {});
}

/** The bound and interval of the post-decision settle read; the resume normally re-parks in ~200 ms. */
const APPROVAL_SETTLE_TIMEOUT_MS = 2_000;
const APPROVAL_SETTLE_INTERVAL_MS = 75;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Re-read the parked-run queue only once the decided run's own resume has settled.
 *
 * Recording a decision resumes and enqueues the run whenever no rejected tool blocks it (SRV-EX-08, `tasks.ts`), and
 * the executor then runs to the next guarded tool and parks again. So after the **first** of two tool approvals the
 * server is genuinely not in `awaiting_approval` for ~200 ms; a single immediate read lands in that window, renders an
 * empty queue, and hides the tool that is still waiting (walk-h DEF-WALKH-3, reproduced 2/2). Read the decided task
 * until it is parked again or terminal — the two states the queue is a projection of — then read the queue.
 *
 * The bound only matters if the worker never answers; the queue read then reports what the server actually says. A
 * failed settle read is tolerated because the decision has already committed: reporting the read as a failed decision
 * would invite a duplicate approval.
 */
async function refreshApprovalQueueAfterDecision(
  setState: CatalogSetState,
  taskId: string,
): Promise<void> {
  const deadline = Date.now() + APPROVAL_SETTLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    let settled = true;
    try {
      const task = await fetchAgentTaskById(taskId);
      settled =
        task.status === "awaiting_approval" || isTerminalRunStatus(mapAgentTaskStatus(task.status));
    } catch {
      // The decision committed; the queue read below can still answer with the server's current state.
      break;
    }
    if (settled) break;
    await wait(APPROVAL_SETTLE_INTERVAL_MS);
  }
  await refreshApprovalQueue(setState);
}

async function refreshSelectedDraft(
  setState: CatalogSetState,
  draftId: string | null | undefined,
): Promise<void> {
  if (!draftId) {
    setState(ADMIN_STATE.agentReview.selectedDraft, null);
    return;
  }
  setState(ADMIN_STATE.agentReview.selectedDraft, await fetchAgentDraft(draftId));
}

/**
 * After a decision, re-read the open draft and then the list.
 *
 * The detail read is the primary one (it is what the reviewer acts on, and a failure there is worth reporting). The
 * queue re-read is a summary: once the decision is committed, a failed refresh must not turn a successful decision into
 * an error the operator retries — the next mount re-reads it.
 */
async function afterDraftDecision(setState: CatalogSetState, draftId: string): Promise<AgentDraft> {
  setState(ADMIN_STATE.agentReview.selectedDraftId, draftId);
  const detail = await fetchAgentDraft(draftId);
  setState(ADMIN_STATE.agentReview.selectedDraft, detail);
  try {
    await refreshDrafts(setState);
  } catch {
    // Deliberate: the decision already committed; the stale queue is corrected on the next load.
  }
  return detail;
}

/**
 * Re-read both halves of the policy surface after a write: the stored overrides (`tenant_settings.agentPolicies`) and the
 * effective map the guard enforces (`GET /api/agents/budget`).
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
  loadAgentReview: (async (params, setState) => {
    void params;
    const pager = agentDraftsPager.attach(setState, {});
    await applyPagerQuery(pager, {});
  }) satisfies CatalogActionHandler,

  nextAgentDraftsPage: (async (_params, setState) => {
    await nextPagerPage(agentDraftsPager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentDraftsPage: (async (_params, setState) => {
    await previousPagerPage(agentDraftsPager, setState);
  }) satisfies CatalogActionHandler,

  /**
   * The approval queue is loaded separately because its read is stricter than the drafts read: listing tasks needs
   * `content:draft_write`, while reviewing drafts needs any draft-kind permission. A reviewer without the former must
   * still get the drafts surface, so a refusal here degrades one section instead of blanking the panel.
   */
  loadAgentApprovalQueue: (async (params, setState) => {
    void params;
    const pager = agentApprovalQueuePager.attach(setState, {});
    await applyPagerQuery(pager, {});
  }) satisfies CatalogActionHandler,

  nextAgentApprovalQueuePage: (async (_params, setState) => {
    await nextPagerPage(agentApprovalQueuePager, setState);
  }) satisfies CatalogActionHandler,

  previousAgentApprovalQueuePage: (async (_params, setState) => {
    await previousPagerPage(agentApprovalQueuePager, setState);
  }) satisfies CatalogActionHandler,

  /** Append the next decision-history page for one parked run (explicit "load more"). */
  loadMoreAgentTaskApprovals: (async (params, setState) => {
    const { taskId } = params as { taskId: string };
    const cursor = approvalQueueDecisionNextCursors[taskId] ?? null;
    if (!cursor) return;
    try {
      const page = await fetchToolApprovals(taskId, 100, cursor);
      const existing = approvalQueueDecisions[taskId] ?? [];
      const seen = new Set(existing.map((row) => row.id));
      approvalQueueDecisions = {
        ...approvalQueueDecisions,
        [taskId]: [...existing, ...page.items.filter((row) => !seen.has(row.id))],
      };
      approvalQueueDecisionNextCursors = {
        ...approvalQueueDecisionNextCursors,
        [taskId]: page.nextCursor,
      };
      setState(REVIEW.approvals, approvalQueueDecisions);
      setState(REVIEW.approvalDecisionNextCursors, approvalQueueDecisionNextCursors);
      setState(REVIEW.approvalsError, null);
    } catch (error) {
      // Keep the rows and cursor; the operator can retry the same explicit load-more.
      setState(REVIEW.approvalsError, message(error));
    }
  }) satisfies CatalogActionHandler,

  selectAgentDraft: (async (params, setState) => {
    const { draftId } = params as { draftId: string | null };
    setState(ADMIN_STATE.agentReview.selectedDraftId, draftId);
    setState(ADMIN_STATE.agentReview.error, null);
    if (!draftId) {
      setState(ADMIN_STATE.agentReview.selectedDraft, null);
      return;
    }
    setState(ADMIN_STATE.agentReview.selectedDraft, null);
    try {
      await refreshSelectedDraft(setState, draftId);
    } catch (error) {
      setState(ADMIN_STATE.agentReview.error, message(error));
    }
  }) satisfies CatalogActionHandler,

  approveAgentDraft: (async (params, setState) => {
    const { draftId } = params as { draftId: string };
    await approveAgentDraft(draftId);
    await afterDraftDecision(setState, draftId);
  }) satisfies CatalogActionHandler,

  applyAgentDraft: (async (params, setState) => {
    const { draftId } = params as { draftId: string };
    // A drifted draft answers 409; letting it throw is what surfaces the server's sentence in the panel.
    await applyAgentDraft(draftId);
    await afterDraftDecision(setState, draftId);
  }) satisfies CatalogActionHandler,

  rejectAgentDraft: (async (params, setState) => {
    const { draftId, reason } = params as { draftId: string; reason?: string };
    await rejectAgentDraft(draftId, reason);
    await afterDraftDecision(setState, draftId);
  }) satisfies CatalogActionHandler,

  recordAgentToolApproval: (async (params, setState) => {
    const { taskId, tool, decision, reason } = params as {
      taskId: string;
      tool: string;
      decision: "approved" | "rejected";
      reason?: string;
    };
    await recordToolApproval(taskId, { tool, decision, ...(reason ? { reason } : {}) });
    // Approving the last outstanding tool lets the run leave the queue; approving an earlier one re-parks it on the
    // next tool. Neither transition is visible in the same instant as the decision, so settle the run first.
    await refreshApprovalQueueAfterDecision(setState, taskId);
  }) satisfies CatalogActionHandler,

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
