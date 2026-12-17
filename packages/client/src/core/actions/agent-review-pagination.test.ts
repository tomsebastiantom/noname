import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchAgentDrafts: vi.fn(),
  fetchAgentTasks: vi.fn(),
  fetchToolApprovals: vi.fn(),
  fetchAgentKillSwitches: vi.fn(),
}));

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchAgentDrafts: mocks.fetchAgentDrafts,
    fetchAgentTasks: mocks.fetchAgentTasks,
    fetchToolApprovals: mocks.fetchToolApprovals,
    fetchAgentKillSwitches: mocks.fetchAgentKillSwitches,
  };
});

import { agentReviewActions, resetAgentReviewPagersForTests } from "./agent-review";

const REVIEW = ADMIN_STATE.agentReview;
const POLICY = ADMIN_STATE.agentPolicy;

function page(items: Array<Record<string, unknown>>, nextCursor: string | null) {
  return { items, nextCursor };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  resetAgentReviewPagersForTests();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("agent review pagers", () => {
  it("keeps the draft page and history when Next fails", async () => {
    mocks.fetchAgentDrafts
      .mockResolvedValueOnce(page([{ id: "d1" }], "drafts-2"))
      .mockRejectedValueOnce(new Error("drafts down"));
    const { state, setState } = harness();

    await agentReviewActions.loadAgentReview({}, setState);
    await agentReviewActions.nextAgentDraftsPage({}, setState);

    expect(state[REVIEW.drafts]).toEqual([{ id: "d1" }]);
    expect(state[REVIEW.draftsNextCursor]).toBe("drafts-2");
    expect(state[REVIEW.draftsCursors]).toEqual([null]);
    expect(state[REVIEW.error]).toBe("drafts down");
  });

  it("keeps the approval queue, its per-run decisions and history when Next fails", async () => {
    mocks.fetchAgentTasks.mockImplementation(
      async (_status?: string, _limit?: number, cursor?: string | null) => {
        if (cursor === null) return page([{ id: "t1" }], "queue-2");
        throw new Error("queue down");
      },
    );
    mocks.fetchToolApprovals.mockResolvedValue(page([{ id: "a1", tool: "x" }], null));
    const { state, setState } = harness();

    await agentReviewActions.loadAgentApprovalQueue({}, setState);
    const firstApprovals = state[REVIEW.approvals];
    await agentReviewActions.nextAgentApprovalQueuePage({}, setState);

    expect(state[REVIEW.approvalQueue]).toEqual([{ id: "t1" }]);
    expect(state[REVIEW.approvalQueueNextCursor]).toBe("queue-2");
    expect(state[REVIEW.approvalQueueCursors]).toEqual([null]);
    expect(state[REVIEW.approvals]).toEqual(firstApprovals);
    expect(state[REVIEW.approvalsError]).toBe("queue down");
  });

  it("keeps the kill-switch page and history when Next fails", async () => {
    mocks.fetchAgentKillSwitches
      .mockResolvedValueOnce(page([{ id: "k1" }], "switches-2"))
      .mockRejectedValueOnce(new Error("switches down"));
    const { state, setState } = harness();

    await agentReviewActions.loadAgentPolicyKillSwitches({}, setState);
    await agentReviewActions.nextAgentKillSwitchesPage({}, setState);

    expect(state[POLICY.killSwitches]).toEqual([{ id: "k1" }]);
    expect(state[POLICY.killSwitchesNextCursor]).toBe("switches-2");
    expect(state[POLICY.killSwitchesCursors]).toEqual([null]);
    expect(state[POLICY.killSwitchesError]).toBe("switches down");
  });

  it("appends the next per-run approvals page and only drops the cursor when it is exhausted", async () => {
    mocks.fetchAgentTasks.mockResolvedValue(page([{ id: "t1" }], null));
    mocks.fetchToolApprovals
      .mockResolvedValueOnce(page([{ id: "a1", tool: "x" }], "approvals-2"))
      .mockResolvedValueOnce(page([{ id: "a1", tool: "x" }, { id: "a2", tool: "y" }], null))
      .mockRejectedValueOnce(new Error("approvals down"));
    const { state, setState } = harness();

    await agentReviewActions.loadAgentApprovalQueue({}, setState);
    expect(state[REVIEW.approvalDecisionNextCursors]).toEqual({ t1: "approvals-2" });
    expect(mocks.fetchToolApprovals).toHaveBeenCalledWith("t1", 100, undefined, expect.anything());

    await agentReviewActions.loadMoreAgentTaskApprovals({ taskId: "t1" }, setState);
    expect(mocks.fetchToolApprovals).toHaveBeenLastCalledWith("t1", 100, "approvals-2");
    expect(state[REVIEW.approvals]).toEqual({
      t1: [
        { id: "a1", tool: "x" },
        { id: "a2", tool: "y" },
      ],
    });
    expect(state[REVIEW.approvalDecisionNextCursors]).toEqual({ t1: null });

    // A failed explicit load-more keeps the rows and the cursor for retry.
    mocks.fetchToolApprovals.mockReset();
    mocks.fetchToolApprovals
      .mockResolvedValueOnce(page([{ id: "a1", tool: "x" }], "approvals-2"))
      .mockRejectedValueOnce(new Error("approvals down"));
    resetAgentReviewPagersForTests();
    await agentReviewActions.loadAgentApprovalQueue({}, setState);
    await agentReviewActions.loadMoreAgentTaskApprovals({ taskId: "t1" }, setState);
    expect(state[REVIEW.approvalDecisionNextCursors]).toEqual({ t1: "approvals-2" });
    expect(state[REVIEW.approvals]).toEqual({ t1: [{ id: "a1", tool: "x" }] });
    expect(state[REVIEW.approvalsError]).toBe("approvals down");
  });
});
