import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchAgentKillSwitches: vi.fn(),
  fetchAgentPolicies: vi.fn(),
}));

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchAgentKillSwitches: mocks.fetchAgentKillSwitches,
    fetchAgentPolicies: mocks.fetchAgentPolicies,
  };
});

import { agentReviewActions } from "./agent-review";

const POLICY = ADMIN_STATE.agentPolicy;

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
  vi.clearAllMocks();
});

describe("agent run controls and action limits reads", () => {
  it("loads action limits without reading the stop-switch table", async () => {
    mocks.fetchAgentPolicies.mockResolvedValue({ automation: { actionsPerRun: 10 } });
    const { state, setState } = harness();

    await agentReviewActions.loadAgentPolicy({}, setState);

    expect(state[POLICY.storedPolicies]).toEqual({ automation: { actionsPerRun: 10 } });
    expect(state[POLICY.loading]).toBe(false);
    expect(mocks.fetchAgentKillSwitches).not.toHaveBeenCalled();
  });

  it("records a run-control read failure and clears the loading flag", async () => {
    mocks.fetchAgentKillSwitches.mockRejectedValueOnce(new Error("switches down"));
    const { state, setState } = harness();

    await agentReviewActions.loadAgentRunControls({}, setState);

    expect(state[POLICY.killSwitchesError]).toBe("switches down");
    expect(state[POLICY.killSwitchesLoading]).toBe(false);
  });
});
