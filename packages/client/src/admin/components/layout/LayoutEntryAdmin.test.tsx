// @vitest-environment happy-dom
import { layoutEntry } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createLayoutDraft } = vi.hoisted(() => ({ createLayoutDraft: vi.fn() }));

vi.mock("../../layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../layout-entries")>();
  return { ...actual, createLayoutDraft };
});

import { LayoutCreatePanel } from "./LayoutEntryAdmin";

type PanelLabels = Parameters<typeof LayoutCreatePanel>[0]["labels"];

const LABELS = (() => {
  const spec = layoutEntry("admin_layout")?.spec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "LayoutEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as PanelLabels;
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createLayoutDraft.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderPanel(onCreated = vi.fn(), onCancel = vi.fn()) {
  await act(async () => {
    root.render(<LayoutCreatePanel labels={LABELS} onCreated={onCreated} onCancel={onCancel} />);
  });
  return { onCreated, onCancel };
}

function setInput(id: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) throw new Error(`input ${id} not rendered`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submit() {
  const form = container.querySelector("form");
  if (!form) throw new Error("create form not rendered");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("LayoutCreatePanel", () => {
  it("blocks an empty name with the localized validation message", async () => {
    await renderPanel();
    await submit();

    expect(container.textContent).toContain(LABELS.templateNameRequiredError);
    expect(createLayoutDraft).not.toHaveBeenCalled();
  });

  it("normalizes the name, defaults the segment and reports the created row", async () => {
    createLayoutDraft.mockResolvedValue({
      id: "layout-1",
      key: "home-page",
      segment: "default",
      status: "draft",
      version: 1,
      updatedAt: "2026-12-17T00:00:00.000Z",
      data: { spec: {} },
    });
    const { onCreated } = await renderPanel();

    await act(async () => {
      setInput("layout-template-name", "  Home Page ");
    });
    await submit();

    expect(createLayoutDraft).toHaveBeenCalledTimes(1);
    expect(createLayoutDraft).toHaveBeenCalledWith(
      expect.objectContaining({ templateName: "home-page", segment: "default" }),
    );
    expect(onCreated).toHaveBeenCalledWith("home-page", "default");
  });

  it("shows the typed API failure and does not navigate", async () => {
    createLayoutDraft.mockRejectedValue(
      Object.assign(new Error("A layout already exists for home-page (default)"), {
        name: "ApiFailureError",
        code: "CONFLICT",
        status: 409,
      }),
    );
    const { onCreated } = await renderPanel();

    await act(async () => {
      setInput("layout-template-name", "home-page");
    });
    await submit();

    expect(container.textContent).toContain("A layout already exists for home-page (default)");
    expect(onCreated).not.toHaveBeenCalled();
  });
});
