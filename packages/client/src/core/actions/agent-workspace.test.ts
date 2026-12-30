import type {
  AgentApprovalRequestDto,
  AgentAuthoritySummaryDto,
  AgentReviewQueueEntry,
  AgentRunReviewDto,
  AgentTaskDto,
} from "@noname/contracts";
import { createStateStore } from "@json-render/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  fetchAgentAuthority: vi.fn(),
  fetchRegisteredAgents: vi.fn(),
  fetchAgentReviewQueue: vi.fn(),
  fetchAgentReviewQueueCounts: vi.fn(),
  fetchAgentTaskById: vi.fn(),
  fetchAgentApprovalRequests: vi.fn(),
  fetchAgentRunReview: vi.fn(),
  decideAgentApprovalRequest: vi.fn(),
  createAgentTask: vi.fn(),
  applyAgentRunDrafts: vi.fn(),
  requestAgentRunReview: vi.fn(),
  publishAgentPage: vi.fn(),
  approveAgentDraft: vi.fn(),
  applyAgentDraft: vi.fn(),
  rejectAgentDraft: vi.fn(),
  readSessionSnapshot: vi.fn(),
  fetchLlmComposerEligibility: vi.fn(),
  resolvePageAddress: vi.fn(),
}));

vi.mock("../../auth/agents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/agents")>();
  return {
    ...actual,
    fetchAgentAuthority: mocks.fetchAgentAuthority,
    fetchRegisteredAgents: mocks.fetchRegisteredAgents,
    fetchAgentReviewQueue: mocks.fetchAgentReviewQueue,
    fetchAgentReviewQueueCounts: mocks.fetchAgentReviewQueueCounts,
    fetchAgentTaskById: mocks.fetchAgentTaskById,
    fetchAgentApprovalRequests: mocks.fetchAgentApprovalRequests,
    fetchAgentRunReview: mocks.fetchAgentRunReview,
    decideAgentApprovalRequest: mocks.decideAgentApprovalRequest,
    createAgentTask: mocks.createAgentTask,
    applyAgentRunDrafts: mocks.applyAgentRunDrafts,
    requestAgentRunReview: mocks.requestAgentRunReview,
    publishAgentPage: mocks.publishAgentPage,
    approveAgentDraft: mocks.approveAgentDraft,
    applyAgentDraft: mocks.applyAgentDraft,
    rejectAgentDraft: mocks.rejectAgentDraft,
  };
});

vi.mock("../../auth/session-snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/session-snapshot")>();
  return { ...actual, readSessionSnapshot: mocks.readSessionSnapshot };
});

vi.mock("../../auth/llm-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/llm-settings")>();
  return { ...actual, fetchLlmComposerEligibility: mocks.fetchLlmComposerEligibility };
});

vi.mock("../../data/page-address", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/page-address")>();
  return { ...actual, resolvePageAddress: mocks.resolvePageAddress };
});

import { agentWorkspaceActions, resetAgentReviewQueuePagerForTests } from "./agent-workspace";

const AUTHORITY: AgentAuthoritySummaryDto = {
  agentType: "site_builder",
  actor: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
  allowedTools: ["readContentInventory", "generateLayoutDraft", "generateContentDraft"],
  canPropose: true,
  canApply: { layout: true, content: false },
  cannot: [{ kind: "content", reason: "requires content:draft_write" }],
};

const AGENT = {
  id: "agent-1",
  orgId: "org-1",
  slug: "site-builder",
  label: "Site builder",
  ownerUserId: "user-1",
  zitadelAgentUserId: null,
  allowedTools: ["generateLayoutDraft"],
  agentType: "site_builder",
  createdAt: "2026-12-21T00:00:00.000Z",
};

const TASK: AgentTaskDto = {
  id: "run-1",
  orgId: "org-1",
  type: "orchestrate",
  status: "completed",
  prompt: "Build a landing page for a yoga studio.",
  input: {},
  output: null,
  error: null,
  model: null,
  providerId: null,
  credentialId: null,
  funding: null,
  tokens: null,
  heartbeatAt: null,
  usageBudgetState: null,
  killSwitch: null,
  registeredAgentId: "agent-1",
  createdBy: null,
  approvedBy: null,
  rejectedBy: null,
  createdAt: "2026-12-21T10:00:00.000Z",
  updatedAt: "2026-12-21T10:01:00.000Z",
};

const ELIGIBILITY = {
  orgId: "org-1",
  userId: "user-1",
  agentType: "site_builder",
  channel: "worker",
  models: [
    {
      model: { providerId: "prov-openai", modelId: "gpt-a" },
      displayName: "GPT A",
      providerName: "OpenAI",
      providerKind: "openai_compatible" as const,
      funding: ["platform" as const],
      isDefault: true,
      credentialChoices: [],
    },
  ],
  defaultModel: { providerId: "prov-openai", modelId: "gpt-a" },
  defaultCredentialId: null,
  fundingPreference: "platform" as const,
  blocked: null,
  defaultIssue: null,
};

function draft(overrides: Record<string, unknown> = {}) {
  return {
    id: "draft-1",
    kind: "layout",
    operation: "create",
    status: "draft",
    validated: true,
    summary: "Landing page",
    appliedRef: null,
    title: "Home",
    locale: "en-US",
    target: "home",
    applyPermission: "layout:draft_write",
    canApprove: true,
    canApply: true,
    createdAt: "2026-12-21T09:00:00.000Z",
    appliedBy: null,
    diff: null,
    ...overrides,
  };
}

function review(overrides: Partial<AgentRunReviewDto> = {}): AgentRunReviewDto {
  return {
    run: { id: "run-1", status: "completed" },
    drafts: [draft() as never],
    canApplyAll: true,
    canPublishPage: false,
    canPreviewPage: false,
    review: {
      requested: false,
      requestId: null,
      status: null,
      requestedBy: null,
      requestedAt: null,
      note: null,
    },
    ...overrides,
  };
}

function approvalRequest(
  overrides: Partial<AgentApprovalRequestDto> = {},
): AgentApprovalRequestDto {
  return {
    id: "req-1",
    taskId: "run-1",
    runId: "run-1",
    status: "pending",
    createdAt: "2026-12-21T10:00:00.000Z",
    expiresAt: null,
    resolvedAt: null,
    items: [
      {
        id: "item-1",
        requestId: "req-1",
        tool: "patchLayoutDraft",
        toolCallId: "call_provider_1",
        argsHash: "sha256:abc",
        argsPreview: { layoutDocumentId: "doc-1" },
        effect: "live_write",
        decision: "pending",
        canDecide: true,
        reason: null,
        decidedBy: null,
        decidedAt: null,
      },
    ],
    canDecide: true,
    ...overrides,
  };
}

function queueEntry(overrides: Partial<AgentReviewQueueEntry> = {}): AgentReviewQueueEntry {
  return {
    id: "review-1",
    runId: "run-1",
    runStatus: "completed",
    requestedBy: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
    requestedAt: "2026-12-21T10:00:00.000Z",
    note: "Please review",
    drafts: [draft() as never],
    canReview: true,
    canApplyAll: true,
    section: "needs_my_review",
    provenance: {
      agentId: "agent-1",
      agentName: "Site builder",
      agentType: "site_builder",
      model: "gpt-a",
      sources: null,
    },
    ...overrides,
  };
}

function harness(initial: Record<string, unknown> = {}) {
  const store = createStateStore({});
  for (const [path, value] of Object.entries(initial)) store.set(path, value);
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
      store.set(path, value);
    },
    // json-render hands handlers the nested snapshot, not the flat write capture above.
    snapshot: () => store.getSnapshot(),
  };
}

function useDefaultWires(): void {
  mocks.fetchAgentAuthority.mockResolvedValue(AUTHORITY);
  mocks.fetchRegisteredAgents.mockResolvedValue({ items: [AGENT], nextCursor: null });
  mocks.fetchAgentReviewQueue.mockResolvedValue({
    items: [queueEntry()],
    nextCursor: null,
  });
  mocks.fetchAgentReviewQueueCounts.mockResolvedValue({
    needsMyReview: 1,
    waitingOnSomeoneElse: 0,
    readyToApply: 0,
    actionable: 1,
  });
  mocks.fetchAgentTaskById.mockResolvedValue(TASK);
  mocks.fetchAgentApprovalRequests.mockResolvedValue([]);
  mocks.fetchAgentRunReview.mockResolvedValue(review());
  mocks.decideAgentApprovalRequest.mockResolvedValue({
    request: approvalRequest({ status: "resolved" }),
    resumed: true,
  });
  mocks.createAgentTask.mockResolvedValue(TASK);
  mocks.applyAgentRunDrafts.mockResolvedValue({
    results: [{ draftId: "draft-1", ok: true, draft: null, error: null }],
  });
  mocks.requestAgentRunReview.mockResolvedValue({
    id: "review-1",
    runId: "run-1",
    draftIds: ["draft-1"],
    requestedBy: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
    requestedAt: "2026-12-21T10:00:00.000Z",
    status: "open",
    note: null,
  });
  mocks.publishAgentPage.mockResolvedValue({
    runId: "run-1",
    path: "/pottery",
    locale: "en-US",
    layoutId: "layout-doc",
    layoutRef: "pottery",
    contentRef: "product:content-doc",
    routeId: "route-1",
    layoutPublished: true,
    contentPublished: true,
  });
  mocks.approveAgentDraft.mockResolvedValue({});
  mocks.applyAgentDraft.mockResolvedValue({});
  mocks.rejectAgentDraft.mockResolvedValue({});
  mocks.readSessionSnapshot.mockRejectedValue(new Error("no session"));
  mocks.fetchLlmComposerEligibility.mockResolvedValue(ELIGIBILITY);
  mocks.resolvePageAddress.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetAgentReviewQueuePagerForTests();
  useDefaultWires();
});

describe("Start card", () => {
  it("loads the server authority and runnable agent without reading the review queue", async () => {
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentLauncher({}, setState);
    await Promise.resolve();

    expect(state[ADMIN_STATE.agentLaunch.authority]).toEqual(AUTHORITY);
    expect(state[ADMIN_STATE.agentLaunch.blockCode]).toBe("none");
    expect(mocks.fetchAgentReviewQueue).not.toHaveBeenCalled();
    expect(mocks.fetchAgentAuthority).toHaveBeenCalledWith("site_builder");
  });

  it("blocks a user without a proposal path with the server's exact reason", async () => {
    mocks.fetchAgentAuthority.mockResolvedValue({
      ...AUTHORITY,
      allowedTools: [],
      canPropose: false,
      canApply: {},
      cannot: [{ kind: "start", reason: "none of this agent's tools are within your permissions" }],
    });
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentLauncher({}, setState);

    expect(state[ADMIN_STATE.agentLaunch.blockCode]).toBe("no_authority");
    expect(state[ADMIN_STATE.agentLaunch.serverReason]).toBe(
      "none of this agent's tools are within your permissions",
    );
    expect(mocks.createAgentTask).not.toHaveBeenCalled();
  });

  it("blocks when no site_builder agent is registered", async () => {
    mocks.fetchRegisteredAgents.mockResolvedValue({ items: [], nextCursor: null });
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentLauncher({}, setState);

    expect(state[ADMIN_STATE.agentLaunch.blockCode]).toBe("no_agent");
  });

  it("finds a runnable agent beyond the first registry page instead of reporting none", async () => {
    mocks.fetchRegisteredAgents
      .mockResolvedValueOnce({
        items: [{ ...AGENT, id: "other-agent", agentType: "automation" }],
        nextCursor: "registry-page-2",
      })
      .mockResolvedValueOnce({ items: [AGENT], nextCursor: null });
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentLauncher({}, setState);

    expect(state[ADMIN_STATE.agentLaunch.blockCode]).toBe("none");
    expect(mocks.fetchRegisteredAgents).toHaveBeenCalledWith(100, "registry-page-2");
  });

  it("does not offer someone else's agent to a non-owner; agent:manage may run it", async () => {
    mocks.fetchRegisteredAgents.mockResolvedValue({
      items: [{ ...AGENT, ownerUserId: "user-2" }],
      nextCursor: null,
    });
    const { state: blocked, setState: setBlocked } = harness();
    await agentWorkspaceActions.loadAgentLauncher({}, setBlocked);
    expect(blocked[ADMIN_STATE.agentLaunch.blockCode]).toBe("not_owned");

    mocks.readSessionSnapshot.mockResolvedValue({ permissions: ["agent:manage"] });
    const { state: allowed, setState: setAllowed } = harness();
    await agentWorkspaceActions.loadAgentLauncher({}, setAllowed);
    expect(allowed[ADMIN_STATE.agentLaunch.blockCode]).toBe("none");
  });

  it("keeps the server blocker for a reviewer who cannot start", async () => {
    mocks.fetchAgentAuthority.mockResolvedValue({
      ...AUTHORITY,
      allowedTools: ["readDocument"],
      canPropose: false,
      canApply: {},
    });
    const { state, setState } = harness();
    await agentWorkspaceActions.loadAgentLauncher({}, setState);

    expect(state[ADMIN_STATE.agentLaunch.blockCode]).toBe("no_proposal");
    expect(mocks.fetchAgentReviewQueue).not.toHaveBeenCalled();
    expect(mocks.fetchRegisteredAgents).not.toHaveBeenCalled();
    expect(state[ADMIN_STATE.agentLaunch.error]).toBeNull();
  });

  it("treats a forbidden registry read as a missing-permission blocker, not an authority error", async () => {
    mocks.fetchRegisteredAgents.mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentLauncher({}, setState);

    expect(state[ADMIN_STATE.agentLaunch.blockCode]).toBe("registry_forbidden");
    expect(state[ADMIN_STATE.agentLaunch.error]).toBeNull();
    expect(mocks.fetchAgentReviewQueue).not.toHaveBeenCalled();
  });
});

describe("agent composer and start", () => {
  it("loads one catalogue type's authority and runnable agent", async () => {
    mocks.fetchLlmComposerEligibility.mockResolvedValue(ELIGIBILITY);
    const { state, setState } = harness();
    await agentWorkspaceActions.loadAgentCreate({ agentType: "site_builder" }, setState);

    expect(state[ADMIN_STATE.agentCreate.agentType]).toBe("site_builder");
    expect(state[ADMIN_STATE.agentCreate.authority]).toEqual(AUTHORITY);
    expect(state[ADMIN_STATE.agentCreate.agent]).toEqual(AGENT);
    expect(state[ADMIN_STATE.agentCreate.blockCode]).toBe("none");
    expect(mocks.fetchLlmComposerEligibility).toHaveBeenCalledWith({
      agentType: "site_builder",
      channel: "worker",
    });
    expect(state[ADMIN_STATE.agentCreate.eligibility]).toEqual(ELIGIBILITY);
    expect(state[ADMIN_STATE.agentCreate.eligibilityError]).toBeNull();
  });

  it("leaves the composer in the chooser state when no purpose is selected", async () => {
    const { state, setState } = harness();
    await agentWorkspaceActions.loadAgentCreate({}, setState);

    expect(state[ADMIN_STATE.agentCreate.agentType]).toBe("");
    expect(state[ADMIN_STATE.agentCreate.authority]).toBeNull();
    expect(state[ADMIN_STATE.agentCreate.agent]).toBeNull();
    expect(state[ADMIN_STATE.agentCreate.blockCode]).toBeNull();
    expect(state[ADMIN_STATE.agentCreate.loading]).toBe(false);
    expect(state[ADMIN_STATE.agentCreate.error]).toBeNull();
    expect(mocks.fetchAgentAuthority).not.toHaveBeenCalled();
    expect(mocks.fetchLlmComposerEligibility).not.toHaveBeenCalled();
  });

  it("reports an eligibility read failure without hiding the authority answer", async () => {
    mocks.fetchLlmComposerEligibility.mockRejectedValue(new Error("llm unavailable"));
    const { state, setState } = harness();
    await agentWorkspaceActions.loadAgentCreate({ agentType: "site_builder" }, setState);

    expect(state[ADMIN_STATE.agentCreate.agent]).toEqual(AGENT);
    expect(state[ADMIN_STATE.agentCreate.eligibility]).toBeNull();
    expect(state[ADMIN_STATE.agentCreate.eligibilityError]).toBe("llm unavailable");
  });

  it("starts the agent run as the human and hands the run workspace its mode", async () => {
    const { state, setState } = harness();
    await agentWorkspaceActions.startAgentRun(
      {
        agentType: "site_builder",
        registeredAgentId: "agent-1",
        prompt: "Build a landing page for a yoga studio.",
        mode: "review",
        model: { providerId: "prov-openai", modelId: "gpt-a" },
      },
      setState,
    );

    expect(mocks.createAgentTask).toHaveBeenCalledWith({
      type: "orchestrate",
      prompt: "Build a landing page for a yoga studio.",
      registeredAgentId: "agent-1",
      model: { providerId: "prov-openai", modelId: "gpt-a" },
    });
    expect(state[ADMIN_STATE.agentCreate.startedRunId]).toBe("run-1");
    expect(state[ADMIN_STATE.agentCreate.startedRequestReview]).toBe(true);
  });

  it("carries the confirmed page address on the run input", async () => {
    const { setState } = harness();
    await agentWorkspaceActions.startAgentRun(
      {
        agentType: "site_builder",
        registeredAgentId: "agent-1",
        prompt: "Build a landing page for a community pottery studio.",
        mode: "drafts",
        pageAddress: { path: "/community-pottery-studio", locale: "en-US" },
        model: { providerId: "prov-openai", modelId: "gpt-a" },
      },
      setState,
    );

    expect(mocks.createAgentTask).toHaveBeenCalledWith({
      type: "orchestrate",
      prompt: "Build a landing page for a community pottery studio.",
      registeredAgentId: "agent-1",
      model: { providerId: "prov-openai", modelId: "gpt-a" },
      input: { pageAddress: { path: "/community-pottery-studio", locale: "en-US" } },
    });
  });

  it("sends an explicit BYOK credential id top-level alongside the model", async () => {
    const { setState } = harness();
    await agentWorkspaceActions.startAgentRun(
      {
        registeredAgentId: "agent-1",
        prompt: "Build a landing page.",
        model: { providerId: "prov-openai", modelId: "gpt-a" },
        credentialId: "cred-byok-1",
      },
      setState,
    );

    expect(mocks.createAgentTask).toHaveBeenCalledWith({
      type: "orchestrate",
      prompt: "Build a landing page.",
      registeredAgentId: "agent-1",
      model: { providerId: "prov-openai", modelId: "gpt-a" },
      credentialId: "cred-byok-1",
    });
  });

  it("refuses to start without an agent or prompt", async () => {
    const { setState } = harness();
    await expect(agentWorkspaceActions.startAgentRun({ prompt: "x" }, setState)).rejects.toThrow(
      /No runnable agent/,
    );
    await expect(
      agentWorkspaceActions.startAgentRun(
        { registeredAgentId: "agent-1", prompt: "   " },
        setState,
      ),
    ).rejects.toThrow(/prompt is required/);
    await expect(
      agentWorkspaceActions.startAgentRun(
        { registeredAgentId: "agent-1", prompt: "Build it" },
        setState,
      ),
    ).rejects.toThrow(/Choose a model/);
    expect(mocks.createAgentTask).not.toHaveBeenCalled();
  });
});

describe("run workspace", () => {
  it("loads the task, grouped approvals and grouped draft review", async () => {
    mocks.fetchAgentApprovalRequests.mockResolvedValue([approvalRequest()]);
    const { state, setState, snapshot } = harness();

    await agentWorkspaceActions.loadAgentRunWorkspace({ runId: "run-1" }, setState, snapshot());

    expect(state[ADMIN_STATE.agentRun.task]).toEqual(TASK);
    expect(state[ADMIN_STATE.agentRun.approvals]).toHaveLength(1);
    expect(state[ADMIN_STATE.agentRun.review]).toEqual(review());
    expect(state[ADMIN_STATE.agentRun.loading]).toBe(false);
  });

  it("keeps the draft review when the run detail is forbidden for this viewer", async () => {
    mocks.fetchAgentTaskById.mockRejectedValue(new Error("Forbidden"));
    const { state, setState, snapshot } = harness();

    await agentWorkspaceActions.loadAgentRunWorkspace({ runId: "run-1" }, setState, snapshot());

    expect(state[ADMIN_STATE.agentRun.taskError]).toBe("Forbidden");
    expect(state[ADMIN_STATE.agentRun.review]).toEqual(review());
    expect(state[ADMIN_STATE.agentRun.task]).toBeNull();
  });

  it("has no approval park for a multi-tool proposal run", async () => {
    mocks.fetchAgentApprovalRequests.mockResolvedValue([]);
    mocks.fetchAgentRunReview.mockResolvedValue(
      review({
        drafts: [
          draft() as never,
          draft({
            id: "draft-2",
            kind: "content",
            applyPermission: "content:draft_write",
          }) as never,
        ],
      }),
    );
    const { state, setState, snapshot } = harness();

    await agentWorkspaceActions.loadAgentRunWorkspace({ runId: "run-1" }, setState, snapshot());

    expect(state[ADMIN_STATE.agentRun.approvals]).toEqual([]);
    expect((state[ADMIN_STATE.agentRun.review] as AgentRunReviewDto).drafts).toHaveLength(2);
  });

  it("keeps the loaded workspace when the nested snapshot already holds the same run id", async () => {
    const {
      state,
      setState: baseSetState,
      snapshot,
    } = harness({
      [ADMIN_STATE.agentRun.runId]: "run-1",
    });
    const writes: Array<[string, unknown]> = [];
    const setState = (path: string, value: unknown) => {
      writes.push([path, value]);
      baseSetState(path, value);
    };

    await agentWorkspaceActions.loadAgentRunWorkspace({ runId: "run-1" }, setState, snapshot());

    expect(writes).not.toContainEqual([ADMIN_STATE.agentRun.task, null]);
    expect(writes).not.toContainEqual([ADMIN_STATE.agentRun.review, null]);
    expect(state[ADMIN_STATE.agentRun.task]).toEqual(TASK);
    expect(state[ADMIN_STATE.agentRun.review]).toEqual(review());
  });
});

describe("effect approval decisions", () => {
  it("sends one grouped approve-all request and refreshes the run once", async () => {
    const { setState, snapshot } = harness();

    await agentWorkspaceActions.decideAgentApprovalRequest(
      { taskId: "run-1", requestId: "req-1", approveAll: true },
      setState,
      snapshot(),
    );

    expect(mocks.decideAgentApprovalRequest).toHaveBeenCalledTimes(1);
    expect(mocks.decideAgentApprovalRequest).toHaveBeenCalledWith("run-1", "req-1", {
      approveAll: true,
    });
    expect(mocks.fetchAgentTaskById).toHaveBeenCalledWith("run-1");
  });

  it("records a subset as explicit item decisions", async () => {
    const { setState, snapshot } = harness();
    const decisions = [{ itemId: "item-1", decision: "rejected" as const }];

    await agentWorkspaceActions.decideAgentApprovalRequest(
      { taskId: "run-1", requestId: "req-1", decisions },
      setState,
      snapshot(),
    );

    expect(mocks.decideAgentApprovalRequest).toHaveBeenCalledWith("run-1", "req-1", {
      decisions,
    });
  });
});

describe("draft review actions", () => {
  it("applies only the selected draft ids and refreshes the run review", async () => {
    const { setState, snapshot } = harness({
      [ADMIN_STATE.agentReview.reviews]: [],
    });
    await agentWorkspaceActions.applyAgentRunDrafts(
      { runId: "run-1", draftIds: ["draft-1"] },
      setState,
      snapshot(),
    );

    expect(mocks.applyAgentRunDrafts).toHaveBeenCalledWith("run-1", ["draft-1"]);
    expect(mocks.fetchAgentRunReview).toHaveBeenCalledWith("run-1");
    expect(mocks.fetchAgentReviewQueue).toHaveBeenCalledTimes(1);
  });

  it("reports a partial apply failure after refreshing the review", async () => {
    mocks.applyAgentRunDrafts.mockResolvedValue({
      results: [
        { draftId: "draft-1", ok: false, draft: null, error: "Apply requires content:draft_write" },
      ],
    });
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.applyAgentRunDrafts(
        { runId: "run-1", draftIds: ["draft-1"] },
        setState,
        snapshot(),
      ),
    ).rejects.toThrow("Apply requires content:draft_write");
    expect(mocks.fetchAgentRunReview).toHaveBeenCalledWith("run-1");
  });

  it("requests review of the run's reviewable drafts", async () => {
    const { setState, snapshot } = harness();
    await agentWorkspaceActions.requestAgentRunReview(
      { runId: "run-1", draftIds: ["draft-1"], note: "Please review" },
      setState,
      snapshot(),
    );

    expect(mocks.requestAgentRunReview).toHaveBeenCalledWith("run-1", {
      draftIds: ["draft-1"],
      note: "Please review",
    });
    expect(mocks.fetchAgentRunReview).toHaveBeenCalledWith("run-1");
  });

  it("publishes the run's page and refreshes the run state", async () => {
    const { setState, snapshot } = harness();
    await agentWorkspaceActions.publishAgentPage({ runId: "run-1" }, setState, snapshot());

    expect(mocks.publishAgentPage).toHaveBeenCalledWith("run-1");
    expect(mocks.fetchAgentRunReview).toHaveBeenCalledWith("run-1");
  });

  it("reconciles a timed-out apply when the review confirms the drafts are applied (D-028)", async () => {
    mocks.applyAgentRunDrafts.mockRejectedValueOnce(new Error("Upstream unavailable"));
    mocks.fetchAgentRunReview.mockResolvedValue(
      review({ drafts: [draft({ status: "applied", appliedRef: "layout-doc" }) as never] }),
    );
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.applyAgentRunDrafts(
        { runId: "run-1", draftIds: ["draft-1"] },
        setState,
        snapshot(),
      ),
    ).resolves.toBeUndefined();
    expect(mocks.fetchAgentRunReview).toHaveBeenCalledWith("run-1");
  });

  it("does not reconcile a non-ambiguous apply error", async () => {
    mocks.applyAgentRunDrafts.mockRejectedValueOnce(new Error("Invalid draft payload"));
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.applyAgentRunDrafts(
        { runId: "run-1", draftIds: ["draft-1"] },
        setState,
        snapshot(),
      ),
    ).rejects.toThrow("Invalid draft payload");
    expect(mocks.fetchAgentRunReview).not.toHaveBeenCalled();
  });

  it("treats an already-applied retry as success only when the review agrees (D-028)", async () => {
    mocks.applyAgentRunDrafts.mockResolvedValueOnce({
      results: [
        {
          draftId: "draft-1",
          ok: false,
          draft: null,
          error: "Draft draft-1 is applied, not applyable",
        },
      ],
    });
    mocks.fetchAgentRunReview.mockResolvedValue(
      review({ drafts: [draft({ status: "applied", appliedRef: "layout-doc" }) as never] }),
    );
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.applyAgentRunDrafts(
        { runId: "run-1", draftIds: ["draft-1"] },
        setState,
        snapshot(),
      ),
    ).resolves.toBeUndefined();
  });

  it("reconciles a timed-out publish when the planned layout owns the page address (D-028)", async () => {
    mocks.fetchAgentTaskById.mockResolvedValue({
      ...TASK,
      input: { pageAddress: { path: "/pottery-studio", locale: "en-US" } },
    });
    mocks.fetchAgentRunReview.mockResolvedValue(
      review({
        drafts: [
          draft({
            status: "applied",
            appliedRef: "layout-doc",
            target: "pottery-studio",
          }) as never,
        ],
        canPublishPage: true,
      }),
    );
    mocks.publishAgentPage.mockRejectedValueOnce(new Error("Upstream unavailable"));
    mocks.resolvePageAddress.mockResolvedValue({
      routeId: "route-1",
      path: "/pottery-studio",
      locale: "en-US",
      layoutRef: "pottery-studio",
      contentRef: null,
    });
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.publishAgentPage({ runId: "run-1" }, setState, snapshot()),
    ).resolves.toBeUndefined();
    expect(mocks.resolvePageAddress).toHaveBeenCalledWith("/pottery-studio", "en-US");
  });

  it("does not treat a route owned by another layout as this page's publish (D-028)", async () => {
    mocks.fetchAgentTaskById.mockResolvedValue({
      ...TASK,
      input: { pageAddress: { path: "/pottery-studio", locale: "en-US" } },
    });
    mocks.fetchAgentRunReview.mockResolvedValue(
      review({
        drafts: [
          draft({
            status: "applied",
            appliedRef: "layout-doc",
            target: "pottery-studio",
          }) as never,
        ],
        canPublishPage: true,
      }),
    );
    mocks.publishAgentPage.mockRejectedValueOnce(
      Object.assign(new Error("A route already exists for /pottery-studio (en-US)"), {
        status: 409,
      }),
    );
    mocks.resolvePageAddress.mockResolvedValue({
      routeId: "route-other",
      path: "/pottery-studio",
      locale: "en-US",
      layoutRef: "someone-elses-layout",
      contentRef: null,
    });
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.publishAgentPage({ runId: "run-1" }, setState, snapshot()),
    ).rejects.toThrow("A route already exists for /pottery-studio (en-US)");
  });

  it("reports a non-ambiguous publish error without reconciliation", async () => {
    mocks.publishAgentPage.mockRejectedValueOnce(
      Object.assign(new Error("Publishing this page requires layout:publish"), { status: 403 }),
    );
    const { setState, snapshot } = harness();

    await expect(
      agentWorkspaceActions.publishAgentPage({ runId: "run-1" }, setState, snapshot()),
    ).rejects.toThrow("Publishing this page requires layout:publish");
    expect(mocks.resolvePageAddress).not.toHaveBeenCalled();
  });

  it("still supports the historical single-draft approve, apply and reject wrappers", async () => {
    const { setState, snapshot } = harness({
      [ADMIN_STATE.agentReview.reviews]: [],
    });
    await agentWorkspaceActions.approveAgentDraft(
      { draftId: "draft-1", runId: "run-1" },
      setState,
      snapshot(),
    );
    await agentWorkspaceActions.applyAgentDraft(
      { draftId: "draft-1", runId: "run-1" },
      setState,
      snapshot(),
    );
    await agentWorkspaceActions.rejectAgentDraft(
      { draftId: "draft-1", runId: "run-1", reason: "Not what we asked for" },
      setState,
      snapshot(),
    );

    expect(mocks.approveAgentDraft).toHaveBeenCalledWith("draft-1");
    expect(mocks.applyAgentDraft).toHaveBeenCalledWith("draft-1");
    expect(mocks.rejectAgentDraft).toHaveBeenCalledWith("draft-1", "Not what we asked for");
    expect(mocks.fetchAgentReviewQueue).toHaveBeenCalledTimes(3);
  });
});

describe("reviewer queue", () => {
  it("loads the server-filtered queue", async () => {
    const { state, setState } = harness();
    await agentWorkspaceActions.loadAgentReviewQueue({}, setState);

    expect(state[ADMIN_STATE.agentReview.reviews]).toEqual([queueEntry()]);
    expect(state[ADMIN_STATE.agentReview.counts]).toEqual({
      needsMyReview: 1,
      waitingOnSomeoneElse: 0,
      readyToApply: 0,
      actionable: 1,
    });
    expect(state[ADMIN_STATE.agentReview.loading]).toBe(false);
    expect(state[ADMIN_STATE.agentReview.error]).toBeNull();
  });

  it("keeps the queue error for the panel to render", async () => {
    mocks.fetchAgentReviewQueue.mockRejectedValue(new Error("HTTP 403"));
    mocks.fetchAgentReviewQueueCounts.mockRejectedValue(new Error("HTTP 403"));
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentReviewQueue({}, setState);

    expect(state[ADMIN_STATE.agentReview.error]).toBe("HTTP 403");
    expect(state[ADMIN_STATE.agentReview.counts]).toBeUndefined();
    expect(state[ADMIN_STATE.agentReview.loading]).toBe(false);
  });

  it("reloads the queue and shared counts from the real nested snapshot after requesting changes", async () => {
    const { state, setState, snapshot } = harness({
      [ADMIN_STATE.agentReview.reviews]: [queueEntry()],
      [ADMIN_STATE.agentReview.counts]: {
        needsMyReview: 1,
        waitingOnSomeoneElse: 0,
        readyToApply: 2,
        actionable: 3,
      },
    });
    await agentWorkspaceActions.requestAgentRunChanges(
      {
        runId: "run-1",
        draftIds: ["draft-1", "draft-2", "draft-1"],
        reason: "  tighten the copy  ",
      },
      setState,
      snapshot(),
    );
    expect(mocks.rejectAgentDraft).toHaveBeenNthCalledWith(1, "draft-1", "tighten the copy");
    expect(mocks.rejectAgentDraft).toHaveBeenNthCalledWith(2, "draft-2", "tighten the copy");
    expect(mocks.rejectAgentDraft).toHaveBeenCalledTimes(2);
    expect(mocks.fetchAgentReviewQueue).toHaveBeenCalled();
    expect(state[ADMIN_STATE.agentReview.reviews]).toEqual([queueEntry()]);
    expect(state[ADMIN_STATE.agentReview.counts]).toEqual({
      needsMyReview: 1,
      waitingOnSomeoneElse: 0,
      readyToApply: 0,
      actionable: 1,
    });
  });

  it("walks the reviewer queue with the shared cursor pager and keeps its history", async () => {
    mocks.fetchAgentReviewQueue
      .mockResolvedValueOnce({ items: [queueEntry()], nextCursor: "cursor-1" })
      .mockResolvedValueOnce({
        items: [queueEntry({ id: "review-2" })],
        nextCursor: null,
      })
      .mockResolvedValueOnce({ items: [queueEntry()], nextCursor: "cursor-1" });
    const { state, setState } = harness();

    await agentWorkspaceActions.loadAgentReviewQueue({}, setState);
    expect(state[ADMIN_STATE.agentReview.nextCursor]).toBe("cursor-1");
    expect(state[ADMIN_STATE.agentReview.pageCursors]).toEqual([null]);

    await agentWorkspaceActions.nextAgentReviewQueuePage({}, setState);
    expect(mocks.fetchAgentReviewQueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "cursor-1" }),
    );
    expect(state[ADMIN_STATE.agentReview.reviews]).toEqual([queueEntry({ id: "review-2" })]);
    expect(state[ADMIN_STATE.agentReview.nextCursor]).toBeNull();
    expect(state[ADMIN_STATE.agentReview.pageCursors]).toEqual([null, "cursor-1"]);
    expect(mocks.fetchAgentReviewQueueCounts).toHaveBeenCalledTimes(1);

    await agentWorkspaceActions.previousAgentReviewQueuePage({}, setState);
    expect(mocks.fetchAgentReviewQueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: null }),
    );
    expect(state[ADMIN_STATE.agentReview.reviews]).toEqual([queueEntry()]);
    expect(state[ADMIN_STATE.agentReview.nextCursor]).toBe("cursor-1");
    expect(state[ADMIN_STATE.agentReview.pageCursors]).toEqual([null]);
  });
});
