import type { AgentPolicy } from "@noname/contracts";
import { isTerminalRunStatus, mapAgentTaskStatus } from "@noname/contracts";
import {
  type AgentDraft,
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
} from "../../auth/agents";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler, CatalogSetState } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The draft queue is one server page, newest first. It deliberately lists every lifecycle status:
 * the server cannot merge two per-status pages while keeping a single deterministic order, and
 * the row's status badge tells the reviewer what is still actionable. Writes reset to page one.
 */
async function refreshDrafts(
  setState: CatalogSetState,
  cursor: string | null = null,
  cursors: Array<string | null> = [null],
): Promise<void> {
  const page = await fetchAgentDrafts({ cursor });
  setState(ADMIN_STATE.agentReview.drafts, page.items);
  setState(ADMIN_STATE.agentReview.draftsNextCursor, page.nextCursor);
  setState(ADMIN_STATE.agentReview.draftsCursors, cursors);
}

/**
 * The parked-run queue and, per run, the decisions already recorded (SRV-EX-08).
 *
 * One read per parked run is what makes the surface actionable: the approval row is per `(task, tool)`, so a run's
 * pending tools cannot be derived from the run alone.
 */
async function refreshApprovalQueue(
  setState: CatalogSetState,
  cursor: string | null = null,
  cursors: Array<string | null> = [null],
): Promise<void> {
  const page = await fetchAgentTasks("awaiting_approval", undefined, cursor);
  const tasks = page.items;
  const decisions = await Promise.all(
    tasks.map(
      async (task) =>
        [task.id, (await fetchToolApprovals(task.id, 100)).items] as const,
    ),
  );
  setState(ADMIN_STATE.agentReview.approvalQueue, tasks);
  setState(ADMIN_STATE.agentReview.approvalQueueNextCursor, page.nextCursor);
  setState(ADMIN_STATE.agentReview.approvalQueueCursors, cursors);
  setState(ADMIN_STATE.agentReview.approvals, Object.fromEntries(decisions));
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
    const { cursor, cursors } = (params ?? {}) as {
      cursor?: string | null;
      cursors?: Array<string | null>;
    };
    setState(ADMIN_STATE.agentReview.loading, true);
    setState(ADMIN_STATE.agentReview.error, null);
    try {
      await refreshDrafts(
        setState,
        cursor ?? null,
        Array.isArray(cursors) && cursors.length > 0 ? cursors : [null],
      );
    } catch (error) {
      setState(ADMIN_STATE.agentReview.drafts, []);
      setState(ADMIN_STATE.agentReview.draftsNextCursor, null);
      setState(ADMIN_STATE.agentReview.draftsCursors, [null]);
      setState(ADMIN_STATE.agentReview.error, message(error));
    } finally {
      setState(ADMIN_STATE.agentReview.loading, false);
    }
  }) satisfies CatalogActionHandler,

  /**
   * The approval queue is loaded separately because its read is stricter than the drafts read: listing tasks needs
   * `content:draft_write`, while reviewing drafts needs any draft-kind permission. A reviewer without the former must
   * still get the drafts surface, so a refusal here degrades one section instead of blanking the panel.
   */
  loadAgentApprovalQueue: (async (params, setState) => {
    const { cursor, cursors } = (params ?? {}) as {
      cursor?: string | null;
      cursors?: Array<string | null>;
    };
    setState(ADMIN_STATE.agentReview.approvalsLoading, true);
    setState(ADMIN_STATE.agentReview.approvalsError, null);
    try {
      await refreshApprovalQueue(
        setState,
        cursor ?? null,
        Array.isArray(cursors) && cursors.length > 0 ? cursors : [null],
      );
    } catch (error) {
      setState(ADMIN_STATE.agentReview.approvalQueue, []);
      setState(ADMIN_STATE.agentReview.approvalQueueNextCursor, null);
      setState(ADMIN_STATE.agentReview.approvalQueueCursors, [null]);
      setState(ADMIN_STATE.agentReview.approvals, {});
      setState(ADMIN_STATE.agentReview.approvalsError, message(error));
    } finally {
      setState(ADMIN_STATE.agentReview.approvalsLoading, false);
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
    try {
      const [budget, stored, switches, registry] = await Promise.allSettled([
        loadAgentBudget(),
        fetchAgentPolicies(),
        fetchAgentKillSwitches(100),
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
      if (switches.status === "fulfilled") {
        setState(ADMIN_STATE.agentPolicy.killSwitches, switches.value.items);
        setState(ADMIN_STATE.agentPolicy.killSwitchesNextCursor, switches.value.nextCursor);
        setState(ADMIN_STATE.agentPolicy.killSwitchesCursors, [null]);
      } else {
        setState(ADMIN_STATE.agentPolicy.killSwitches, []);
        setState(ADMIN_STATE.agentPolicy.killSwitchesNextCursor, null);
        setState(ADMIN_STATE.agentPolicy.killSwitchesCursors, [null]);
        setState(ADMIN_STATE.agentPolicy.killSwitchesError, message(switches.reason));
      }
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
    const { cursor, cursors } = (params ?? {}) as {
      cursor?: string | null;
      cursors?: Array<string | null>;
    };
    const history = Array.isArray(cursors) && cursors.length > 0 ? cursors : [null];
    setState(ADMIN_STATE.agentPolicy.killSwitchesError, null);
    try {
      const page = await fetchAgentKillSwitches(100, cursor ?? null);
      setState(ADMIN_STATE.agentPolicy.killSwitches, page.items);
      setState(ADMIN_STATE.agentPolicy.killSwitchesNextCursor, page.nextCursor);
      setState(ADMIN_STATE.agentPolicy.killSwitchesCursors, history);
    } catch (error) {
      setState(ADMIN_STATE.agentPolicy.killSwitches, []);
      setState(ADMIN_STATE.agentPolicy.killSwitchesNextCursor, null);
      setState(ADMIN_STATE.agentPolicy.killSwitchesCursors, [null]);
      setState(ADMIN_STATE.agentPolicy.killSwitchesError, message(error));
    }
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
    const page = await fetchAgentKillSwitches(100);
    setState(ADMIN_STATE.agentPolicy.killSwitches, page.items);
    setState(ADMIN_STATE.agentPolicy.killSwitchesNextCursor, page.nextCursor);
    setState(ADMIN_STATE.agentPolicy.killSwitchesCursors, [null]);
  }) satisfies CatalogActionHandler,
};
