import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchRegisteredAgents: vi.fn(),
  fetchAgentTasks: vi.fn(),
  registerAgent: vi.fn(),
}));

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchRegisteredAgents: mocks.fetchRegisteredAgents,
    fetchAgentTasks: mocks.fetchAgentTasks,
    registerAgent: mocks.registerAgent,
  };
});

import { agentActions, resetAgentsPagersForTests } from "./agents";

const AGENTS = ADMIN_STATE.agents;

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
  resetAgentsPagersForTests();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("agent registry and run-history pagers", () => {
  it("keeps both lists and their history when a task Next fails", async () => {
    let taskCalls = 0;
    mocks.fetchRegisteredAgents.mockImplementation(
      async (_limit?: number, _cursor?: string | null, filters?: { mine?: boolean }) =>
        filters?.mine ? page([], null) : page([{ id: "r1" }], "registry-2"),
    );
    mocks.fetchAgentTasks.mockImplementation(async () => {
      taskCalls += 1;
      if (taskCalls === 1) return page([{ id: "t1" }], "tasks-2");
      if (taskCalls === 2) return page([{ id: "t2" }], "tasks-3");
      throw new Error("tasks down");
    });
    const { state, setState } = harness();

    await agentActions.loadAgentsAdmin({}, setState);
    await agentActions.loadAgentRunHistory({}, setState);
    await agentActions.nextAgentTasksPage({}, setState);
    expect(state[AGENTS.tasksCursors]).toEqual([null, "tasks-2"]);
    expect(state[AGENTS.registryCursors]).toEqual([null]);

    await agentActions.nextAgentTasksPage({}, setState);

    expect(state[AGENTS.tasks]).toEqual([{ id: "t2" }]);
    expect(state[AGENTS.tasksNextCursor]).toBe("tasks-3");
    expect(state[AGENTS.tasksCursors]).toEqual([null, "tasks-2"]);
    expect(state[AGENTS.tasksError]).toBe("tasks down");
    // The registry pager is an independent instance and was not touched by the task navigation.
    expect(state[AGENTS.registry]).toEqual([{ id: "r1" }]);
    expect(state[AGENTS.registryNextCursor]).toBe("registry-2");
    expect(state[AGENTS.registryCursors]).toEqual([null]);
  });

  it("passes the awaiting_approval filter to the task read and resets when it changes", async () => {
    mocks.fetchRegisteredAgents.mockResolvedValue(page([], null));
    mocks.fetchAgentTasks.mockResolvedValue(page([], null));
    const { setState } = harness();

    await agentActions.loadAgentRunHistory({ status: "awaiting_approval" }, setState);
    expect(mocks.fetchAgentTasks.mock.calls.at(-1)?.[0]).toBe("awaiting_approval");

    await agentActions.loadAgentRunHistory({}, setState);
    expect(mocks.fetchAgentTasks.mock.calls.at(-1)?.[0]).toBeUndefined();
  });

  it("does not add registry history when a registry Next fails", async () => {
    let registryCalls = 0;
    mocks.fetchRegisteredAgents.mockImplementation(
      async (_limit?: number, cursor?: string | null, filters?: { mine?: boolean }) => {
        if (filters?.mine) return page([], null);
        registryCalls += 1;
        if (cursor === null) return page([{ id: "r1" }], "registry-2");
        throw new Error("registry down");
      },
    );
    const { state, setState } = harness();
    await agentActions.loadAgentsAdmin({}, setState);

    await agentActions.nextAgentRegistryPage({}, setState);

    expect(registryCalls).toBe(2);
    expect(state[AGENTS.registry]).toEqual([{ id: "r1" }]);
    expect(state[AGENTS.registryNextCursor]).toBe("registry-2");
    expect(state[AGENTS.registryCursors]).toEqual([null]);
    expect(state[AGENTS.registryError]).toBe("registry down");
  });

  it("clears an ownership-probe error when a later probe succeeds", async () => {
    let probes = 0;
    mocks.fetchRegisteredAgents.mockImplementation(
      async (_limit?: number, _cursor?: string | null, filters?: { mine?: boolean }) => {
        if (!filters?.mine) return page([{ id: "r1" }], null);
        probes += 1;
        if (probes === 1) throw new Error("probe down");
        return page([], null);
      },
    );
    mocks.registerAgent.mockResolvedValue({ id: "agent-1" });
    const { state, setState } = harness();

    await agentActions.registerAgent(
      { slug: "copy-assistant", agentType: "site_builder" },
      setState,
    );
    expect(state[AGENTS.error]).toBe("probe down");

    await agentActions.registerAgent(
      { slug: "copy-assistant", agentType: "site_builder" },
      setState,
    );
    expect(state[AGENTS.error]).toBeNull();
  });
});
