// @vitest-environment happy-dom
import { adminLayoutSpec } from "@noname/layout-defaults/specs";
import type { DocumentOpsDto, ResourceLifecycle } from "@noname/contracts";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE, contentPickerStatePath } from "../../../core/admin-state";
import { LayoutEntryAdmin } from "./LayoutEntryAdmin";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  execute: vi.fn(async () => undefined),
  fetchScopeCollections: vi.fn(async () => ({ items: [], nextCursor: null })),
  listDocumentOps: vi.fn(async (documentId: string): Promise<DocumentOpsDto> => ({
    documentId,
    items: [],
    nextCursor: null,
  })),
  getDocumentLifecycle: vi.fn(async (): Promise<ResourceLifecycle> => ({
    owner: null,
    archived: false,
    usage: { signal: "publication", windowDays: 90, count: 0, lastUsedAt: null },
    stale: { isStale: true, reasons: ["owner_missing"] },
  })),
  archiveLayout: vi.fn(),
  unarchiveDocument: vi.fn(),
  routeAccess: {
    state: "allowed" as "allowed" | "denied" | "unavailable" | "loading",
    retry: vi.fn(),
  },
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
      return {
        state: hoisted.routeAccess.state,
        allowed: hoisted.routeAccess.state === "allowed",
        session: null,
        retry: hoisted.routeAccess.retry,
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

vi.mock("../../../documents/document-ops", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/document-ops")>();
  return {
    ...actual,
    listDocumentOps: hoisted.listDocumentOps,
    getDocumentLifecycle: hoisted.getDocumentLifecycle,
    unarchiveDocument: hoisted.unarchiveDocument,
  };
});

vi.mock("../../../documents/layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/layout-entries")>();
  return { ...actual, archiveLayout: hoisted.archiveLayout };
});

const LABELS = (() => {
  const spec = adminLayoutSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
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
  hoisted.listDocumentOps.mockClear();
  hoisted.getDocumentLifecycle.mockClear();
  hoisted.archiveLayout.mockReset();
  hoisted.unarchiveDocument.mockReset();
  hoisted.routeAccess.state = "allowed";
  hoisted.routeAccess.retry = vi.fn();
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
      sessionUnavailable: false,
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

async function settle() {
  await act(async () => {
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

  it("surfaces an unknown session without turning it into role-denial copy", async () => {
    hoisted.routeAccess.state = "unavailable";
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      sessionUnavailable: true,
    };
    await render();

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).toContain(LABELS.sessionUnavailableLabel ?? "");
    expect(container.textContent).not.toContain(LABELS.folderReadOnlyHint ?? "");
    expect(hoisted.fetchScopeCollections).not.toHaveBeenCalled();
  });

  it("retries the permission read from the local notice without reloading the spec", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      sessionUnavailable: true,
    };
    await render();

    const retries = [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === LABELS.retryLabel,
    );
    await act(async () => {
      retries.at(-1)?.click();
    });

    expect(hoisted.routeAccess.retry).toHaveBeenCalledTimes(1);
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "refreshLayoutAdminSession" });
  });

  it("keeps the permission retry clickable outside the disabled route fieldset", async () => {
    hoisted.routeAccess.state = "unavailable";
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      sessionUnavailable: true,
    };
    await render();

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.retryLabel,
    );
    expect(retry).toBeDefined();
    expect(retry?.disabled).toBe(false);
    expect(retry?.closest("fieldset")?.disabled ?? false).toBe(false);
    await act(async () => {
      retry?.click();
    });

    expect(hoisted.routeAccess.retry).toHaveBeenCalledTimes(1);
    expect(hoisted.execute).toHaveBeenCalledWith({ action: "refreshLayoutAdminSession" });
  });

  it("shows used-by routes with the visual editor as the primary action", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      usedByRoutes: [{ id: "route-1", path: "/about", locale: "en-US", status: "published" }],
      usedByRoutesNextCursor: null,
      usedByRoutesError: null,
      defaultLocale: "en-US",
    };
    const openedTab = {
      opener: {} as Window | null,
      location: { href: "" },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, "open").mockReturnValue(openedTab as unknown as Window);
    await render();

    expect(container.textContent).toContain("Used by routes");
    expect(container.querySelector('a[href="/admin/routes/route-1"]')?.textContent).toContain(
      "/about",
    );
    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "Open visual editor",
    );
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(openSpy).toHaveBeenCalledWith("about:blank", "_blank");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "mintRoutePreviewSession",
      params: { locale: "en-US" },
    });
    expect(openedTab.location.href).toBe("/about?edit=true");
    openSpy.mockRestore();
  });

  it("shows a plain not-used state and a Routes path when no route uses the layout", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      usedByRoutes: [],
      usedByRoutesNextCursor: null,
      usedByRoutesError: null,
      defaultLocale: "en-US",
    };
    await render();

    expect(container.textContent).toContain("Not used by a route yet.");
    expect(container.querySelector('a[href="/admin/routes"]')?.textContent).toContain(
      LABELS.usedByRoutesLinkLabel,
    );
    const visualEditor = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === LABELS.openVisualEditorLabel,
    );
    expect(visualEditor).toBeUndefined();
  });

  it("loads the next used-by routes page through the catalog action", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      usedByRoutes: [{ id: "route-1", path: "/about", locale: "en-US", status: "published" }],
      usedByRoutesNextCursor: "cursor-2",
      usedByRoutesError: null,
      defaultLocale: "en-US",
    };
    await render();

    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === LABELS.usedByRoutesShowMoreLabel,
    );
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
      await settle();
    });

    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadLayoutUsedByRoutes",
      params: { templateName: "home", cursor: "cursor-2" },
    });
  });

  it("keeps raw JSON collapsed and read-only until the operator opts in", async () => {
    await render();

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.hasAttribute("open")).toBe(false);
    const spec = container.querySelector<HTMLTextAreaElement>("#specJson");
    expect(spec?.readOnly).toBe(true);
    const toggle = container.querySelector<HTMLInputElement>("details input[type=checkbox]");
    expect(toggle).not.toBeNull();
    await act(async () => {
      toggle?.click();
    });
    expect(container.querySelector<HTMLTextAreaElement>("#specJson")?.readOnly).toBe(false);
  });

  it("replaces the free-text contentRef with a human-labelled searchable picker", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      defaultLocale: "en-US",
    };
    hoisted.state[contentPickerStatePath("layout-detail", "options")] = {
      items: [{ value: "product:p1", label: "Blue shoes · product" }],
      nextCursor: null,
      previousCursors: [],
      loading: false,
      error: null,
    };
    await render();

    expect(container.querySelector("input#contentRef")).toBeNull();
    const select = container.querySelector<HTMLSelectElement>("select#contentRef");
    expect(select).not.toBeNull();
    expect([...(select?.options ?? [])].map((option) => option.textContent)).toEqual([
      LABELS.noContentOptionLabel,
      "Blue shoes · product",
    ]);
    expect(container.querySelector("input#contentRef-search")).not.toBeNull();
  });

  it("keeps the content picker unavailable when the default locale cannot load", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      usedByRoutes: [],
      usedByRoutesNextCursor: null,
      usedByRoutesError: null,
      defaultLocale: "",
    };
    await render();

    expect(container.textContent).toContain(LABELS.contentLocaleUnavailableLabel);
    expect(container.querySelector("select#contentRef")).toBeNull();
  });

  it("renders layout edit history/lifecycle and archives through the layout service", async () => {
    hoisted.listDocumentOps.mockResolvedValueOnce({
      documentId: "layout-1",
      items: [
        {
          id: "op-1",
          orgId: "org-1",
          documentId: "layout-1",
          serverVersion: 2,
          operation: "publish",
          actorType: "human",
          actorId: "user-1",
          onBehalfOf: null,
          taskId: null,
          clientId: null,
          clientSeq: null,
          payload: { opType: "lifecycle", action: "publish" },
          documentRevision: null,
          sourceRevision: 1,
          changes: [],
          createdAt: "2026-12-26T02:00:06.000Z",
        },
      ],
      nextCursor: null,
    });
    hoisted.getDocumentLifecycle.mockResolvedValueOnce({
      owner: { type: "user", id: "user-1" },
      archived: false,
      usage: { signal: "publication", windowDays: 90, count: 1, lastUsedAt: null },
      stale: { isStale: false, reasons: [] },
    });
    hoisted.archiveLayout.mockResolvedValueOnce({ id: "layout-1", status: "archived" });
    const originalConfirm = window.confirm;
    const confirm = vi.fn(() => true);
    window.confirm = confirm as unknown as typeof window.confirm;
    await render();
    for (let index = 0; index < 10 && !container.textContent?.includes("Revision 1"); index += 1) {
      await settle();
    }

    expect(container.textContent).toContain(LABELS.editHistoryTitle);
    expect(container.textContent).toContain("Revision 1");
    expect(container.textContent).toContain("publish");
    expect(container.textContent).toContain("user-1");

    const archive = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === LABELS.archiveLabel,
    );
    expect(archive).toBeDefined();
    await act(async () => {
      archive?.click();
      await settle();
    });

    expect(confirm).toHaveBeenCalledWith(LABELS.archiveConfirmMessage);
    expect(hoisted.archiveLayout).toHaveBeenCalledWith("layout-1");
    expect(hoisted.execute).toHaveBeenCalledWith({
      action: "loadLayoutAdmin",
      params: { templateName: "home", segment: "default" },
    });
    window.confirm = originalConfirm;
  });

  it("renders an archived layout read-only with unarchive and no save/publish", async () => {
    hoisted.state[ADMIN_STATE.layout.loaded] = {
      ...(hoisted.state[ADMIN_STATE.layout.loaded] as Record<string, unknown>),
      status: "archived",
    };
    hoisted.getDocumentLifecycle.mockResolvedValueOnce({
      owner: null,
      archived: true,
      usage: { signal: "publication", windowDays: 90, count: 1, lastUsedAt: null },
      stale: { isStale: false, reasons: [] },
    });
    hoisted.unarchiveDocument.mockResolvedValueOnce({ id: "layout-1", status: "draft" });
    await render();
    for (
      let index = 0;
      index < 10 && !container.textContent?.includes(LABELS.unarchiveLabel);
      index += 1
    ) {
      await settle();
    }

    expect(container.textContent).toContain(LABELS.archivedNotice);
    expect(container.querySelector("fieldset[disabled]")).not.toBeNull();
    expect(container.querySelector("#specJson")?.getAttribute("readonly")).not.toBeNull();
    expect(container.querySelector("#specJson")?.getAttribute("aria-readonly")).toBe("true");
    const buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).not.toContain(LABELS.saveLabel);
    expect(buttons).not.toContain(LABELS.saveChangesLabel);
    expect(buttons).not.toContain(LABELS.publishLabel);

    const unarchive = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === LABELS.unarchiveLabel,
    );
    expect(unarchive).toBeDefined();
    await act(async () => {
      unarchive?.click();
      await settle();
    });
    expect(hoisted.unarchiveDocument).toHaveBeenCalledWith("layout-1");
  });
});
