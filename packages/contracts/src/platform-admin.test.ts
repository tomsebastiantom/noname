import { describe, expect, it } from "vitest";
import {
  adminManifestSchema,
  adminPanelDataSchema,
  adminPanelDraftSchema,
  adminPanelDtoSchema,
  adminRouteDataSchema,
  adminRouteDraftSchema,
  adminRouteDtoSchema,
  adminRouteListQuerySchema,
  adminRoutePathSchema,
  adminRoutePathsOverlap,
  adminRouteSaveSchema,
  isValidAdminRoutePath,
  PLATFORM_ADMIN_PANELS_PATH,
  PLATFORM_ADMIN_ROUTES_PATH,
  platformAdminRouteTable,
} from "./platform-admin";

const PANEL_ID = "11111111-1111-4111-8111-111111111111";

const validCapabilityPanel = {
  title: "Admin home",
  description: "A registered capability.",
  renderMode: "capability" as const,
  panelKey: "admin_home",
  contentRefs: [],
};

const validSpecPanel = {
  title: "Custom panel",
  renderMode: "spec" as const,
  spec: {
    root: "main",
    elements: {
      main: { type: "Heading", props: { text: "Hello" } },
    },
  },
};

const validRoute = {
  path: "/admin/workflows/:workflowId",
  panelRef: PANEL_ID,
  title: "Workflow editor",
  surface: "platform" as const,
  requiredPermissions: ["runtime:define", "platform:admin_routes_manage"],
};

const validStoredRoute = { ...validRoute, system: false };

describe("admin route path grammar", () => {
  it("accepts canonical /admin paths with static and typed parameter segments", () => {
    for (const path of [
      "/admin",
      "/admin/routes",
      "/admin/settings/analytics",
      "/admin/workflows/:workflowId",
      "/admin/settings/agents/review",
    ]) {
      expect(isValidAdminRoutePath(path)).toBe(true);
      expect(adminRoutePathSchema.parse(path)).toBe(path);
    }
  });

  it("rejects malformed, escaped and traversal paths", () => {
    for (const path of [
      "/administrator",
      "admin/routes",
      "/admin/",
      "/admin//routes",
      "/admin/routes/",
      "/admin/../secret",
      "/admin/%2e%2e/secret",
      "/admin/workflows/%2Fother",
      "/admin/routes?next=/",
      "/admin/routes#section",
      "/admin/routes with space",
      "/admin/routes\\other",
      "/admin/:",
      "/admin/:1bad",
      "/admin/:same/:same",
      "/admin/UPPER",
      "/admin/workflows/:workflowId/more/than/eight/params/a/b/c/d/e/f/g/h",
    ]) {
      expect(isValidAdminRoutePath(path), path).toBe(false);
    }
  });
});

describe("admin panel contract", () => {
  it("accepts a spec or a registered capability name, exclusively", () => {
    expect(adminPanelDraftSchema.safeParse(validSpecPanel).success).toBe(true);
    expect(adminPanelDraftSchema.safeParse(validCapabilityPanel).success).toBe(true);
    expect(
      adminPanelDraftSchema.safeParse({
        ...validCapabilityPanel,
        spec: { root: "x", elements: {} },
      }).success,
    ).toBe(false);
    expect(
      adminPanelDraftSchema.safeParse({ ...validSpecPanel, panelKey: "admin_home" }).success,
    ).toBe(false);
    expect(adminPanelDraftSchema.safeParse({ ...validSpecPanel, spec: undefined }).success).toBe(
      false,
    );
    expect(
      adminPanelDraftSchema.safeParse({
        title: "No render mode",
        renderMode: "capability",
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate content refs, oversized titles and unknown fields", () => {
    expect(
      adminPanelDraftSchema.safeParse({
        ...validCapabilityPanel,
        contentRefs: [PANEL_ID, PANEL_ID],
      }).success,
    ).toBe(false);
    expect(adminPanelDraftSchema.safeParse({ ...validCapabilityPanel, title: "" }).success).toBe(
      false,
    );
    expect(
      adminPanelDraftSchema.safeParse({ ...validCapabilityPanel, code: "process.exit(1)" }).success,
    ).toBe(false);
  });

  it("normalized stored data carries the render mode's exact payload", () => {
    expect(
      adminPanelDataSchema.safeParse({
        ...validCapabilityPanel,
        description: null,
      }).success,
    ).toBe(true);
    expect(
      adminPanelDataSchema.safeParse({ ...validCapabilityPanel, panelKey: undefined }).success,
    ).toBe(false);
  });
});

describe("admin route contract", () => {
  it("accepts a route draft with a declared permission requirement", () => {
    const parsed = adminRouteDraftSchema.parse(validRoute);
    expect(parsed.path).toBe("/admin/workflows/:workflowId");
    expect(parsed.requiredPermissions).toEqual(["runtime:define", "platform:admin_routes_manage"]);
  });

  it("rejects unknown fields, duplicate permissions and invalid surfaces", () => {
    expect(adminRouteDraftSchema.safeParse({ ...validRoute, handler: "eval" }).success).toBe(false);
    expect(
      adminRouteDraftSchema.safeParse({
        ...validRoute,
        requiredPermissions: ["runtime:define", "runtime:define"],
      }).success,
    ).toBe(false);
    expect(adminRouteDraftSchema.safeParse({ ...validRoute, surface: "admin" }).success).toBe(
      false,
    );
    expect(
      adminRouteDraftSchema.safeParse({ ...validRoute, requiredPermissions: ["not-a-key"] })
        .success,
    ).toBe(false);
    expect(adminRouteDraftSchema.safeParse({ ...validRoute, system: true }).success).toBe(false);
    expect(
      adminRouteSaveSchema.safeParse({ ...validRoute, expectedRevision: 1, system: true }).success,
    ).toBe(false);
  });

  it("normalized stored data requires the system flag and detail routes stay resolvable without navigation metadata", () => {
    expect(adminRouteDataSchema.safeParse(validStoredRoute).success).toBe(true);
    expect(adminRouteDraftSchema.safeParse(validRoute).success).toBe(true);
    expect(adminRouteSaveSchema.safeParse({ ...validRoute, expectedRevision: 1 }).success).toBe(
      true,
    );
    const withoutSystem = { ...validStoredRoute } as Record<string, unknown>;
    delete withoutSystem.system;
    expect(adminRouteDataSchema.safeParse(withoutSystem).success).toBe(false);
  });

  it("rejects removed route navigation fields on data, draft and save schemas", () => {
    expect(adminRouteDataSchema.safeParse(validStoredRoute).success).toBe(true);
    expect(adminRouteDraftSchema.safeParse(validRoute).success).toBe(true);
    const legacy = {
      nav: false,
      profileMenu: true,
      section: "Navigation",
      order: 10,
      icon: "home",
    } as const;
    for (const [key, value] of Object.entries(legacy)) {
      expect(
        adminRouteDataSchema.safeParse({ ...validStoredRoute, [key]: value }).success,
        `data.${key}`,
      ).toBe(false);
      expect(
        adminRouteDraftSchema.safeParse({ ...validRoute, [key]: value }).success,
        `draft.${key}`,
      ).toBe(false);
      expect(
        adminRouteSaveSchema.safeParse({ ...validRoute, [key]: value, expectedRevision: 1 })
          .success,
        `save.${key}`,
      ).toBe(false);
    }
  });

  it("supports optional OR requirements and extension predicates without opening removed fields", () => {
    const draft = adminRouteDraftSchema.parse({
      ...validRoute,
      requiredPermissions: [],
      requiredAnyPermissions: ["content:draft_write", "agent:manage"],
    });
    expect(draft.requiredAnyPermissions).toEqual(["content:draft_write", "agent:manage"]);
    // Duplicate/unknown OR permissions are rejected like the AND list.
    expect(
      adminRouteDraftSchema.safeParse({
        ...validRoute,
        requiredAnyPermissions: ["content:draft_write", "content:draft_write"],
      }).success,
    ).toBe(false);
    expect(
      adminRouteDraftSchema.safeParse({ ...validRoute, requiredAnyPermissions: ["nope"] }).success,
    ).toBe(false);
    // Route-level extension predicate: optional, validated, and round-trips through draft/save/data.
    const extensionDraft = adminRouteDraftSchema.parse({
      ...validRoute,
      requiredExtension: "commerce",
    });
    expect(extensionDraft.requiredExtension).toBe("commerce");
    expect(
      adminRouteDraftSchema.safeParse({ ...validRoute, requiredExtension: "Bad Extension" })
        .success,
    ).toBe(false);
    expect(
      adminRouteSaveSchema.safeParse({
        ...validRoute,
        requiredExtension: "commerce",
        expectedRevision: 1,
      }).success,
    ).toBe(true);
    expect(
      adminRouteDataSchema.safeParse({ ...validStoredRoute, requiredExtension: "commerce" })
        .success,
    ).toBe(true);
  });
});

describe("admin wire shapes", () => {
  it("validates a panel DTO", () => {
    expect(
      adminPanelDtoSchema.safeParse({
        id: PANEL_ID,
        orgId: "platform-org",
        type: "admin_panel",
        status: "draft",
        revision: 1,
        publishedRevision: null,
        data: { ...validCapabilityPanel, description: null },
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("validates a route DTO", () => {
    expect(
      adminRouteDtoSchema.safeParse({
        id: PANEL_ID,
        orgId: "platform-org",
        type: "admin_route",
        status: "published",
        revision: 2,
        publishedRevision: 2,
        data: validStoredRoute,
        createdAt: "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("manifest carries routes and only the referenced panels", () => {
    expect(
      adminManifestSchema.safeParse({
        generatedAt: "2026-12-17T00:00:00.000Z",
        orgType: "platform",
        navigation: { menus: [] },
        routes: [{ id: PANEL_ID, revision: 2, ...validStoredRoute }],
        panels: [
          {
            id: PANEL_ID,
            revision: 2,
            ...validCapabilityPanel,
            description: null,
          },
        ],
      }).success,
    ).toBe(true);
  });

  it("requires the navigation payload and rejects legacy route navigation fields in the manifest", () => {
    const baseManifest = {
      generatedAt: "2026-12-28T00:00:00.000Z",
      orgType: "platform",
      navigation: { menus: [] },
      routes: [],
      panels: [],
    };
    expect(adminManifestSchema.safeParse(baseManifest).success).toBe(true);
    const { navigation: _navigation, ...withoutNavigation } = baseManifest;
    expect(adminManifestSchema.safeParse(withoutNavigation).success).toBe(false);

    const navigation = {
      menus: [
        {
          id: "admin.sidebar",
          nodes: [
            {
              id: "home",
              kind: "link",
              target: { kind: "adminRoute", routeId: PANEL_ID },
            },
            { id: "settings", kind: "group", label: "Settings", children: [] },
          ],
        },
      ],
    };
    const parsed = adminManifestSchema.safeParse({ ...baseManifest, navigation });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.navigation).toEqual(navigation);

    for (const legacy of [
      { nav: false },
      { profileMenu: true },
      { section: "Navigation" },
      { order: 10 },
      { icon: "home" },
    ]) {
      expect(
        adminManifestSchema.safeParse({
          ...baseManifest,
          routes: [{ id: PANEL_ID, revision: 2, ...validStoredRoute, ...legacy }],
        }).success,
      ).toBe(false);
    }

    expect(
      adminManifestSchema.safeParse({
        ...baseManifest,
        navigation: {
          menus: [
            {
              id: "admin.sidebar",
              nodes: [
                {
                  id: "docs",
                  kind: "link",
                  target: { kind: "url", href: "https://example.com/docs" },
                },
              ],
            },
          ],
        },
      }).success,
    ).toBe(false);
  });

  it("strict list queries use limit/cursor and reject offset", () => {
    expect(adminRouteListQuerySchema.safeParse({ limit: "10", status: "draft" }).success).toBe(
      true,
    );
    expect(adminRouteListQuerySchema.safeParse({ surface: "platform" }).success).toBe(true);
    expect(adminRouteListQuerySchema.safeParse({ offset: "10" }).success).toBe(false);
    expect(adminRouteListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
  });

  it("exports the platform-only management and signed-in manifest descriptors", () => {
    expect(platformAdminRouteTable.listPanels.path).toBe(PLATFORM_ADMIN_PANELS_PATH);
    expect(platformAdminRouteTable.listRoutes.path).toBe(PLATFORM_ADMIN_ROUTES_PATH);
    expect(platformAdminRouteTable.manifest.path).toBe("/api/admin/manifest");
    expect(platformAdminRouteTable.createPanel.method).toBe("POST");
    expect(platformAdminRouteTable.publishRoute.path).toBe(
      "/api/platform/admin/routes/:id/publish",
    );
    expect(
      Object.values(platformAdminRouteTable).every((entry) => entry.path.startsWith("/api/")),
    ).toBe(true);
  });
});

describe("semantic admin route path overlap", () => {
  it("treats parameter names as interchangeable and static-vs-parameter as overlapping", () => {
    expect(adminRoutePathsOverlap("/admin/workflows/:workflowId", "/admin/workflows/:id")).toBe(
      true,
    );
    expect(adminRoutePathsOverlap("/admin/workflows/new", "/admin/workflows/:workflowId")).toBe(
      true,
    );
    expect(adminRoutePathsOverlap("/admin/workflows/:workflowId", "/admin/workflows/new")).toBe(
      true,
    );
    expect(
      adminRoutePathsOverlap("/admin/workflows/:workflowId", "/admin/workflows/:workflowId"),
    ).toBe(true);
  });

  it("keeps structurally distinct patterns apart", () => {
    expect(adminRoutePathsOverlap("/admin/workflows/new", "/admin/workflows/archive")).toBe(false);
    expect(adminRoutePathsOverlap("/admin", "/admin/:id")).toBe(false);
    expect(adminRoutePathsOverlap("/admin/workflows/:id", "/admin/workflows/:id/edit")).toBe(false);
    expect(adminRoutePathsOverlap("/admin/settings/agents", "/admin/settings/:section")).toBe(true);
  });
});
