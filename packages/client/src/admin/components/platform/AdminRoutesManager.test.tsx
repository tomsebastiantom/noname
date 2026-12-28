// @vitest-environment happy-dom
import type {
  AdminPanelData,
  AdminPanelDto,
  AdminRouteData,
  AdminRouteDto,
} from "@noname/contracts";
import { platformAdminManagerLabels } from "@noname/layout-defaults/platform-admin-manager-labels";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_ADMIN_ERROR_CODES } from "../../../core/actions/platform-admin";
import { ADMIN_STATE } from "../../../core/admin-state";
import { ADMIN_PANEL_CAPABILITY_KEYS } from "../../../platform/admin-panel-capabilities";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as Array<{ action: string; params?: unknown }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: unknown }) => {
      hoisted.dispatches.push(binding);
    },
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

import { AdminRoutesManager } from "./AdminRoutesManager";

const ORG = "11111111-1111-4111-8111-111111111111";
const ROUTE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ROUTE_ID_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PANEL_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CONTENT_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const AT = "2026-12-17T00:00:00.000Z";
const STATE = ADMIN_STATE.platformAdmin;

function routeData(overrides: Partial<AdminRouteData> = {}): AdminRouteData {
  return {
    path: "/admin/routes",
    panelRef: PANEL_ID,
    title: "Routes admin",
    surface: "tenant",
    requiredPermissions: ["page:draft_write"],
    system: false,
    ...overrides,
  };
}

function routeDto(
  data: Partial<AdminRouteData> = {},
  overrides: Partial<Omit<AdminRouteDto, "data">> = {},
): AdminRouteDto {
  return {
    id: ROUTE_ID,
    orgId: ORG,
    type: "admin_route",
    status: "draft",
    revision: 1,
    publishedRevision: null,
    createdAt: AT,
    updatedAt: AT,
    data: routeData(data),
    ...overrides,
  };
}

function panelDto(
  data: AdminPanelData,
  overrides: Partial<Omit<AdminPanelDto, "data">> = {},
): AdminPanelDto {
  return {
    id: PANEL_ID,
    orgId: ORG,
    type: "admin_panel",
    status: "draft",
    revision: 1,
    publishedRevision: null,
    createdAt: AT,
    updatedAt: AT,
    data,
    ...overrides,
  };
}

function capabilityPanel(): AdminPanelDto {
  return panelDto({
    title: "Routes panel",
    description: null,
    renderMode: "capability",
    panelKey: "platform_admin_routes_manager",
    contentRefs: [],
  });
}

function listState<T>(
  items: T[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    items,
    nextCursor: null,
    pageCursors: [null],
    query: {},
    loading: false,
    refreshing: false,
    error: null,
    ...overrides,
  };
}

function setState(path: string, value: unknown): void {
  hoisted.state[path] = value;
}

function dispatchesOf(action: string): Array<{ action: string; params?: unknown }> {
  return hoisted.dispatches.filter((dispatch) => dispatch.action === action);
}

let container: HTMLDivElement;
let root: Root;

function element(): ReactElement {
  return <AdminRoutesManager props={{ ...platformAdminManagerLabels }} emit={() => {}} />;
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(element());
  });
}

function controlByLabel(label: string, scope: ParentNode = container): HTMLElement {
  const labels = [...scope.querySelectorAll("label")] as HTMLLabelElement[];
  const found = labels.find((candidate) => candidate.textContent?.trim() === label);
  if (!found) throw new Error(`No label "${label}"`);
  const control = document.getElementById(found.htmlFor);
  if (!control) throw new Error(`No control for label "${label}"`);
  return control;
}

function buttonByText(text: string, scope: ParentNode = container): HTMLButtonElement {
  const found = ([...scope.querySelectorAll("button")] as HTMLButtonElement[]).find(
    (button) => button.textContent?.trim() === text,
  );
  if (!found) throw new Error(`No button "${text}"`);
  return found;
}

async function setControl(control: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    const prototype =
      control instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : control instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    setter?.call(control, value);
    control.dispatchEvent(
      new Event(control instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
}

async function click(button: HTMLElement): Promise<void> {
  await act(async () => {
    button.click();
  });
}

async function keydown(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit = {},
): Promise<void> {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

function editor(): HTMLElement {
  const aside = container.querySelector("aside");
  if (!aside) throw new Error("No editor aside");
  return aside;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const key of Object.keys(hoisted.state)) delete hoisted.state[key];
  hoisted.dispatches.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("AdminRoutesManager lists", () => {
  it("renders labeled responsive tables/cards, filters reset to first page, and cursor buttons dispatch paging", async () => {
    setState(
      STATE.routes,
      listState(
        [
          routeDto(
            {
              title: "Routes admin",
              path: "/admin/routes",
              requiredPermissions: ["page:draft_write"],
            },
            { status: "published", revision: 3, publishedRevision: 2 },
          ),
          routeDto(
            {
              title: "Audit",
              path: "/admin/audit",
              requiredPermissions: ["platform:audit_read"],
            },
            { id: ROUTE_ID_2, status: "draft" },
          ),
        ],
        { nextCursor: "cursor-2", pageCursors: [null, "cursor-2"] },
      ),
    );
    setState(STATE.panels, listState([capabilityPanel()]));
    await render();

    const headings = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(
      (node) => node.textContent?.trim() ?? "",
    );
    expect(headings).not.toContain(platformAdminManagerLabels.title);
    expect(container.textContent).not.toContain(platformAdminManagerLabels.description);
    expect(container.textContent).toContain("Routes admin");
    expect(container.textContent).toContain("/admin/routes");
    expect(container.textContent).toContain("Routes panel");
    expect(container.textContent).toContain(platformAdminManagerLabels.statusPublishedLabel);

    const table = container.querySelector('table[aria-label="Admin routes"]');
    expect(table?.className).toContain("hidden");
    expect(table?.className).toContain("md:table");
    expect(
      [...(table?.querySelectorAll("th") ?? [])].map((header) => header.textContent?.trim()),
    ).toEqual([
      platformAdminManagerLabels.routeColumnHeader,
      platformAdminManagerLabels.pathColumnHeader,
      platformAdminManagerLabels.statusColumnHeader,
      platformAdminManagerLabels.surfaceColumnHeader,
      platformAdminManagerLabels.permissionsColumnHeader,
      platformAdminManagerLabels.revisionColumnHeader,
      platformAdminManagerLabels.actionsColumnHeader,
    ]);
    const cards = container.querySelector('ul[aria-label="Admin routes"]');
    expect(cards?.className).toContain("md:hidden");

    await click(buttonByText(platformAdminManagerLabels.nextPageLabel));
    expect(dispatchesOf("nextPlatformAdminRoutesPage")).toHaveLength(1);
    await click(buttonByText(platformAdminManagerLabels.previousPageLabel));
    expect(dispatchesOf("previousPlatformAdminRoutesPage")).toHaveLength(1);

    await setControl(controlByLabel(platformAdminManagerLabels.searchLabel), "routes");
    await setControl(controlByLabel(platformAdminManagerLabels.statusFilterLabel), "draft");
    await setControl(controlByLabel(platformAdminManagerLabels.surfaceFilterLabel), "platform");
    await click(buttonByText(platformAdminManagerLabels.applyFiltersLabel));
    const applied = dispatchesOf("loadPlatformAdminRoutes").at(-1);
    expect(applied?.params).toEqual({ q: "routes", status: "draft", surface: "platform" });

    await click(buttonByText(platformAdminManagerLabels.resetFiltersLabel));
    const reset = dispatchesOf("loadPlatformAdminRoutes").at(-1);
    expect(reset?.params).toEqual({});
    expect((controlByLabel(platformAdminManagerLabels.searchLabel) as HTMLInputElement).value).toBe(
      "",
    );
    expect(
      (controlByLabel(platformAdminManagerLabels.statusFilterLabel) as HTMLSelectElement).value,
    ).toBe("");

    await setControl(
      controlByLabel(platformAdminManagerLabels.permissionFilterLabel),
      "platform:audit_read",
    );
    expect(container.textContent).toContain("Audit");
    expect(container.textContent).not.toContain("Routes admin");
  });

  it("shows loading, empty, and retryable load errors", async () => {
    setState(
      STATE.routes,
      listState([], {
        error: { code: PLATFORM_ADMIN_ERROR_CODES.routesLoad, message: "down" },
      }),
    );
    await render();
    expect(container.textContent).toContain(platformAdminManagerLabels.routeLoadFailedMessage);
    const retry = buttonByText(platformAdminManagerLabels.retryLabel);
    await click(retry);
    expect(dispatchesOf("loadPlatformAdminRoutes").at(-1)?.params).toBeUndefined();

    setState(STATE.routes, listState([], { loading: true }));
    await render();
    expect(container.textContent).toContain(platformAdminManagerLabels.loadingRoutesLabel);
    expect(container.querySelector('section[aria-busy="true"]')).not.toBeNull();

    setState(STATE.routes, listState([]));
    await render();
    expect(container.textContent).toContain(platformAdminManagerLabels.routesEmptyLabel);
  });
});

describe("AdminRoutesManager route editor", () => {
  it("locks reserved system-route fields while presenting and saving presentation edits", async () => {
    const systemRoute = routeDto(
      {
        title: "Admin home",
        path: "/admin",
        surface: "platform",
        requiredPermissions: ["platform:admin_routes_manage"],
        system: true,
      },
      { status: "published", revision: 4, publishedRevision: 3 },
    );
    setState(STATE.selection, { kind: "route", item: systemRoute });
    await render();
    const scope = editor();
    expect(scope.textContent).toContain(platformAdminManagerLabels.systemRouteLockedNote);
    expect(controlByLabel(platformAdminManagerLabels.pathLabel, scope)).toHaveProperty(
      "disabled",
      true,
    );
    expect(controlByLabel(platformAdminManagerLabels.panelRefLabel, scope)).toHaveProperty(
      "disabled",
      true,
    );
    expect(controlByLabel(platformAdminManagerLabels.surfaceLabel, scope)).toHaveProperty(
      "disabled",
      true,
    );
    expect(controlByLabel(platformAdminManagerLabels.permissionsLabel, scope)).toHaveProperty(
      "disabled",
      true,
    );
    expect(controlByLabel(platformAdminManagerLabels.titleLabel, scope)).toHaveProperty(
      "disabled",
      false,
    );
    expect(buttonByText(platformAdminManagerLabels.archiveLabel, scope).disabled).toBe(true);
    expect(scope.textContent).toContain(platformAdminManagerLabels.systemRouteArchiveDisabledNote);

    await click(buttonByText(platformAdminManagerLabels.publishLabel, scope));
    expect(dispatchesOf("publishPlatformAdminRoute").at(-1)?.params).toEqual({
      id: ROUTE_ID,
      expectedRevision: 4,
    });

    await setControl(
      controlByLabel(platformAdminManagerLabels.titleLabel, scope),
      "Admin home updated",
    );
    expect(buttonByText(platformAdminManagerLabels.publishLabel, scope).disabled).toBe(true);
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    const saved = dispatchesOf("savePlatformAdminRoute").at(-1)?.params as Record<string, unknown>;
    expect(saved).toMatchObject({
      id: ROUTE_ID,
      expectedRevision: 4,
      title: "Admin home updated",
      path: "/admin",
      surface: "platform",
    });
    expect(saved).not.toHaveProperty("system");
    for (const legacy of ["nav", "profileMenu", "section", "order", "icon"]) {
      expect(saved, legacy).not.toHaveProperty(legacy);
    }
  });

  it("validates edits against the contract before saving", async () => {
    setState(STATE.selection, {
      kind: "route",
      item: routeDto({}, { status: "published", revision: 2, publishedRevision: 1 }),
    });
    await render();
    const scope = editor();

    await click(buttonByText(platformAdminManagerLabels.publishLabel, scope));
    expect(dispatchesOf("publishPlatformAdminRoute").at(-1)?.params).toEqual({
      id: ROUTE_ID,
      expectedRevision: 2,
    });

    await click(buttonByText(platformAdminManagerLabels.archiveLabel, scope));
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(dispatchesOf("archivePlatformAdminRoute")).toHaveLength(0);
    await click(buttonByText(platformAdminManagerLabels.confirmArchiveLabel, document.body));
    expect(dispatchesOf("archivePlatformAdminRoute").at(-1)?.params).toEqual({
      id: ROUTE_ID,
      expectedRevision: 2,
    });

    await setControl(controlByLabel(platformAdminManagerLabels.pathLabel, scope), "not-a-path");
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("savePlatformAdminRoute")).toHaveLength(0);
    expect(scope.querySelector('[role="alert"]')?.textContent).toContain(
      platformAdminManagerLabels.validationErrorLabel,
    );

    await setControl(controlByLabel(platformAdminManagerLabels.pathLabel, scope), "/admin/review");
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("savePlatformAdminRoute").at(-1)?.params).toMatchObject({
      id: ROUTE_ID,
      expectedRevision: 2,
      path: "/admin/review",
    });
  });

  it("rejects an empty create draft, then creates with the flat form fields", async () => {
    await render();
    await click(buttonByText(platformAdminManagerLabels.newRouteLabel));
    const scope = editor();
    expect(scope.textContent).toContain(platformAdminManagerLabels.createRouteTitle);

    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("createPlatformAdminRoute")).toHaveLength(0);
    expect(scope.querySelector('[role="alert"]')?.textContent).toContain(
      platformAdminManagerLabels.validationErrorLabel,
    );

    await setControl(
      controlByLabel(platformAdminManagerLabels.titleLabel, scope),
      "Brand new route",
    );
    await setControl(
      controlByLabel(platformAdminManagerLabels.pathLabel, scope),
      "/admin/brand-new",
    );
    await setControl(controlByLabel(platformAdminManagerLabels.panelRefLabel, scope), PANEL_ID);
    await setControl(
      controlByLabel(platformAdminManagerLabels.permissionsLabel, scope),
      "page:draft_write\nplatform:audit_read",
    );
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));

    expect(dispatchesOf("createPlatformAdminRoute").at(-1)?.params).toEqual({
      title: "Brand new route",
      path: "/admin/brand-new",
      panelRef: PANEL_ID,
      surface: "platform",
      requiredPermissions: ["page:draft_write", "platform:audit_read"],
    });
    for (const legacy of ["nav", "profileMenu", "section", "order", "icon"]) {
      expect(dispatchesOf("createPlatformAdminRoute").at(-1)?.params, legacy).not.toHaveProperty(
        legacy,
      );
    }
  });

  it("no longer renders section, order or icon navigation fields or labels", async () => {
    await render();
    await click(buttonByText(platformAdminManagerLabels.newRouteLabel));
    const scope = editor();
    const labels = [...scope.querySelectorAll("label")].map((label) => label.textContent?.trim());
    expect(labels).toEqual([
      platformAdminManagerLabels.titleLabel,
      platformAdminManagerLabels.pathLabel,
      platformAdminManagerLabels.panelRefLabel,
      platformAdminManagerLabels.surfaceLabel,
      platformAdminManagerLabels.permissionsLabel,
    ]);
    expect(scope.querySelector('input[type="number"]')).toBeNull();
    expect(scope.querySelectorAll("[id$='-section'], [id$='-order'], [id$='-icon']")).toHaveLength(
      0,
    );
    for (const legacy of [
      "sectionLabel",
      "sectionPlaceholder",
      "sectionColumnHeader",
      "sectionOrderTemplate",
      "orderLabel",
      "iconLabel",
      "iconPlaceholder",
    ]) {
      expect(platformAdminManagerLabels, legacy).not.toHaveProperty(legacy);
    }
  });
});

describe("AdminRoutesManager panel editor", () => {
  it("preserves spec JSON/content references and validates JSON before saving", async () => {
    const specPanel = panelDto(
      {
        title: "Spec panel",
        description: null,
        renderMode: "spec",
        spec: { root: "panel", elements: { panel: { type: "Stack" } } },
        contentRefs: [CONTENT_ID],
      },
      { status: "published", revision: 2, publishedRevision: 1 },
    );
    setState(STATE.selection, { kind: "panel", item: specPanel });
    await render();
    const scope = editor();

    await click(buttonByText(platformAdminManagerLabels.publishLabel, scope));
    expect(dispatchesOf("publishPlatformAdminPanel").at(-1)?.params).toEqual({
      id: PANEL_ID,
      expectedRevision: 2,
    });
    await click(buttonByText(platformAdminManagerLabels.archiveLabel, scope));
    await click(buttonByText(platformAdminManagerLabels.confirmArchiveLabel, document.body));
    expect(dispatchesOf("archivePlatformAdminPanel").at(-1)?.params).toEqual({
      id: PANEL_ID,
      expectedRevision: 2,
    });

    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("savePlatformAdminPanel").at(-1)?.params).toMatchObject({
      id: PANEL_ID,
      expectedRevision: 2,
      renderMode: "spec",
      contentRefs: [CONTENT_ID],
      spec: { root: "panel", elements: { panel: { type: "Stack" } } },
    });
    expect(scope.textContent).toContain(platformAdminManagerLabels.contentRefsPreservedLabel);

    await setControl(controlByLabel(platformAdminManagerLabels.specJsonLabel, scope), "{not json");
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("savePlatformAdminPanel")).toHaveLength(1);
    expect(scope.querySelector('[role="alert"]')?.textContent).toContain("not valid JSON");

    await setControl(
      controlByLabel(platformAdminManagerLabels.specJsonLabel, scope),
      '{"root":"panel","elements":{"panel":{"type":"Stack"}}}',
    );
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("savePlatformAdminPanel")).toHaveLength(2);
    expect(dispatchesOf("savePlatformAdminPanel").at(-1)?.params).toMatchObject({
      spec: { root: "panel", elements: { panel: { type: "Stack" } } },
      contentRefs: [CONTENT_ID],
    });
  });

  it("offers only registered capabilities and creates a capability draft without a spec", async () => {
    await render();
    await click(buttonByText(platformAdminManagerLabels.panelsTabLabel));
    await click(buttonByText(platformAdminManagerLabels.newPanelLabel));
    const scope = editor();
    expect(scope.textContent).toContain(platformAdminManagerLabels.createPanelTitle);

    await setControl(
      controlByLabel(platformAdminManagerLabels.titleLabel, scope),
      "Platform routes",
    );
    await setControl(
      controlByLabel(platformAdminManagerLabels.renderModeLabel, scope),
      "capability",
    );
    const capability = controlByLabel(
      platformAdminManagerLabels.panelKeyLabel,
      scope,
    ) as HTMLSelectElement;
    const values = [...capability.options].map((option) => option.value).filter(Boolean);
    expect(values).toContain("platform_admin_routes_manager");
    for (const value of values) {
      expect(ADMIN_PANEL_CAPABILITY_KEYS).toContain(value);
    }
    await setControl(capability, "platform_admin_routes_manager");
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    const created = dispatchesOf("createPlatformAdminPanel").at(-1)?.params as Record<
      string,
      unknown
    >;
    expect(created).toEqual({
      title: "Platform routes",
      description: null,
      renderMode: "capability",
      panelKey: "platform_admin_routes_manager",
      contentRefs: [],
    });
    expect(created).not.toHaveProperty("spec");
  });
});

describe("AdminRoutesManager review regressions", () => {
  it("remounts the form from server values when the same item's revision changes", async () => {
    setState(STATE.selection, {
      kind: "route",
      item: routeDto({ title: "Original title" }, { revision: 1 }),
    });
    await render();
    let scope = editor();
    const title = controlByLabel(platformAdminManagerLabels.titleLabel, scope) as HTMLInputElement;
    await setControl(title, "Local stale edit");
    expect(title.value).toBe("Local stale edit");

    setState(STATE.selection, {
      kind: "route",
      item: routeDto({ title: "Server fresh title" }, { revision: 2 }),
    });
    await render();
    scope = editor();
    expect(
      (controlByLabel(platformAdminManagerLabels.titleLabel, scope) as HTMLInputElement).value,
    ).toBe("Server fresh title");
    await click(buttonByText(platformAdminManagerLabels.saveDraftLabel, scope));
    expect(dispatchesOf("savePlatformAdminRoute").at(-1)?.params).toMatchObject({
      id: ROUTE_ID,
      expectedRevision: 2,
      title: "Server fresh title",
    });
  });

  it("offers only capability-compatible surfaces and corrects an incompatible surface", async () => {
    setState(STATE.panels, listState([capabilityPanel()]));
    setState(STATE.selection, {
      kind: "route",
      item: routeDto({ surface: "tenant", panelRef: PANEL_ID }),
    });
    await render();
    const scope = editor();
    const surface = controlByLabel(
      platformAdminManagerLabels.surfaceLabel,
      scope,
    ) as HTMLSelectElement;
    expect([...surface.options].map((option) => option.value)).toEqual(["platform"]);
    expect(surface.value).toBe("platform");
    expect(scope.textContent).toContain("The selected panel capability only supports: Platform.");
    expect(scope.textContent).toContain("platform:admin_routes_manage");
  });

  it("moves focus into the archive dialog, traps Tab, makes the background inert, and restores focus on Escape", async () => {
    setState(STATE.selection, {
      kind: "route",
      item: routeDto({}, { status: "published", revision: 2, publishedRevision: 1 }),
    });
    await render();
    const scope = editor();
    const archiveButton = buttonByText(platformAdminManagerLabels.archiveLabel, scope);
    archiveButton.focus();
    await click(archiveButton);

    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(container.hasAttribute("inert")).toBe(true);
    expect(container.getAttribute("aria-hidden")).toBe("true");
    const cancel = buttonByText(platformAdminManagerLabels.cancelLabel, document.body);
    const confirm = buttonByText(platformAdminManagerLabels.confirmArchiveLabel, document.body);
    expect(document.activeElement).toBe(cancel);

    confirm.focus();
    await keydown(confirm, "Tab");
    expect(document.activeElement).toBe(cancel);
    await keydown(cancel, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(confirm);

    await keydown(confirm, "Escape");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.getAttribute("aria-hidden")).toBeNull();
    expect(document.activeElement).toBe(archiveButton);
    expect(dispatchesOf("archivePlatformAdminRoute")).toHaveLength(0);
  });

  it("refreshes an open versions panel when a publish changes the selected item's revision", async () => {
    setState(STATE.selection, {
      kind: "route",
      item: routeDto({}, { status: "published", revision: 1, publishedRevision: 1 }),
    });
    await render();
    const scope = editor();
    await click(buttonByText(platformAdminManagerLabels.versionsButtonLabel, scope));
    expect(dispatchesOf("loadPlatformAdminVersions")).toHaveLength(1);
    expect(dispatchesOf("loadPlatformAdminVersions")[0]?.params).toEqual({
      kind: "route",
      id: ROUTE_ID,
    });

    setState(STATE.selection, {
      kind: "route",
      item: routeDto(
        { title: "Published edit" },
        { status: "published", revision: 2, publishedRevision: 2 },
      ),
    });
    await render();
    expect(dispatchesOf("loadPlatformAdminVersions")).toHaveLength(2);
  });
});
