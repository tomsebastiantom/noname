// @vitest-environment happy-dom
import { layoutEntry } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument } from "../../../core/workflows/model";
import { WorkflowBuilder } from "./WorkflowBuilder";
import type { WorkflowsAdminLabels } from "./workflows-admin-labels";

vi.mock("@xyflow/react", () => ({
  ReactFlow: () => null,
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Position: { Left: "left", Right: "right" },
}));
vi.mock("@xyflow/react/dist/style.css", () => ({}));

const LABELS = (() => {
  const spec = layoutEntry("admin_workflows")?.spec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "WorkflowsAdmin",
  );
  return (panel?.props ?? {}) as unknown as WorkflowsAdminLabels;
})();

const DRAFT: DraftDocument = {
  name: "demo",
  trigger: { event: "order.paid" },
  steps: [
    { id: "send", kind: "send", params: {} },
    { id: "done", kind: "end", params: {} },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

function builder(draft: DraftDocument = DRAFT, readOnly = false) {
  return (
    <WorkflowBuilder
      capabilities={null}
      draft={draft}
      selectedStep={null}
      verdict={null}
      revision={0}
      validating={false}
      audiences={[]}
      saving={false}
      labels={LABELS}
      allLabels={LABELS}
      onDraftChange={vi.fn()}
      onSelectStep={vi.fn()}
      onValidateNow={vi.fn()}
      onSave={vi.fn()}
      readOnly={readOnly}
    />
  );
}

function buttons(): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")] as HTMLButtonElement[];
}

function viewToggles(): HTMLButtonElement[] {
  return buttons().filter((button) => button.getAttribute("aria-pressed") !== null);
}

describe("WorkflowBuilder view", () => {
  it("opens on the canvas, with Canvas first and the canvas description", async () => {
    await render(builder());

    expect(viewToggles().map((button) => button.textContent)).toEqual([
      LABELS.canvasViewLabel,
      LABELS.stepListViewLabel,
    ]);
    expect(viewToggles().map((button) => button.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
    ]);
    expect(container.textContent).toContain(LABELS.builderTitle);
    expect(container.textContent).toContain(LABELS.builderCanvasDescription);
    expect(container.textContent).not.toContain(LABELS.builderDescription);
    // The old dialog copy is gone: the canvas hint names the inline panel on the right.
    expect(container.textContent).toContain(LABELS.canvasEditHint);
    // Add a step is reachable from the canvas too — it is not a step-list-only control.
    expect(buttons().some((button) => button.textContent === LABELS.addStepLabel)).toBe(true);
  });

  it("switches description and content when Step list is chosen", async () => {
    await render(builder());

    await act(async () => {
      viewToggles()[1]?.click();
    });

    expect(viewToggles().map((button) => button.getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
    ]);
    expect(container.textContent).toContain(LABELS.builderDescription);
    expect(container.textContent).not.toContain(LABELS.builderCanvasDescription);
    expect(container.textContent).toContain("send");
    expect(buttons().some((button) => button.textContent === LABELS.addStepLabel)).toBe(true);
  });

  it("shows the empty-steps message instead of the read-only canvas hint for a blank draft", async () => {
    await render(builder({ ...DRAFT, steps: [] }));

    expect(container.textContent).toContain(LABELS.builderCanvasDescription);
    expect(container.textContent).toContain(LABELS.emptyStepsLabel);
    expect(container.textContent).not.toContain(LABELS.canvasHint);
    expect(buttons().some((button) => button.textContent === LABELS.addStepLabel)).toBe(true);
  });

  it("keeps a read-only workflow on the canvas without add or JSON controls", async () => {
    await render(builder(DRAFT, true));

    expect(container.textContent).toContain(LABELS.builderCanvasDescription);
    expect(container.textContent).toContain(LABELS.canvasHint);
    expect(buttons().some((button) => button.textContent === LABELS.addStepLabel)).toBe(false);
    expect(buttons().some((button) => button.textContent === LABELS.rawJsonLabel)).toBe(false);
  });
});
