import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  apiFetchDataParsed: vi.fn(),
  fetchAgentTasks: vi.fn(),
  fetchAgentReviewQueueCounts: vi.fn(),
}));

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    apiFetchDataParsed: mocks.apiFetchDataParsed,
  };
});

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchAgentTasks: mocks.fetchAgentTasks,
    fetchAgentReviewQueueCounts: mocks.fetchAgentReviewQueueCounts,
  };
});

vi.mock("@noname/extensions/admin-panels", () => ({
  extensionOverviewProbes: () => [],
}));

import { overviewActions } from "./overview";

const OVERVIEW = {
  attentionState: "ok",
  attention: [],
  partialError: false,
  setupState: "ok",
  setup: [],
  metricsState: "unavailable",
  metrics: [],
  activityState: "unavailable",
  activity: [],
  scheduledState: "unavailable",
  scheduled: [],
  backlogState: "unavailable",
  backlog: null,
  status: null,
};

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
  mocks.apiFetchDataParsed.mockResolvedValue(OVERVIEW);
  mocks.fetchAgentTasks.mockResolvedValue({
    items: [{ id: "task-1", status: "awaiting_approval" }],
    nextCursor: null,
  });
  mocks.fetchAgentReviewQueueCounts.mockResolvedValue({
    needsMyReview: 0,
    waitingOnSomeoneElse: 0,
    readyToApply: 0,
    actionable: 0,
  });
});

describe("dashboard overview attention links", () => {
  it("sends runs waiting for approval to the filtered run history, not the draft review queue", async () => {
    const { state, setState } = harness();

    await overviewActions.loadAdminOverview({}, setState);

    const data = state[ADMIN_STATE.overview.data] as {
      attention: Array<{ id: string; href: string }>;
    };
    expect(data.attention.find((item) => item.id === "agents_awaiting")?.href).toBe(
      "/admin/settings/agents/runs?status=awaiting_approval",
    );
  });

  it("shows the exact actionable review-queue count beyond 50 and never a capped marker", async () => {
    mocks.fetchAgentReviewQueueCounts.mockResolvedValue({
      needsMyReview: 53,
      waitingOnSomeoneElse: 0,
      readyToApply: 2,
      actionable: 55,
    });
    const { state, setState } = harness();

    await overviewActions.loadAdminOverview({}, setState);

    const data = state[ADMIN_STATE.overview.data] as {
      attention: Array<{ id: string; count: number; hasMore?: boolean; href: string }>;
    };
    expect(data.attention.find((item) => item.id === "agent_reviews")).toEqual({
      id: "agent_reviews",
      count: 55,
      hasMore: false,
      href: "/admin/settings/agents/review",
    });
    expect(mocks.fetchAgentReviewQueueCounts).toHaveBeenCalledTimes(1);
  });
});
