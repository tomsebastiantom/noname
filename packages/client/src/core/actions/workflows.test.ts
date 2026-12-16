import type { WorkflowDto, WorkflowDto as WorkflowView } from "@noname/contracts/workflows";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import * as wire from "../workflows/wire";
import { resetWorkflowPagerForTests, workflowActions } from "./workflows";

vi.mock("../workflows/wire", () => ({
  cancelWorkflowRun: vi.fn(),
  createWorkflow: vi.fn(),
  generateWorkflowDraft: vi.fn(),
  isMissingRoute: vi.fn(() => false),
  loadWorkflow: vi.fn(),
  loadWorkflowAudiences: vi.fn(),
  loadWorkflowCapabilities: vi.fn(),
  loadWorkflowRun: vi.fn(),
  loadWorkflowRuns: vi.fn(),
  loadWorkflows: vi.fn(),
  publishWorkflow: vi.fn(),
  resumeWorkflowRun: vi.fn(),
  retireWorkflowVersion: vi.fn(),
  saveWorkflowDraft: vi.fn(),
  startWorkflowRun: vi.fn(),
  validateWorkflowDraft: vi.fn(),
}));

function harness() {
  const state: Record<string, unknown> = {};
  const setState = (path: string, value: unknown) => {
    state[path] = value;
  };
  return { state, setState };
}

const CAPABILITIES = {
  version: "1",
  drivers: [],
  steps: [],
  modifiers: [],
  limits: { maxSteps: 100 },
  notYet: [],
} as never;

const DRAFT_VERSION = {
  id: "def-1",
  orgId: "org-1",
  workflowId: "wf-1",
  name: "welcome-series",
  version: 1,
  status: "draft",
  document: { name: "welcome-series", trigger: { event: "x.y" }, steps: [] },
  createdBy: "user-1",
  createdAt: "2026-12-05T09:00:00.000Z",
  publishedAt: null,
  source: null,
} as const;

const WORKFLOW: WorkflowDto = {
  id: "wf-1",
  orgId: "org-1",
  name: "welcome-series",
  createdBy: "user-1",
  createdAt: "2026-12-05T09:00:00.000Z",
  updatedAt: "2026-12-05T09:00:00.000Z",
  source: null,
  versions: [DRAFT_VERSION as never],
};

// The alias keeps the fixture readable where a type name is used at the top of the file.
export type _WorkflowView = WorkflowView;

beforeEach(() => {
  resetWorkflowPagerForTests();
  vi.clearAllMocks();
  vi.mocked(wire.isMissingRoute).mockReturnValue(false);
});

describe("workflow admin actions", () => {
  it("loads capabilities, the workflow list and audiences on mount", async () => {
    vi.mocked(wire.loadWorkflowCapabilities).mockResolvedValue(CAPABILITIES);
    vi.mocked(wire.loadWorkflows).mockResolvedValue({
      items: [WORKFLOW],
      nextCursor: "pc1.k1.next",
    });
    vi.mocked(wire.loadWorkflowAudiences).mockResolvedValue([
      { key: "repeatBuyer", status: "active", activeVersion: 1 },
    ]);
    const { state, setState } = harness();

    await workflowActions.loadWorkflowsAdmin({}, setState);

    expect(state[ADMIN_STATE.workflows.capabilities]).toEqual(CAPABILITIES);
    expect(state[ADMIN_STATE.workflows.workflows]).toEqual([WORKFLOW]);
    expect(state[ADMIN_STATE.workflows.listNextCursor]).toBe("pc1.k1.next");
    expect(state[ADMIN_STATE.workflows.listCursors]).toEqual([null]);
    expect(state[ADMIN_STATE.workflows.audiences]).toEqual([
      { key: "repeatBuyer", status: "active", activeVersion: 1 },
    ]);
    expect(state[ADMIN_STATE.workflows.loading]).toBe(false);
    expect(state[ADMIN_STATE.workflows.error]).toBeNull();
  });

  it("requests Next with the server nextCursor and commits the history only after success", async () => {
    vi.mocked(wire.loadWorkflowCapabilities).mockResolvedValue(CAPABILITIES);
    vi.mocked(wire.loadWorkflows)
      .mockResolvedValueOnce({ items: [WORKFLOW], nextCursor: "pc1.k1.second" })
      .mockResolvedValueOnce({ items: [WORKFLOW], nextCursor: null });
    vi.mocked(wire.loadWorkflowAudiences).mockResolvedValue([]);
    const { state, setState } = harness();

    await workflowActions.loadWorkflowsAdmin({}, setState);
    expect(state[ADMIN_STATE.workflows.listCursors]).toEqual([null]);

    await workflowActions.nextWorkflowsPage({}, setState);

    expect(wire.loadWorkflows).toHaveBeenLastCalledWith(
      { cursor: "pc1.k1.second" },
      { signal: expect.anything() },
    );
    expect(state[ADMIN_STATE.workflows.listNextCursor]).toBeNull();
    expect(state[ADMIN_STATE.workflows.listCursors]).toEqual([null, "pc1.k1.second"]);
  });

  it("keeps the workflow page and history when Next or refresh fails", async () => {
    vi.mocked(wire.loadWorkflowCapabilities).mockResolvedValue(CAPABILITIES);
    vi.mocked(wire.loadWorkflowAudiences).mockResolvedValue([]);
    vi.mocked(wire.loadWorkflows)
      .mockResolvedValueOnce({ items: [WORKFLOW], nextCursor: "pc1.k1.second" })
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("refresh down"));
    const { state, setState } = harness();
    await workflowActions.loadWorkflowsAdmin({}, setState);

    await workflowActions.nextWorkflowsPage({}, setState);
    expect(state[ADMIN_STATE.workflows.workflows]).toEqual([WORKFLOW]);
    expect(state[ADMIN_STATE.workflows.listNextCursor]).toBe("pc1.k1.second");
    expect(state[ADMIN_STATE.workflows.listCursors]).toEqual([null]);
    expect(state[ADMIN_STATE.workflows.error]).toBeTruthy();

    await workflowActions.refreshWorkflows({}, setState);
    expect(state[ADMIN_STATE.workflows.workflows]).toEqual([WORKFLOW]);
    expect(state[ADMIN_STATE.workflows.listNextCursor]).toBe("pc1.k1.second");
    expect(state[ADMIN_STATE.workflows.listCursors]).toEqual([null]);
    expect(state[ADMIN_STATE.workflows.error]).toBeTruthy();
  });

  it("loads one workflow by id for the editor page", async () => {
    vi.mocked(wire.loadWorkflow).mockResolvedValue(WORKFLOW);
    vi.mocked(wire.loadWorkflowCapabilities).mockResolvedValue(CAPABILITIES);
    const { state, setState } = harness();

    await workflowActions.loadWorkflowCurrent({ workflowId: "wf-1" }, setState);

    expect(wire.loadWorkflow).toHaveBeenCalledWith("wf-1");
    expect(state[ADMIN_STATE.workflows.current]).toEqual(WORKFLOW);
    expect(state[ADMIN_STATE.workflows.currentLoading]).toBe(false);
  });

  it("validates through the server gate and tags the verdict with its revision", async () => {
    vi.mocked(wire.validateWorkflowDraft).mockResolvedValue({
      valid: false,
      issues: [{ code: "invalid_value", path: "steps[0].params.trigger", message: "bad" }],
      document: null,
    } as never);
    const { state, setState } = harness();
    const document = { name: "flow", trigger: { event: "x.y" }, steps: [] };

    await workflowActions.validateWorkflowDraft({ document, revision: 4 }, setState);

    expect(wire.validateWorkflowDraft).toHaveBeenCalledWith(document, {});
    expect(state[ADMIN_STATE.workflows.verdict]).toMatchObject({
      revision: 4,
      valid: false,
    });
  });

  it("tells the validation gate which workflow is asking, so a workflow step cannot call itself", async () => {
    vi.mocked(wire.validateWorkflowDraft).mockResolvedValue({
      valid: true,
      issues: [],
      document: null,
    } as never);
    const { state, setState } = harness();
    const document = { name: "flow", trigger: { event: "x.y" }, steps: [] };

    await workflowActions.validateWorkflowDraft(
      { document, revision: 1, workflowId: "wf-9" },
      setState,
    );

    expect(wire.validateWorkflowDraft).toHaveBeenCalledWith(document, { workflowId: "wf-9" });
    expect(state[ADMIN_STATE.workflows.verdict]).toMatchObject({ revision: 1, valid: true });
  });

  it("creates a workflow under a new id and remembers it for navigation", async () => {
    vi.mocked(wire.createWorkflow).mockResolvedValue(WORKFLOW);
    const { state, setState } = harness();
    const document = { name: "welcome-series", trigger: { event: "x.y" }, steps: [] };

    await workflowActions.createWorkflow({ document }, setState);

    expect(wire.createWorkflow).toHaveBeenCalledWith(document);
    expect(state[ADMIN_STATE.workflows.current]).toEqual(WORKFLOW);
    expect(state[ADMIN_STATE.workflows.createdWorkflowId]).toBe("wf-1");
  });

  it("saves the one working draft in place (S1: no version is allocated)", async () => {
    vi.mocked(wire.saveWorkflowDraft).mockResolvedValue(WORKFLOW);
    const { state, setState } = harness();
    const document = { name: "welcome-series", trigger: { event: "x.y" }, steps: [] };

    await workflowActions.saveWorkflowDraft({ workflowId: "wf-1", document }, setState);

    expect(wire.saveWorkflowDraft).toHaveBeenCalledWith("wf-1", document);
    expect(state[ADMIN_STATE.workflows.current]).toEqual(WORKFLOW);
    expect(state[ADMIN_STATE.workflows.notice]).toEqual({ kind: "savedDraft" });
  });

  it("publishes by workflow id and records the live version", async () => {
    vi.mocked(wire.publishWorkflow).mockResolvedValue({
      ...WORKFLOW,
      versions: [
        { ...DRAFT_VERSION, status: "published", publishedAt: "2026-12-05T10:00:00.000Z" } as never,
      ],
    });
    const { state, setState } = harness();

    await workflowActions.publishWorkflow({ workflowId: "wf-1" }, setState);

    expect(wire.publishWorkflow).toHaveBeenCalledWith("wf-1");
    expect(state[ADMIN_STATE.workflows.notice]).toEqual({
      kind: "published",
      name: "welcome-series",
      version: 1,
    });
  });

  it("starts a run by workflow id with the trimmed recipient and records the started run id", async () => {
    vi.mocked(wire.startWorkflowRun).mockResolvedValue({
      run: {
        id: "run-1",
        name: "welcome-series",
        version: 1,
        status: "pending",
        error: null,
      },
      events: [],
    } as never);
    const { state, setState } = harness();

    await workflowActions.startWorkflowRun(
      { workflowId: "wf-1", to: " sam@example.com ", userId: " user-42 " },
      setState,
    );

    expect(wire.startWorkflowRun).toHaveBeenCalledWith("wf-1", {
      to: "sam@example.com",
      userId: "user-42",
    });
    expect(state[ADMIN_STATE.workflows.startedRunId]).toBe("run-1");
    expect(state[ADMIN_STATE.workflows.notice]).toEqual({
      kind: "runStarted",
      runId: "run-1",
      status: "pending",
    });
  });

  it("keeps the missing run-list route as its own state", async () => {
    const failure = new Error("not found");
    vi.mocked(wire.loadWorkflowRuns).mockRejectedValue(failure);
    vi.mocked(wire.isMissingRoute).mockReturnValue(true);
    const { state, setState } = harness();

    await workflowActions.loadWorkflowRuns({}, setState);

    expect(state[ADMIN_STATE.workflows.runsMissing]).toBe(true);
    expect(state[ADMIN_STATE.workflows.runs]).toBeNull();
    expect(state[ADMIN_STATE.workflows.runsLoading]).toBe(false);
  });

  it("passes the cursor page request through and persists the typed page", async () => {
    const page = {
      items: [{ id: "run-1", status: "failed" }],
      nextCursor: "pc1.k1.next",
    };
    vi.mocked(wire.loadWorkflowRuns).mockResolvedValue(page as never);
    const { state, setState } = harness();

    await workflowActions.loadWorkflowRuns(
      { status: "failed", limit: 25, cursor: "pc1.k1.first" },
      setState,
    );

    expect(wire.loadWorkflowRuns).toHaveBeenCalledWith({
      status: "failed",
      limit: 25,
      cursor: "pc1.k1.first",
    });
    expect(state[ADMIN_STATE.workflows.runs]).toEqual(page);
    expect(state[ADMIN_STATE.workflows.runsError]).toBeNull();
    expect(state[ADMIN_STATE.workflows.runsLoading]).toBe(false);
  });
});
