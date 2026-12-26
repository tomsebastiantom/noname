// @vitest-environment happy-dom
import { adminLayoutSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { LayoutEntryAdmin } from "./LayoutEntryAdmin";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(async () => undefined),
  fetchScopeCollections: vi.fn(async () => ({ items: [], nextCursor: null })),
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: hoisted.execute }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../core/components/MountAction", () => ({
  useMountAction: () => undefined,
}));

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminRouteState: () => {
      const blocked = false;
      return {
        state: "allowed",
        allowed: !blocked,
        session: null,
        retry: vi.fn(),
      };
    },
  };
});

vi.mock("../../../auth/document-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/document-scope")>();
  return {
    ...actual,
    fetchScopeCollections: hoisted.fetchScopeCollections,
  };
});

const LABELS = (() => {
  const spec = adminLayoutSpec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "LayoutEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as Parameters<typeof LayoutEntryAdmin>[0]["props"];
})();

const SPEC = JSON.stringify({
  root: "main",
  elements: {
    main: { type: "StackBase", props: { direction: "column" }, children: [] },
  },
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.execute.mockReset();
  hoisted.execute.mockResolvedValue(undefined);
  hoisted.fetchScopeCollections.mockClear();
  window.history.replaceState({}, "", "/admin/layout/home");
  hoisted.state = {
    [ADMIN_STATE.layout.loading]: false,
    [ADMIN_STATE.layout.error]: null,
    [ADMIN_STATE.layout.loaded]: {
      mode: "detail",
      loadedAt: 1,
      templateName: "home",
      segment: "default",
      layoutId: "layout-1",
      status: "published",
      updatedAt: "2026-12-26T02:00:06.000Z",
      specJson: SPEC,
      contentRef: "",
      folderInput: "0e1b4037-9e24-4872-b754-d4c2d4da3bab",
      canPublish: false,
      canManageAccess: false,
      canBrowseFolders: false,
    },
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState({}, "", "/");
});

async function render() {
  await act(async () => {
    root.render(<LayoutEntryAdmin props={LABELS} emit={() => {}} />);
  });
}

async function submit() {
  const form = container.querySelector("form");
  if (!form) throw new Error("layout form not rendered");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("LayoutEntryAdmin server truth and permission-gated folder", () => {
  it("keeps the server status and uses truthful save copy after saving a published row", async () => {
    await render();

    expect(container.textContent).toContain("Save changes");
    await submit();

    expect(container.textContent).toContain("Status: published");
    expect(container.textContent).not.toContain("Status: draft");
    expect(container.textContent).toContain("Layout saved.");
    expect(container.textContent).not.toContain("Layout saved as draft.");
  });

  it("shows the current folder read-only and does not request the catalogue without manage permission", async () => {
    await render();

    expect(container.querySelector("select#layout-entry-folder")).toBeNull();
    const folder = container.querySelector<HTMLInputElement>("#layout-entry-folder");
    expect(folder?.value).toBe("0e1b4037-9e24-4872-b754-d4c2d4da3bab");
    expect(folder?.readOnly).toBe(true);
    expect(container.textContent).toContain(LABELS.folderReadOnlyHint);
    expect(hoisted.fetchScopeCollections).not.toHaveBeenCalled();
  });
});
