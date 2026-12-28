import {
  ADMIN_PROFILE_MENU_ID,
  ADMIN_SIDEBAR_MENU_ID,
  type AdminManifest,
  type AdminManifestNavigation,
  type AdminManifestPanel,
  type AdminManifestRoute,
} from "@noname/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AdminManifestError,
  AdminRouteResolutionError,
  activeAdminNavId,
  adminNavLinks,
  adminNavigationView,
  adminPanelSpecForRender,
  findAdminNavigationMenu,
  flattenAdminNavLinks,
  getAdminManifestState,
  loadAdminManifest,
  manifestAllowsPermission,
  matchAdminPathPattern,
  requireAdminNavigation,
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

const ROUTE = {
  home: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  routes: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  routesDetail: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  workflows: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  workflowDetail: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  auth: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  loginAlias: "99999999-9999-4999-8999-999999999999",
  agentReview: "77777777-7777-4777-8777-777777777777",
  agents: "88888888-8888-4888-8888-888888888888",
  account: "12121212-1212-4121-8121-121212121212",
} as const;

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

/** The server's projected admin menus: one unlabelled primary group plus Settings, and the account profile link. */
function navigation(overrides: Partial<AdminManifestNavigation> = {}): AdminManifestNavigation {
  return {
    menus: [
      {
        id: ADMIN_SIDEBAR_MENU_ID,
        nodes: [
          {
            id: "primary",
            kind: "group",
            label: null,
            children: [
              {
                id: "home",
                kind: "link",
                icon: "home",
                target: { kind: "adminRoute", routeId: ROUTE.home },
              },
              {
                id: "routes",
                kind: "link",
                target: { kind: "adminRoute", routeId: ROUTE.routes },
              },
              {
                id: "workflows",
                kind: "link",
                target: { kind: "adminRoute", routeId: ROUTE.workflows },
              },
            ],
          },
          {
            id: "settings",
            kind: "group",
            label: "Settings",
            children: [
              {
                id: "auth",
                kind: "link",
                target: { kind: "adminRoute", routeId: ROUTE.auth },
              },
              {
                id: "agents",
                kind: "link",
                target: { kind: "adminRoute", routeId: ROUTE.agents },
              },
            ],
          },
        ],
      },
      {
        id: ADMIN_PROFILE_MENU_ID,
        nodes: [
          {
            id: "account",
            kind: "link",
            icon: "account",
            target: { kind: "adminRoute", routeId: ROUTE.account },
          },
        ],
      },
    ],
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
        id: ROUTE.home,
        path: "/admin",
        title: "Dashboard",
        icon: "home",
        order: 10,
        panelRef: homePanel.id,
      }),
      route({
        id: ROUTE.routes,
        path: "/admin/routes",
        title: "Routes",
        order: 20,
        panelRef: routesPanel.id,
      }),
      route({
        id: ROUTE.routesDetail,
        path: "/admin/routes/:routeId",
        title: "Routes",
        order: 21,
        nav: false,
        panelRef: routesPanel.id,
      }),
      route({
        id: ROUTE.workflows,
        path: "/admin/workflows",
        title: "Workflows",
        order: 50,
        panelRef: workflowsPanel.id,
      }),
      route({
        id: ROUTE.workflowDetail,
        path: "/admin/workflows/:workflowId",
        title: "Workflows",
        order: 51,
        nav: false,
        panelRef: workflowsPanel.id,
      }),
      route({
        id: ROUTE.auth,
        path: "/admin/settings/auth",
        title: "Auth settings",
        section: "Settings",
        order: 100,
        panelRef: authPanel.id,
      }),
      route({
        id: ROUTE.loginAlias,
        path: "/admin/settings/login",
        title: "Auth settings",
        section: "Settings",
        order: 101,
        nav: false,
        panelRef: authPanel.id,
      }),
      route({
        id: ROUTE.agentReview,
        path: "/admin/settings/agents/review",
        title: "Agents",
        section: "Settings",
        order: 151,
        nav: false,
        requiredAnyPermissions: ["agent:manage", "content:draft_write"],
        panelRef: agentsPanel.id,
      }),
      route({
        id: ROUTE.agents,
        path: "/admin/settings/agents",
        title: "Agents",
        section: "Settings",
        order: 150,
        panelRef: agentsPanel.id,
      }),
      route({
        id: ROUTE.account,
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
    navigation: navigation(),
    ...overrides,
  };
}

function thrownAdminManifestError(run: () => unknown): AdminManifestError {
  try {
    run();
  } catch (error) {
    if (error instanceof AdminManifestError) return error;
    throw error;
  }
  throw new Error("expected an AdminManifestError");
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
  it("renders the projected admin.sidebar tree in menu order and resolves link targets", () => {
    const view = adminNavigationView(manifest());
    expect(view.sidebar).toEqual([
      {
        kind: "group",
        id: "primary",
        label: null,
        children: [
          {
            kind: "link",
            id: "home",
            label: "Dashboard",
            href: "/admin",
            icon: "home",
            routeId: ROUTE.home,
          },
          {
            kind: "link",
            id: "routes",
            label: "Routes",
            href: "/admin/routes",
            icon: null,
            routeId: ROUTE.routes,
          },
          {
            kind: "link",
            id: "workflows",
            label: "Workflows",
            href: "/admin/workflows",
            icon: null,
            routeId: ROUTE.workflows,
          },
        ],
      },
      {
        kind: "group",
        id: "settings",
        label: "Settings",
        children: [
          {
            kind: "link",
            id: "auth",
            label: "Auth settings",
            href: "/admin/settings/auth",
            icon: null,
            routeId: ROUTE.auth,
            sectionLabel: "Settings",
          },
          {
            kind: "link",
            id: "agents",
            label: "Agents",
            href: "/admin/settings/agents",
            icon: null,
            routeId: ROUTE.agents,
            sectionLabel: "Settings",
          },
        ],
      },
    ]);
    expect(view.profile).toEqual([
      {
        kind: "link",
        id: "account",
        label: "My account",
        href: "/admin/settings/account",
        icon: "account",
        routeId: ROUTE.account,
      },
    ]);
  });

  it("flattens sidebar links in menu order and defaults labels to the target route title", () => {
    const links = adminNavLinks(manifest());
    expect(links.map((link) => link.href)).toEqual([
      "/admin",
      "/admin/routes",
      "/admin/workflows",
      "/admin/settings/auth",
      "/admin/settings/agents",
    ]);
    expect(links.map((link) => link.label)).toEqual([
      "Dashboard",
      "Routes",
      "Workflows",
      "Auth settings",
      "Agents",
    ]);
    expect(links.map((link) => link.routeId)).toEqual([
      ROUTE.home,
      ROUTE.routes,
      ROUTE.workflows,
      ROUTE.auth,
      ROUTE.agents,
    ]);
    expect(links.find((link) => link.id === "home")?.icon).toBe("home");
    expect(links.find((link) => link.id === "routes")?.icon).toBeNull();
    expect(links.find((link) => link.id === "home")?.sectionLabel).toBeUndefined();
    expect(links.find((link) => link.id === "agents")?.sectionLabel).toBe("Settings");
  });

  it("uses authored link labels and keeps explicit null icons instead of route icons", () => {
    const view = adminNavigationView(
      manifest({
        navigation: {
          menus: [
            {
              id: ADMIN_SIDEBAR_MENU_ID,
              nodes: [
                {
                  id: "home",
                  kind: "link",
                  label: "Accueil",
                  icon: null,
                  target: { kind: "adminRoute", routeId: ROUTE.home },
                },
                {
                  id: "routes",
                  kind: "link",
                  target: { kind: "adminRoute", routeId: ROUTE.routes },
                },
              ],
            },
          ],
        },
      }),
    );
    expect(view.sidebar).toEqual([
      {
        kind: "link",
        id: "home",
        label: "Accueil",
        href: "/admin",
        icon: null,
        routeId: ROUTE.home,
      },
      {
        kind: "link",
        id: "routes",
        label: "Routes",
        href: "/admin/routes",
        icon: null,
        routeId: ROUTE.routes,
      },
    ]);
    expect(view.profile).toEqual([]);
  });

  it("normalises a missing group label to null, drops empty groups and tolerates an omitted menu", () => {
    const view = adminNavigationView(
      manifest({
        navigation: {
          menus: [
            {
              id: ADMIN_SIDEBAR_MENU_ID,
              nodes: [
                {
                  id: "primary",
                  kind: "group",
                  children: [
                    {
                      id: "home",
                      kind: "link",
                      target: { kind: "adminRoute", routeId: ROUTE.home },
                    },
                  ],
                },
                { id: "empty", kind: "group", label: "Empty", children: [] },
                {
                  id: "settings",
                  kind: "group",
                  label: "Settings",
                  children: [
                    {
                      id: "settings.more",
                      kind: "group",
                      label: null,
                      children: [
                        {
                          id: "routes",
                          kind: "link",
                          target: { kind: "adminRoute", routeId: ROUTE.routes },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      }),
    );
    expect(view.sidebar).toEqual([
      {
        kind: "group",
        id: "primary",
        label: null,
        children: [
          {
            kind: "link",
            id: "home",
            label: "Dashboard",
            href: "/admin",
            icon: null,
            routeId: ROUTE.home,
          },
        ],
      },
      {
        kind: "group",
        id: "settings",
        label: "Settings",
        children: [
          {
            kind: "group",
            id: "settings.more",
            label: null,
            children: [
              {
                kind: "link",
                id: "routes",
                label: "Routes",
                href: "/admin/routes",
                icon: null,
                routeId: ROUTE.routes,
                sectionLabel: "Settings",
              },
            ],
          },
        ],
      },
    ]);
    expect(view.profile).toEqual([]);
  });

  it("ignores legacy route nav/profileMenu/section/order/icon metadata for menu membership", () => {
    const routes = manifest().routes.map((entry) => {
      if (entry.id === ROUTE.home) {
        return {
          ...entry,
          section: "Wrong group",
          order: 999,
          icon: "wrong",
          nav: false,
          profileMenu: true,
        };
      }
      if (entry.id === ROUTE.account) return { ...entry, profileMenu: false };
      if (entry.id === ROUTE.loginAlias) return { ...entry, nav: undefined, profileMenu: true };
      return entry;
    });
    const m = manifest({ routes });
    const view = adminNavigationView(m);
    expect(view.sidebar.map((node) => (node.kind === "group" ? node.label : null))).toEqual([
      null,
      "Settings",
    ]);
    expect(adminNavLinks(m).map((link) => link.id)).toEqual([
      "home",
      "routes",
      "workflows",
      "auth",
      "agents",
    ]);
    expect(adminNavLinks(m).find((link) => link.id === "home")).toMatchObject({
      href: "/admin",
      icon: "home",
    });
    expect(view.profile.map((link) => link.id)).toEqual(["account"]);
  });

  it("reports missing or dangling navigation explicitly instead of rendering an empty sidebar", () => {
    const missing = thrownAdminManifestError(() =>
      adminNavigationView(manifest({ navigation: undefined })),
    );
    expect(missing).toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/navigation/i),
    });

    const dangling = thrownAdminManifestError(() =>
      adminNavigationView(
        manifest({
          navigation: {
            menus: [
              {
                id: ADMIN_SIDEBAR_MENU_ID,
                nodes: [
                  {
                    id: "ghost",
                    kind: "link",
                    target: {
                      kind: "adminRoute",
                      routeId: "00000000-0000-4000-8000-000000000000",
                    },
                  },
                ],
              },
            ],
          },
        }),
      ),
    );
    expect(dangling).toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/not in the manifest/i),
    });
  });

  it("finds menus by id in the manifest navigation payload", () => {
    const payload = requireAdminNavigation(manifest());
    expect(findAdminNavigationMenu(payload, ADMIN_SIDEBAR_MENU_ID)).toBe(payload.menus[0]);
    expect(findAdminNavigationMenu(payload, ADMIN_PROFILE_MENU_ID)).toBe(payload.menus[1]);
    expect(findAdminNavigationMenu(payload, "admin.missing")).toBeUndefined();
  });

  it("highlights the sidebar link for the resolved route, detail panel or literal prefix", () => {
    const m = manifest();
    const detail = resolveAdminRoute(m, "/admin/workflows/wf-1");
    expect(activeAdminNavId(m, detail)).toBe(ROUTE.workflows);
    const review = resolveAdminRoute(m, "/admin/settings/agents/review");
    expect(activeAdminNavId(m, review)).toBe(ROUTE.agents);
    const loginAlias = resolveAdminRoute(m, "/admin/settings/login");
    expect(activeAdminNavId(m, loginAlias)).toBe(ROUTE.auth);
    const direct = resolveAdminRoute(m, "/admin/routes");
    expect(activeAdminNavId(m, direct)).toBe(ROUTE.routes);
    const account = resolveAdminRoute(m, "/admin/settings/account");
    expect(activeAdminNavId(m, account)).toBeNull();
  });

  it("highlights a different-panel detail route through its literal path prefix", () => {
    const otherPanel = {
      ...PANEL_BASE,
      id: "10000000-0000-4000-8000-000000000009",
      title: "Run",
    };
    const workflowsPanel = {
      ...PANEL_BASE,
      id: "10000000-0000-4000-8000-000000000003",
      title: "Workflows",
    };
    const m = manifest({
      routes: [
        route({
          id: ROUTE.workflows,
          path: "/admin/workflows",
          title: "Workflows",
          panelRef: workflowsPanel.id,
        }),
        route({
          id: ROUTE.workflowDetail,
          path: "/admin/workflows/:workflowId/run",
          title: "Run",
          panelRef: otherPanel.id,
        }),
      ],
      panels: [workflowsPanel, otherPanel],
      navigation: {
        menus: [
          {
            id: ADMIN_SIDEBAR_MENU_ID,
            nodes: [
              {
                id: "workflows",
                kind: "link",
                target: { kind: "adminRoute", routeId: ROUTE.workflows },
              },
            ],
          },
        ],
      },
    });
    const detail = resolveAdminRoute(m, "/admin/workflows/wf-1/run");
    expect(activeAdminNavId(m, detail)).toBe(ROUTE.workflows);
  });

  it("a tenant projection carries no platform route", () => {
    const tenantRoutes = manifest().routes.filter((entry) => entry.surface !== "platform");
    const m = manifest({ routes: tenantRoutes });
    expect(() => resolveAdminRoute(m, "/admin/platform")).toThrow(/not available/);
    expect(() => resolveAdminRoute(m, "/admin/platform/admin-routes")).toThrow(/not available/);
    expect(m.routes.every((entry) => entry.surface !== "platform")).toBe(true);
  });

  it("keeps the personal account route resolvable but only in the profile menu", () => {
    const m = manifest();
    const view = adminNavigationView(m);
    expect(
      flattenAdminNavLinks(view.sidebar).some((link) => link.href === "/admin/settings/account"),
    ).toBe(false);
    expect(view.sidebar.map((node) => node.label)).not.toContain("Account");
    expect(view.profile).toEqual([
      {
        kind: "link",
        id: "account",
        label: "My account",
        href: "/admin/settings/account",
        icon: "account",
        routeId: ROUTE.account,
      },
    ]);
    expect(resolveAdminRoute(m, "/admin/settings/account").route.id).toBe(ROUTE.account);
  });

  it("resolves the platform account profile link as platform.account, not the tenant account node", () => {
    const platformAccountRoute = "13131313-1313-4131-8131-131313131313";
    const platformAccountPanel = {
      ...PANEL_BASE,
      id: "10000000-0000-4000-8000-000000000007",
      title: "My account",
    };
    const m = manifest({
      routes: [
        route({
          id: platformAccountRoute,
          path: "/admin/platform/account",
          title: "My account",
          icon: "account",
          surface: "platform",
          profileMenu: true,
          panelRef: platformAccountPanel.id,
        }),
      ],
      panels: [platformAccountPanel],
      navigation: {
        menus: [
          {
            id: ADMIN_PROFILE_MENU_ID,
            nodes: [
              {
                id: "platform.account",
                kind: "link",
                icon: "account",
                target: { kind: "adminRoute", routeId: platformAccountRoute },
              },
            ],
          },
        ],
      },
    });
    const view = adminNavigationView(m);
    expect(view.profile).toHaveLength(1);
    expect(view.profile[0]).toMatchObject({
      id: "platform.account",
      label: "My account",
      href: "/admin/platform/account",
      icon: "account",
      routeId: platformAccountRoute,
    });
    expect(view.profile[0]?.id).not.toBe("account");
    const match = resolveAdminRoute(m, "/admin/platform/account");
    expect(match.route.id).toBe(platformAccountRoute);
    expect(match.route.surface).toBe("platform");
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

  it("loads and validates the server manifest with its resolved navigation payload", async () => {
    hoisted.fetchWithTimeout.mockResolvedValue(jsonResponse(200, { data: manifest() }));
    const loaded = await loadAdminManifest();
    expect(loaded.orgType).toBe("tenant");
    expect(loaded.navigation?.menus.map((menu) => menu.id)).toEqual([
      ADMIN_SIDEBAR_MENU_ID,
      ADMIN_PROFILE_MENU_ID,
    ]);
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

  it("rejects a manifest without navigation menus instead of rendering an empty sidebar", async () => {
    const payload = manifest();
    delete payload.navigation;
    hoisted.fetchWithTimeout.mockResolvedValue(jsonResponse(200, { data: payload }));
    await expect(loadAdminManifest()).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/navigation/i),
    });
    expect(getAdminManifestState().manifest).toBeNull();
  });

  it("rejects an invalid navigation payload explicitly", async () => {
    const payload = manifest();
    payload.navigation = {
      menus: [
        {
          id: ADMIN_SIDEBAR_MENU_ID,
          nodes: [
            {
              id: "home",
              kind: "link",
              target: { kind: "url", href: "https://example.com" },
            },
          ],
        },
      ],
    };
    hoisted.fetchWithTimeout.mockResolvedValue(jsonResponse(200, { data: payload }));
    await expect(loadAdminManifest()).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/navigation/i),
    });
    expect(getAdminManifestState().manifest).toBeNull();
  });

  it("rejects a dangling navigation target before caching a ready manifest", async () => {
    const dangling = manifest({
      navigation: {
        menus: [
          {
            id: ADMIN_SIDEBAR_MENU_ID,
            nodes: [
              {
                id: "ghost",
                kind: "link",
                target: {
                  kind: "adminRoute",
                  routeId: "00000000-0000-4000-8000-000000000000",
                },
              },
            ],
          },
        ],
      },
    });
    hoisted.fetchWithTimeout.mockResolvedValue(jsonResponse(200, { data: dangling }));
    await expect(loadAdminManifest()).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/not in the manifest/i),
    });
    expect(getAdminManifestState()).toMatchObject({ status: "error", manifest: null });

    // A retry must fetch again instead of hitting a ready cached dangling payload.
    hoisted.fetchWithTimeout.mockClear();
    await expect(loadAdminManifest()).rejects.toMatchObject({ code: "invalid" });
    expect(hoisted.fetchWithTimeout).toHaveBeenCalledTimes(1);
    expect(getAdminManifestState()).toMatchObject({ status: "error", manifest: null });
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
