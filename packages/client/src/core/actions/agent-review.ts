import type { AgentPolicy } from "@noname/contracts";
import {
  type AgentDraft,
  applyAgentDraft,
  approveAgentDraft,
  fetchAgentDraft,
  fetchAgentDrafts,
  fetchAgentKillSwitches,
  fetchAgentPolicies,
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
 * The draft statuses a reviewer still has to act on.
 *
 * `draft` needs approve/reject; `approved` still needs apply or reject. Applied/rejected are history, and listing them
 * as "pending" would make the queue look like work nobody did.
 */
const REVIEW_STATUSES = ["draft", "approved"] as const;

async function refreshDrafts(setState: CatalogSetState): Promise<void> {
  const lists = await Promise.all(
    REVIEW_STATUSES.map((status) => fetchAgentDrafts({ status, limit: 100 })),
  );
  setState(ADMIN_STATE.agentReview.drafts, lists.flat());
}

/**
 * The parked-run queue and, per run, the decisions already recorded (SRV-EX-08).
 *
 * One read per parked run is what makes the surface actionable: the approval row is per `(task, tool)`, so a run's
 * pending tools cannot be derived from the run alone.
 */
async function refreshApprovalQueue(setState: CatalogSetState): Promise<void> {
  const tasks = await fetchAgentTasks("awaiting_approval");
  const decisions = await Promise.all(
    tasks.map(async (task) => [task.id, await fetchToolApprovals(task.id)] as const),
  );
  setState(ADMIN_STATE.agentReview.approvalQueue, tasks);
  setState(ADMIN_STATE.agentReview.approvals, Object.fromEntries(decisions));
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

export const agentReviewActions = {
  loadAgentReview: (async (_params, setState) => {
    setState(ADMIN_STATE.agentReview.loading, true);
    setState(ADMIN_STATE.agentReview.error, null);
    try {
      await refreshDrafts(setState);
    } catch (error) {
      setState(ADMIN_STATE.agentReview.drafts, []);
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
  loadAgentApprovalQueue: (async (_params, setState) => {
    setState(ADMIN_STATE.agentReview.approvalsLoading, true);
    setState(ADMIN_STATE.agentReview.approvalsError, null);
    try {
      await refreshApprovalQueue(setState);
    } catch (error) {
      setState(ADMIN_STATE.agentReview.approvalQueue, []);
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
    // Approving the last outstanding tool resumes the run server-side and enqueues it, so the Queue row can leave.
    await refreshApprovalQueue(setState);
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
        fetchAgentKillSwitches(),
        fetchRegisteredAgents(),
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
        setState(ADMIN_STATE.agentPolicy.killSwitches, switches.value);
      } else {
        setState(ADMIN_STATE.agentPolicy.killSwitches, []);
        setState(ADMIN_STATE.agentPolicy.killSwitchesError, message(switches.reason));
      }
      // The registry is a label source (agent id → name) and the per-agent `paused` flag; a refusal degrades labels,
      // never the numbers.
      setState(
        ADMIN_STATE.agentPolicy.registry,
        registry.status === "fulfilled" ? registry.value : [],
      );
    } finally {
      setState(ADMIN_STATE.agentPolicy.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveAgentPolicy: (async (params, setState) => {
    const { agentType, policy } = params as {
      agentType: string;
      /** `null` clears this type's override so it falls back to the org policy (the settings route's two-level merge). */
      policy: AgentPolicy | null;
    };
    const saved = await saveAgentPolicies({ [agentType]: policy });
    setState(ADMIN_STATE.agentPolicy.storedPolicies, saved);
    // The effective map is what the guard enforces; re-read it so the panel cannot show the pre-save number. The save has
    // already committed — a failed refresh is reported by the next load, not as a failed save the operator retries.
    try {
      setState(ADMIN_STATE.agentPolicy.budget, await loadAgentBudget());
    } catch {
      // Deliberate: keep the previous effective map until the next loadAgentPolicy.
    }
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
    setState(ADMIN_STATE.agentPolicy.killSwitches, await fetchAgentKillSwitches());
  }) satisfies CatalogActionHandler,
};
