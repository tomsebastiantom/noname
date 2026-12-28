import type { AdminManifest, AdminManifestPanel, AdminManifestRoute } from "@noname/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AdminManifestError,
  AdminRouteResolutionError,
  activeAdminNavId,
  adminAccountLink,
  adminNavSections,
  adminPanelSpecForRender,
  getAdminManifestState,
  loadAdminManifest,
  manifestAllowsPermission,
  matchAdminPathPattern,
  resetAdminManifest,
  resolveAdminRoute,
} from "./admin-manifest";

const hoisted = vi.hoisted(() => ({
  fetchWithTimeout: vi.fn(),
}));

vi.mock("@noname/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noname/http")>();
  return { ...actual, fetchWithTimeout: hoisted.fetchWithTimeout };
});

vi.mock("../auth/session", () => ({
  apiHeaders: () => ({ Authorization: "Bearer test-token" }),
}));

const PANEL_BASE = {
  id: "11111111-1111-4111-8111-111111111111",
  revision: 2,
  title: "Routes",
  description: null,
  renderMode: "spec" as const,
  spec: { root: "panel", elements: { panel: { type: "TextBase", props: { content: "Routes" } } } },
  contentRefs: [],
};

function panel(overrides: Partial<AdminManifestPanel> = {}): AdminManifestPanel {
  return { ...PANEL_BASE, ...overrides };
}

function route(
  overrides: Partial<AdminManifestRoute> & Pick<AdminManifestRoute, "id" | "path" | "title">,
): AdminManifestRoute {
  return {
    revision: 2,
    panelRef: PANEL_BASE.id,
    section: "Navigation",
    order: 10,
    icon: null,
    surface: "tenant",
    requiredPermissions: [],
    system: false,
    ...overrides,
  };
}

function manifest(overrides: Partial<AdminManifest> = {}): AdminManifest {
  const homePanel = {
    ...PANEL_BASE,
    id: "10000000-0000-4000-8000-000000000001",
    title: "Dashboard",
  };
  const routesPanel = { ...PANEL_BASE, id: "10000000-0000-4000-8000-000000000002" };
  const workflowsPanel = {
    ...PANEL_BASE,
    id: "10000000-0000-4000-8000-000000000003",
    title: "Workflows",
  };
  const authPanel = {
    ...PANEL_BASE,
    id: "10000000-0000-4000-8000-000000000004",
    title: "Auth settings",
  };
  const agentsPanel = {
    ...PANEL_BASE,
    id: "10000000-0000-4000-8000-000000000005",
    title: "Agents",
  };
  const accountPanel = {
    ...PANEL_BASE,
    id: "10000000-0000-4000-8000-000000000006",
    title: "My account",
  };
  return {
    generatedAt: "2026-12-17T00:00:00.000Z",
    orgType: "tenant",
    routes: [
      route({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        path: "/admin",
        title: "Dashboard",
        icon: "home",
        order: 10,
        panelRef: homePanel.id,
      }),
      route({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        path: "/admin/routes",
        title: "Routes",
        order: 20,
        panelRef: routesPanel.id,
      }),
      route({
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        path: "/admin/routes/:routeId",
        title: "Routes",
        order: 21,
        nav: false,
        panelRef: routesPanel.id,
      }),
      route({
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        path: "/admin/workflows",
        title: "Workflows",
        order: 50,
        panelRef: workflowsPanel.id,
      }),
      route({
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        path: "/admin/workflows/:workflowId",
        title: "Workflows",
        order: 51,
        nav: false,
        panelRef: workflowsPanel.id,
      }),
      route({
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        path: "/admin/settings/auth",
        title: "Auth settings",
        section: "Settings",
        order: 100,
        panelRef: authPanel.id,
      }),
      route({
        id: "99999999-9999-4999-8999-999999999999",
        path: "/admin/settings/login",
        title: "Auth settings",
        section: "Settings",
        order: 101,
        nav: false,
        panelRef: authPanel.id,
      }),
      route({
        id: "77777777-7777-4777-8777-777777777777",
        path: "/admin/settings/agents/review",
        title: "Agents",
        section: "Settings",
        order: 151,
        nav: false,
        requiredAnyPermissions: ["agent:manage", "content:draft_write"],
        panelRef: agentsPanel.id,
      }),
      route({
        id: "88888888-8888-4888-8888-888888888888",
        path: "/admin/settings/agents",
        title: "Agents",
        section: "Settings",
        order: 150,
        panelRef: agentsPanel.id,
      }),
      route({
        id: "12121212-1212-4121-8121-121212121212",
        path: "/admin/settings/account",
        title: "My account",
        section: "Account",
        order: 300,
        icon: "account",
        profileMenu: true,
        panelRef: accountPanel.id,
      }),
    ],
    panels: [panel(), homePanel, routesPanel, workflowsPanel, authPanel, agentsPanel, accountPanel],
    ...overrides,
  };
}

beforeEach(() => {
  resetAdminManifest();
  hoisted.fetchWithTimeout.mockReset();
});

afterEach(() => {
  resetAdminManifest();
});

describe("admin manifest route matching", () => {
  it("supports exact and :param patterns without evaluating route text", () => {
    expect(matchAdminPathPattern("/admin/workflows", "/admin/workflows")).toEqual({});
    expect(
      matchAdminPathPattern("/admin/workflows/:workflowId", "/admin/workflows/abc-123"),
    ).toEqual({
      workflowId: "abc-123",
    });
    expect(matchAdminPathPattern("/admin/workflows/:workflowId", "/admin/workflows")).toBeNull();
    expect(
      matchAdminPathPattern("/admin/workflows/:workflowId", "/admin/workflows/a/b"),
    ).toBeNull();
    // A literal pattern is not a regular expression: metacharacters cannot widen it.
    expect(
      matchAdminPathPattern("/admin/settings/auth", "/admin/settings/authorization"),
    ).toBeNull();
    expect(matchAdminPathPattern("/admin/workflows/:workflowId", "/admin/other/abc")).toBeNull();
  });

  it("normalises a trailing slash and decodes param segments", () => {
    expect(matchAdminPathPattern("/admin", "/admin/")).toEqual({});
    expect(matchAdminPathPattern("/admin/workflows/:workflowId", "/admin/workflows/a%20b")).toEqual(
      {
        workflowId: "a b",
      },
    );
    expect(
      matchAdminPathPattern("/admin/workflows/:workflowId", "/admin/workflows/bad%zz"),
    ).toEqual({
      workflowId: "bad%zz",
    });
  });

  it("resolves the concrete route and its panel definition with params", () => {
    const match = resolveAdminRoute(manifest(), "/admin/workflows/wf-1");
    expect(match.route.path).toBe("/admin/workflows/:workflowId");
    expect(match.params).toEqual({ workflowId: "wf-1" });
    expect(match.panel.title).toBe("Workflows");
    expect(match.panel.spec?.root).toBe("panel");
  });

  it("prefers more-specific patterns (literal beats param) deterministically", () => {
    const routes = [
      route({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        path: "/admin/items/:itemId",
        title: "Item",
      }),
      route({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        path: "/admin/items/new",
        title: "New item",
      }),
    ];
    const match = resolveAdminRoute(manifest({ routes }), "/admin/items/new");
    expect(match.route.path).toBe("/admin/items/new");
    // A concrete URL not present in the manifest is an explicit error; no static admin fallback.
    expect(() => resolveAdminRoute(manifest({ routes }), "/admin/forms")).toThrow(
      AdminRouteResolutionError,
    );
  });

  it("throws missing-panel when the manifest route references no panel (invalid manifest)", () => {
    const broken = manifest({
      routes: [
        route({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          path: "/admin",
          title: "Home",
          panelRef: "00000000-0000-4000-8000-000000000000",
        }),
      ],
    });
    expect(() => resolveAdminRoute(broken, "/admin")).toThrow(/panel definition is missing/);
  });
});

describe("admin manifest navigation", () => {
  it("builds sections from route section/order/title/path and omits nav:false routes", () => {
    const sections = adminNavSections(manifest());
    expect(sections.map((section) => section.label)).toEqual(["Navigation", "Settings"]);
    expect(sections[0]?.items.map((item) => item.href)).toEqual([
      "/admin",
      "/admin/routes",
      "/admin/workflows",
    ]);
    expect(sections[0]?.items[0]?.icon).toBe("home");
    expect(sections[0]?.items[1]?.icon).toBeNull();
    expect(sections[1]?.items.map((item) => item.href)).toEqual([
      "/admin/settings/auth",
      "/admin/settings/agents",
    ]);
    expect(
      sections.flatMap((section) => section.items).some((item) => item.href.includes(":")),
    ).toBe(false);
  });

  it("highlights a detail route through its panel or literal prefix, and an alias through its shared panel", () => {
    const m = manifest();
    const detail = resolveAdminRoute(m, "/admin/workflows/wf-1");
    expect(activeAdminNavId(m, detail)).toBe("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    const review = resolveAdminRoute(m, "/admin/settings/agents/review");
    expect(activeAdminNavId(m, review)).toBe("88888888-8888-4888-8888-888888888888");
    const loginAlias = resolveAdminRoute(m, "/admin/settings/login");
    expect(activeAdminNavId(m, loginAlias)).toBe("ffffffff-ffff-4fff-8fff-ffffffffffff");
    const direct = resolveAdminRoute(m, "/admin/routes");
    expect(activeAdminNavId(m, direct)).toBe("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
  });

  it("a tenant projection carries no platform route", () => {
    const tenantRoutes = manifest().routes.filter((entry) => entry.surface !== "platform");
    const m = manifest({ routes: tenantRoutes });
    expect(() => resolveAdminRoute(m, "/admin/platform")).toThrow(/not available/);
    expect(() => resolveAdminRoute(m, "/admin/platform/admin-routes")).toThrow(/not available/);
    expect(m.routes.every((entry) => entry.surface !== "platform")).toBe(true);
  });

  it("keeps the personal account route resolvable but out of the sidebar and available to the profile menu", () => {
    const m = manifest();
    const sections = adminNavSections(m);
    expect(
      sections
        .flatMap((section) => section.items)
        .some((item) => item.href === "/admin/settings/account"),
    ).toBe(false);
    expect(sections.map((section) => section.label)).not.toContain("Account");
    expect(adminAccountLink(m)).toEqual({
      id: "12121212-1212-4121-8121-121212121212",
      label: "My account",
      href: "/admin/settings/account",
      icon: "account",
    });
    expect(adminAccountLink(manifest({ routes: [] }))).toBeNull();
    expect(resolveAdminRoute(m, "/admin/settings/account").route.profileMenu).toBe(true);
  });
});

describe("manifest panel rendering seam", () => {
  it("renders a validated spec panel", () => {
    expect(adminPanelSpecForRender(panel()).root).toBe("panel");
  });

  it("rejects an unregistered capability explicitly instead of guessing a component", () => {
    const capabilityPanel = {
      ...panel(),
      renderMode: "capability" as const,
      panelKey: "platform_admin_routes_manager",
      spec: undefined,
    };
    expect(() => adminPanelSpecForRender(capabilityPanel)).toThrow(
      /not registered|no.*capability|not registered in this client/i,
    );
  });
});

describe("manifest effective permissions for hardcoded affordances", () => {
  it("allows a platform write control only when the server manifest carries the write grant", () => {
    const readOnly = manifest({ permissions: ["releases:platform_read"] });
    expect(manifestAllowsPermission(readOnly, "releases:platform_write")).toBe(false);
    expect(manifestAllowsPermission(readOnly, "releases:platform_read")).toBe(true);
    const writer = manifest({ permissions: ["releases:platform_read", "releases:platform_write"] });
    expect(manifestAllowsPermission(writer, "releases:platform_write")).toBe(true);
    expect(manifestAllowsPermission(null, "releases:platform_write")).toBe(false);
  });
});

describe("admin manifest loading", () => {
  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  it("loads and validates the server manifest", async () => {
    hoisted.fetchWithTimeout.mockResolvedValue(jsonResponse(200, { data: manifest() }));
    const loaded = await loadAdminManifest();
    expect(loaded.orgType).toBe("tenant");
    expect(getAdminManifestState()).toMatchObject({ status: "ready" });
  });

  it("reports an empty manifest explicitly and never falls back to static routes", async () => {
    hoisted.fetchWithTimeout.mockResolvedValue(
      jsonResponse(200, { data: manifest({ routes: [], panels: [] }) }),
    );
    await expect(loadAdminManifest()).rejects.toMatchObject({ code: "empty" });
    expect(getAdminManifestState()).toMatchObject({
      status: "error",
      manifest: null,
      error: expect.any(AdminManifestError),
    });
  });

  it("reports an invalid manifest explicitly", async () => {
    hoisted.fetchWithTimeout.mockResolvedValue(jsonResponse(200, { data: { orgType: "tenant" } }));
    await expect(loadAdminManifest()).rejects.toMatchObject({ code: "invalid" });
    expect(getAdminManifestState().manifest).toBeNull();
  });

  it("reports missing/failed responses explicitly", async () => {
    hoisted.fetchWithTimeout.mockResolvedValue(new Response("not found", { status: 404 }));
    await expect(loadAdminManifest()).rejects.toMatchObject({ code: "http" });
    expect(getAdminManifestState().manifest).toBeNull();
    hoisted.fetchWithTimeout.mockResolvedValue(new Response("forbidden", { status: 403 }));
    resetAdminManifest();
    await expect(loadAdminManifest()).rejects.toMatchObject({ code: "forbidden" });
  });

  function deferredResponse(): { promise: Promise<Response>; resolve: (value: Response) => void } {
    let resolve: (value: Response) => void = () => undefined;
    const promise = new Promise<Response>((settle) => {
      resolve = settle;
    });
    return { promise, resolve };
  }

  it("a reset invalidates an in-flight request: its late ready/error state is ignored", async () => {
    const oldRequest = deferredResponse();
    const freshRequest = deferredResponse();
    hoisted.fetchWithTimeout
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(freshRequest.promise);

    const oldLoad = loadAdminManifest();
    expect(getAdminManifestState().status).toBe("loading");
    resetAdminManifest();
    expect(getAdminManifestState()).toMatchObject({ status: "idle", manifest: null });
    const freshLoad = loadAdminManifest();
    expect(getAdminManifestState().status).toBe("loading");

    oldRequest.resolve(jsonResponse(200, { data: manifest({ orgType: "platform" }) }));
    await expect(oldLoad).rejects.toMatchObject({ code: "stale" });
    // The old authority's ready state must not land in the new session's store.
    expect(getAdminManifestState().status).toBe("loading");

    freshRequest.resolve(jsonResponse(200, { data: manifest() }));
    await expect(freshLoad).resolves.toMatchObject({ orgType: "tenant" });
    expect(getAdminManifestState()).toMatchObject({
      status: "ready",
      manifest: { orgType: "tenant" },
    });
  });

  it("overlapping fresh loads keep only the newest generation", async () => {
    const older = deferredResponse();
    const newer = deferredResponse();
    hoisted.fetchWithTimeout.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    const first = loadAdminManifest();
    const second = loadAdminManifest({ fresh: true });

    older.resolve(jsonResponse(200, { data: manifest({ orgType: "platform" }) }));
    await expect(first).rejects.toMatchObject({ code: "stale" });
    expect(getAdminManifestState().status).toBe("loading");
    expect(getAdminManifestState().manifest).toBeNull();

    newer.resolve(jsonResponse(200, { data: manifest() }));
    await expect(second).resolves.toMatchObject({ orgType: "tenant" });
    expect(getAdminManifestState()).toMatchObject({
      status: "ready",
      manifest: { orgType: "tenant" },
    });
  });
});
