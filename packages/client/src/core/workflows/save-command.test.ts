import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import { saveDraftCommand } from "./save-command";

type Binding = { action: string; params: Record<string, unknown> };

beforeEach(() => vi.clearAllMocks());

/** The action contract: a refused save lands in state, and the promise resolves normally (json-render drops returns). */
function harness(refuseSave: boolean) {
  const state: Record<string, unknown> = {};
  const calls: Binding[] = [];
  const execute = vi.fn(async (binding: Binding) => {
    calls.push(binding);
    if (binding.action === "saveWorkflowDraft") {
      state[ADMIN_STATE.workflows.error] = refuseSave
        ? "Workflow document is not publishable"
        : null;
    }
    return undefined;
  });
  const read = (path: string) => state[path];
  return { calls, execute, read };
}

const DOCUMENT = { name: "welcome-series", trigger: { event: "x.y" }, steps: [] };

describe("S1 editor save command", () => {
  it("saves the one working draft and does not publish when Publish was not asked for", async () => {
    const { calls, execute, read } = harness(false);

    const outcome = await saveDraftCommand(execute, read, "wf-1", DOCUMENT, false);

    expect(outcome).toBe("saved");
    expect(calls.map((call) => call.action)).toEqual(["saveWorkflowDraft"]);
    expect(calls[0]?.params).toEqual({ workflowId: "wf-1", document: DOCUMENT });
  });

  it("saves then publishes by workflow id when both were asked for", async () => {
    const { calls, execute, read } = harness(false);

    const outcome = await saveDraftCommand(execute, read, "wf-1", DOCUMENT, true);

    expect(outcome).toBe("published");
    expect(calls.map((call) => call.action)).toEqual(["saveWorkflowDraft", "publishWorkflow"]);
    expect(calls[1]?.params).toEqual({ workflowId: "wf-1" });
  });

  it("never publishes after a refused save (the older stored draft must not become live by accident)", async () => {
    const { calls, execute, read } = harness(true);

    const outcome = await saveDraftCommand(execute, read, "wf-1", DOCUMENT, true);

    expect(outcome).toBe("saveRefused");
    expect(calls.map((call) => call.action)).toEqual(["saveWorkflowDraft"]);
  });
});
