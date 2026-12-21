import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchAgentKillSwitches: vi.fn(),
}));

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchAgentKillSwitches: mocks.fetchAgentKillSwitches,
  };
});

import { agentReviewActions, resetAgentReviewPagersForTests } from "./agent-review";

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

describe("agent policy kill-switch pager", () => {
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
});
