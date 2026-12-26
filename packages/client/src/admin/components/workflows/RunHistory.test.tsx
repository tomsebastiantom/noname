// @vitest-environment happy-dom
import { adminWorkflowsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as wire from "../../../core/workflows/wire";
import { RunHistory } from "./RunHistory";
import type { WorkflowsAdminLabels } from "./workflows-admin-labels";

const reactMock = vi.hoisted(() => ({
  execute: vi.fn(async () => undefined),
  setState: vi.fn(),
  state: {} as Record<string, unknown>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: reactMock.execute }),
  useStateValue: (key: string) => reactMock.state[key],
  useStateStore: () => ({ set: reactMock.setState }),
}));

vi.mock("../../../core/workflows/wire", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../core/workflows/wire")>();
  return { ...actual, loadWorkflowRuns: vi.fn() };
});

const LABELS = (() => {
  const spec = adminWorkflowsSpec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "WorkflowsAdmin",
  );
  return (panel?.props ?? {}) as unknown as WorkflowsAdminLabels;
})();

function run(id: string) {
  return {
    id,
    orgId: "org-1",
    workflowId: "wf-1",
    documentId: "def-1",
    name: id,
    version: 1,
    driver: "durable",
    status: "done",
    currentStep: null,
    nextStepAt: null,
    attempt: 0,
    stepCount: 1,
    startedAt: "2026-12-05T10:00:00.000Z",
    finishedAt: "2026-12-05T10:00:01.000Z",
    error: null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  reactMock.state = {};
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(canManageRuns = true) {
  await act(async () => {
    root.render(
      <RunHistory workflows={[]} labels={LABELS as never} canManageRuns={canManageRuns} />,
    );
  });
  await flush();
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found as HTMLButtonElement;
}

describe("RunHistory cursor paging", () => {
  it("loads the first page without a cursor, then pages Next/Previous through history", async () => {
    const load = vi.mocked(wire.loadWorkflowRuns);
    load.mockResolvedValueOnce({ items: [run("run-1")], nextCursor: "cur-2" } as never);
    await render();
    expect(load.mock.calls[0]?.[0]).toEqual({ limit: 50 });
    expect(container.textContent).toContain("run-1");
    expect(button(LABELS.previousLabel).disabled).toBe(true);
    expect(button(LABELS.nextPageLabel).disabled).toBe(false);
    // The page shows no exact total (there is no total in the contract anymore).
    expect(container.textContent).not.toContain("of 1 run");

    load.mockResolvedValueOnce({ items: [run("run-2")], nextCursor: null } as never);
    await act(async () => {
      button(LABELS.nextPageLabel).click();
    });
    await flush();
    expect(load.mock.calls[1]?.[0]).toEqual({ limit: 50, cursor: "cur-2" });
    expect(container.textContent).toContain("run-2");
    expect(container.textContent).not.toContain("run-1");
    expect(button(LABELS.nextPageLabel).disabled).toBe(true);
    expect(button(LABELS.previousLabel).disabled).toBe(false);

    load.mockResolvedValueOnce({ items: [run("run-1")], nextCursor: "cur-2" } as never);
    await act(async () => {
      button(LABELS.previousLabel).click();
    });
    await flush();
    expect(load.mock.calls[2]?.[0]).toEqual({ limit: 50 });
    expect(container.textContent).toContain("run-1");
    expect(button(LABELS.previousLabel).disabled).toBe(true);
  });

  it("resets to the first page when the filter is applied and discards a stale response", async () => {
    const load = vi.mocked(wire.loadWorkflowRuns);
    load.mockResolvedValueOnce({ items: [run("run-1")], nextCursor: "cur-2" } as never);
    await render();

    const pendingNext = deferred<{ items: unknown[]; nextCursor: string | null }>();
    load.mockReturnValueOnce(pendingNext.promise as never);
    await act(async () => {
      button(LABELS.nextPageLabel).click();
    });

    // While the old Next request is still in flight, apply a status filter.
    load.mockResolvedValueOnce({ items: [run("run-filtered")], nextCursor: null } as never);
    const statusSelect = container.querySelectorAll("select")[1] as HTMLSelectElement;
    await act(async () => {
      statusSelect.value = "failed";
      statusSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const filterForm = container.querySelectorAll("form")[0] as HTMLFormElement;
    await act(async () => {
      filterForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(load.mock.calls.at(-1)?.[0]).toEqual({ status: "failed", limit: 50 });
    expect(container.textContent).toContain("run-filtered");

    // The superseded Next response resolves later: it must not paint into the new filter view.
    await act(async () => {
      pendingNext.resolve({ items: [run("stale-row")], nextCursor: "stale-next" });
      await pendingNext.promise;
    });
    await flush();
    expect(container.textContent).toContain("run-filtered");
    expect(container.textContent).not.toContain("stale-row");
    expect(button(LABELS.previousLabel).disabled).toBe(true);
  });

  it("links a parked parent run to its child and opens that child (D-018)", async () => {
    vi.mocked(wire.loadWorkflowRuns).mockResolvedValueOnce({
      items: [],
      nextCursor: null,
    } as never);
    reactMock.state["/admin/workflows/runDetail"] = {
      run: {
        ...run("parent-1"),
        status: "waiting",
        currentStep: "call",
        nextStepAt: null,
        awaitedEvent: null,
        facts: {},
        input: {},
        parentRunId: null,
        parentStepId: null,
      },
      events: [
        {
          id: "e1",
          runId: "parent-1",
          seq: 1,
          stepId: "call",
          type: "parked",
          payload: {
            subWorkflow: { runId: "child-1", name: "child-flow", workflowId: "wf-2" },
          },
          createdAt: "2026-12-05T10:00:00.000Z",
        },
      ],
    };
    await render();
    expect(container.textContent).toContain('waiting for child run "child-1" (child-flow)');
    await act(async () => {
      const openButtons = [...container.querySelectorAll("button")].filter(
        (element) => element.textContent === LABELS.openLabel,
      );
      const childLink = openButtons.at(-1);
      if (!childLink) throw new Error("child run link not found");
      childLink.click();
    });
    expect(reactMock.execute).toHaveBeenCalledWith({
      action: "loadWorkflowRun",
      params: { id: "child-1" },
    });
  });

  it("shows Resume/Cancel only when the session can manage runs", async () => {
    vi.mocked(wire.loadWorkflowRuns).mockResolvedValue({
      items: [],
      nextCursor: null,
    } as never);
    reactMock.state["/admin/workflows/runDetail"] = {
      run: {
        ...run("waiting-run"),
        status: "waiting",
        currentStep: "wait",
        nextStepAt: null,
        awaitedEvent: null,
        facts: {},
        input: {},
        parentRunId: null,
        parentStepId: null,
      },
      events: [],
    };
    const labels = () =>
      [...container.querySelectorAll("button")].map((element) => element.textContent);

    await render(true);
    expect(labels()).toContain(LABELS.resumeNowLabel);
    expect(labels()).toContain(LABELS.cancelRunLabel);

    await render(false);
    expect(labels()).not.toContain(LABELS.resumeNowLabel);
    expect(labels()).not.toContain(LABELS.cancelRunLabel);
  });

  it("shows a recoverable error and keeps the current rows when navigation fails", async () => {
    const load = vi.mocked(wire.loadWorkflowRuns);
    load.mockResolvedValueOnce({ items: [run("run-1")], nextCursor: "cur-2" } as never);
    await render();
    load.mockRejectedValueOnce(new Error("cursor expired"));
    await act(async () => {
      button(LABELS.nextPageLabel).click();
    });
    await flush();
    expect(container.textContent).toContain("run-1");
    expect(container.textContent).toContain("cursor expired");
    // A failed Next never silently restarts page one; Next can be retried with the same cursor.
    expect(button(LABELS.nextPageLabel).disabled).toBe(false);
  });
});
