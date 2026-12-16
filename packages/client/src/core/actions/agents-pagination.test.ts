import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchRegisteredAgents: vi.fn(),
  fetchAgentTasks: vi.fn(),
  fetchToolApprovals: vi.fn(),
}));

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchRegisteredAgents: mocks.fetchRegisteredAgents,
    fetchAgentTasks: mocks.fetchAgentTasks,
    fetchToolApprovals: mocks.fetchToolApprovals,
  };
});

import { agentActions, resetAgentsPagersForTests } from "./agents";

const AGENTS = ADMIN_STATE.agents;

function page(items: Array<Record<string, unknown>>, nextCursor: string | null) {
  return { items, nextCursor };
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: resolve as (value: T) => void };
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

describe("agent registry and task pagers", () => {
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
    mocks.fetchAgentTasks.mockResolvedValue(page([{ id: "t1" }], "tasks-2"));
    const { state, setState } = harness();
    await agentActions.loadAgentsAdmin({}, setState);

    await agentActions.nextAgentRegistryPage({}, setState);

    expect(registryCalls).toBe(2);
    expect(state[AGENTS.registry]).toEqual([{ id: "r1" }]);
    expect(state[AGENTS.registryNextCursor]).toBe("registry-2");
    expect(state[AGENTS.registryCursors]).toEqual([null]);
    expect(state[AGENTS.registryError]).toBe("registry down");
  });
});

describe("agent task approvals pagination", () => {
  it("keeps the current approvals page and history when Next fails", async () => {
    mocks.fetchToolApprovals.mockImplementation(
      async (_taskId: string, _limit?: number, cursor?: string | null) => {
        if (cursor === null) return page([{ id: "a1", taskId: "t1" }], "approvals-2");
        throw new Error("approvals down");
      },
    );
    const { state, setState } = harness();
    await agentActions.loadAgentTaskApprovals({ taskId: "t1" }, setState);

    await agentActions.nextAgentTaskApprovalsPage({}, setState);

    expect(state[AGENTS.taskApprovals]).toEqual([{ id: "a1", taskId: "t1" }]);
    expect(state[AGENTS.taskApprovalsNextCursor]).toBe("approvals-2");
    expect(state[AGENTS.taskApprovalsCursors]).toEqual([null]);
    expect(state[AGENTS.taskApprovalsError]).toBe("approvals down");
  });

  it("switches task and ignores the previous task's late response", async () => {
    const oldResponse = deferred<ReturnType<typeof page>>();
    mocks.fetchToolApprovals.mockImplementation((taskId: string) =>
      taskId === "t1"
        ? oldResponse.promise
        : Promise.resolve(page([{ id: "a2", taskId: "t2" }], null)),
    );
    const { state, setState } = harness();

    const stale = agentActions.loadAgentTaskApprovals({ taskId: "t1" }, setState);
    await agentActions.loadAgentTaskApprovals({ taskId: "t2" }, setState);
    oldResponse.resolve(page([{ id: "a1", taskId: "t1" }], "old-cursor"));
    await stale;

    expect(state[AGENTS.taskApprovals]).toEqual([{ id: "a2", taskId: "t2" }]);
    expect(state[AGENTS.taskApprovalsNextCursor]).toBeNull();
    expect(state[AGENTS.taskApprovalsCursors]).toEqual([null]);
  });
});
