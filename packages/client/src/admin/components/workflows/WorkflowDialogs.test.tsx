// @vitest-environment happy-dom
import { layoutEntry } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddStepDialog, ModalDialog, RawJsonDialog } from "./WorkflowDialogs";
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

describe("ModalDialog", () => {
  it("renders a modal dialog and closes on Escape and on the close button", async () => {
    const onClose = vi.fn();
    await render(
      <ModalDialog title="Test dialog" labels={LABELS} onClose={onClose}>
        <p>body</p>
      </ModalDialog>,
    );
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.getAttribute("aria-label")).toBe("Test dialog");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    const close = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.dialogCloseLabel,
    );
    await act(async () => {
      close?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("RawJsonDialog", () => {
  it("refuses invalid JSON without applying, then applies the parsed document", async () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    await render(
      <RawJsonDialog
        draft={{ name: "demo", trigger: { event: "order.paid" }, steps: [] }}
        labels={LABELS}
        onApply={onApply}
        onClose={onClose}
      />,
    );
    const textarea = container.querySelector("textarea");
    if (!textarea) throw new Error("textarea not found");
    const type = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      type?.call(textarea, "{ broken");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const apply = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.rawJsonApplyLabel,
    );
    await act(async () => {
      apply?.click();
    });
    expect(onApply).not.toHaveBeenCalled();
    expect(container.textContent).toContain(LABELS.rawJsonInvalidLabel);

    const next = JSON.stringify({
      name: "renamed",
      trigger: { event: "order.paid" },
      steps: [{ id: "done", kind: "end", params: {} }],
    });
    await act(async () => {
      type?.call(textarea, next);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      apply?.click();
    });
    expect(onApply).toHaveBeenCalledWith({
      name: "renamed",
      trigger: { event: "order.paid" },
      steps: [{ id: "done", kind: "end", params: {} }],
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("refuses JSON the structured editor would silently drop or coerce", async () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    await render(
      <RawJsonDialog
        draft={{ name: "demo", trigger: { event: "order.paid" }, steps: [] }}
        labels={LABELS}
        onApply={onApply}
        onClose={onClose}
      />,
    );
    const textarea = container.querySelector("textarea");
    const type = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      type?.call(
        textarea,
        JSON.stringify({
          name: "demo",
          trigger: { event: "order.paid" },
          extra: true,
          steps: [{ id: "done", kind: "end", params: {} }],
        }),
      );
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const apply = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.rawJsonApplyLabel,
    );
    await act(async () => {
      apply?.click();
    });
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(container.textContent).toContain(LABELS.rawJsonUnrepresentableLabel);
  });
});

describe("AddStepDialog", () => {
  it("offers the manifest's step kinds and adds the chosen kind", async () => {
    const onAdd = vi.fn();
    await render(
      <AddStepDialog
        capabilities={{
          version: "1",
          drivers: [],
          steps: [
            { type: "send", summary: "Send.", blocking: false, allowsNext: true, parameters: {} },
            { type: "wait", summary: "Wait.", blocking: true, allowsNext: true, parameters: {} },
          ],
          modifiers: [],
          limits: { maxSteps: 100 },
          notYet: [],
        }}
        labels={LABELS}
        onAdd={onAdd}
        onClose={() => undefined}
      />,
    );
    const select = container.querySelector("select");
    if (!select) throw new Error("select not found");
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLSelectElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(select, "wait");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("Wait.");
    const add = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.dialogAddLabel,
    );
    await act(async () => {
      add?.click();
    });
    expect(onAdd).toHaveBeenCalledWith("wait");
  });
});
