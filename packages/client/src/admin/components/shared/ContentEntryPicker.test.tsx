// @vitest-environment happy-dom
import { adminRoutesSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentPickerStatePath } from "../../../core/admin-state";
import { ContentEntryPicker, type ContentPickerLabels } from "./ContentEntryPicker";

const hoisted = vi.hoisted(() => ({
  execute: vi.fn(),
  mounts: [] as Array<{ action: string; params: unknown }>,
  state: {} as Record<string, unknown>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../core/components/MountAction", () => ({
  useMountAction: (action: string, params?: unknown) => {
    hoisted.mounts.push({ action, params });
  },
}));

const LABELS = (() => {
  const spec = adminRoutesSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "PageEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as ContentPickerLabels;
})();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.execute.mockReset();
  hoisted.mounts = [];
  hoisted.state = {
    [contentPickerStatePath("route-editor", "options")]: {
      items: [{ value: "product:p1", label: "Blue shoes · product" }],
      nextCursor: null,
      previousCursors: [],
      loading: false,
      error: null,
    },
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(locale?: string): Promise<void> {
  await act(async () => {
    root.render(
      <ContentEntryPicker
        id="content-ref"
        pickerKey="route-editor"
        value=""
        onChange={() => undefined}
        locale={locale}
        labels={LABELS}
      />,
    );
  });
}

describe("ContentEntryPicker locale guard", () => {
  it("renders an unavailable state and loads nothing when the locale is missing", async () => {
    await render(undefined);

    expect(container.textContent).toContain(LABELS.contentLocaleUnavailableLabel);
    expect(container.querySelector("select#content-ref")).toBeNull();
    expect(container.querySelector("input#content-ref-search")).toBeNull();
    expect(hoisted.mounts).toEqual([]);
  });

  it("renders the picker and sends the locale with the load action when it is known", async () => {
    await render("en-US");

    const select = container.querySelector<HTMLSelectElement>("select#content-ref");
    expect(select).not.toBeNull();
    expect([...(select?.options ?? [])].map((option) => option.textContent)).toEqual([
      LABELS.noContentOptionLabel,
      "Blue shoes · product",
    ]);
    expect(hoisted.mounts).toContainEqual({
      action: "loadContentPickerOptions",
      params: { key: "route-editor", locale: "en-US" },
    });
  });
});
