import type {
  WorkflowCapabilitiesDto,
  WorkflowDocumentDto,
  WorkflowDocumentsDto,
} from "@noname/contracts/workflows";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as wire from "../../admin/components/workflows/wire";
import { ADMIN_STATE } from "../admin-state";
import { workflowActions } from "./workflows";

vi.mock("../../admin/components/workflows/wire", () => ({
  cancelWorkflowRun: vi.fn(),
  createWorkflowDraft: vi.fn(),
  isMissingRoute: vi.fn(() => false),
  loadWorkflowAudiences: vi.fn(),
  loadWorkflowCapabilities: vi.fn(),
  loadWorkflowDocuments: vi.fn(),
  loadWorkflowRun: vi.fn(),
  loadWorkflowRuns: vi.fn(),
  publishWorkflowDocument: vi.fn(),
  resumeWorkflowRun: vi.fn(),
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
} as unknown as WorkflowCapabilitiesDto;

const DOCUMENT = {
  id: "def-1",
  orgId: "org-1",
  name: "welcome-series",
  version: 1,
  status: "draft",
  document: { name: "welcome-series", trigger: { event: "x.y" }, steps: [] },
  createdBy: "user-1",
  createdAt: "2026-12-05T09:00:00.000Z",
  publishedAt: null,
} as WorkflowDocumentDto;

const DOCUMENTS: WorkflowDocumentsDto = { definitions: [DOCUMENT] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(wire.isMissingRoute).mockReturnValue(false);
});

describe("workflow admin actions", () => {
  it("loads capabilities, definitions and audiences on mount", async () => {
    vi.mocked(wire.loadWorkflowCapabilities).mockResolvedValue(CAPABILITIES);
    vi.mocked(wire.loadWorkflowDocuments).mockResolvedValue(DOCUMENTS);
    vi.mocked(wire.loadWorkflowAudiences).mockResolvedValue([
      { key: "repeatBuyer", status: "active", activeVersion: 1 },
    ]);
    const { state, setState } = harness();

    await workflowActions.loadWorkflowsAdmin({}, setState);

    expect(state[ADMIN_STATE.workflows.capabilities]).toEqual(CAPABILITIES);
    expect(state[ADMIN_STATE.workflows.definitions]).toEqual(DOCUMENTS.definitions);
    expect(state[ADMIN_STATE.workflows.audiences]).toEqual([
      { key: "repeatBuyer", status: "active", activeVersion: 1 },
    ]);
    expect(state[ADMIN_STATE.workflows.loading]).toBe(false);
    expect(state[ADMIN_STATE.workflows.error]).toBeNull();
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

    expect(wire.validateWorkflowDraft).toHaveBeenCalledWith(document);
    expect(state[ADMIN_STATE.workflows.verdict]).toMatchObject({
      revision: 4,
      valid: false,
    });
  });

  it("creates a draft, publishes it when asked, and reloads the definitions", async () => {
    const published = { ...DOCUMENT, status: "published" as const };
    vi.mocked(wire.createWorkflowDraft).mockResolvedValue(DOCUMENT);
    vi.mocked(wire.publishWorkflowDocument).mockResolvedValue(published);
    vi.mocked(wire.loadWorkflowDocuments).mockResolvedValue(DOCUMENTS);
    const { state, setState } = harness();
    const document = { name: "welcome-series", trigger: { event: "x.y" }, steps: [] };

    await workflowActions.createWorkflowDraft({ document, publish: true }, setState);

    expect(wire.createWorkflowDraft).toHaveBeenCalledWith(document);
    expect(wire.publishWorkflowDocument).toHaveBeenCalledWith("def-1");
    expect(state[ADMIN_STATE.workflows.definitions]).toEqual(DOCUMENTS.definitions);
    expect(state[ADMIN_STATE.workflows.selectedDefinitionId]).toBe("def-1");
    expect(state[ADMIN_STATE.workflows.notice]).toEqual({
      kind: "savedPublished",
      version: 1,
    });
  });

  it("starts a run with the trimmed recipient and records the started run id", async () => {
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
      { name: "welcome-series", to: " sam@example.com ", userId: " user-42 " },
      setState,
    );

    expect(wire.startWorkflowRun).toHaveBeenCalledWith("welcome-series", {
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
});
