import { describe, expect, it } from "vitest";
import {
  adminManifestSchema,
  adminPanelDataSchema,
  adminPanelDraftSchema,
  adminPanelDtoSchema,
  adminPanelSaveSchema,
  adminRouteDataSchema,
  adminRouteDraftSchema,
  adminRouteDtoSchema,
  adminRouteListQuerySchema,
  adminRoutePathsOverlap,
  adminRoutePathSchema,
  adminRouteSaveSchema,
  isValidAdminRoutePath,
  platformAdminRouteTable,
  PLATFORM_ADMIN_PANELS_PATH,
  PLATFORM_ADMIN_ROUTES_PATH,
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
  section: "workflow",
  order: 10,
  icon: "workflow",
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
    expect(
      adminPanelDraftSchema.safeParse({ ...validSpecPanel, spec: undefined }).success,
    ).toBe(false);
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
    expect(
      adminPanelDraftSchema.safeParse({ ...validCapabilityPanel, title: "" }).success,
    ).toBe(false);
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
    expect(parsed.requiredPermissions).toEqual([
      "runtime:define",
      "platform:admin_routes_manage",
    ]);
  });

  it("rejects unknown fields, duplicate permissions and invalid surfaces", () => {
    expect(
      adminRouteDraftSchema.safeParse({ ...validRoute, handler: "eval" }).success,
    ).toBe(false);
    expect(
      adminRouteDraftSchema.safeParse({
        ...validRoute,
        requiredPermissions: ["runtime:define", "runtime:define"],
      }).success,
    ).toBe(false);
    expect(adminRouteDraftSchema.safeParse({ ...validRoute, surface: "admin" }).success).toBe(false);
    expect(
      adminRouteDraftSchema.safeParse({ ...validRoute, requiredPermissions: ["not-a-key"] })
        .success,
    ).toBe(false);
    expect(adminRouteDraftSchema.safeParse({ ...validRoute, system: true }).success).toBe(false);
    expect(
      adminRouteSaveSchema.safeParse({ ...validRoute, expectedRevision: 1, system: true }).success,
    ).toBe(false);
  });

  it("normalized stored data requires the system flag and nullable icon", () => {
    expect(
      adminRouteDataSchema.safeParse({ ...validStoredRoute, icon: null }).success,
    ).toBe(true);
    const withoutSystem = { ...validStoredRoute } as Record<string, unknown>;
    delete withoutSystem.system;
    expect(adminRouteDataSchema.safeParse(withoutSystem).success).toBe(false);
  });

  it("supports optional OR requirements and nav visibility without opening them to HTTP callers", () => {
    const draft = adminRouteDraftSchema.parse({
      ...validRoute,
      requiredPermissions: [],
      requiredAnyPermissions: ["content:draft_write", "agent:manage"],
      nav: false,
    });
    expect(draft.requiredAnyPermissions).toEqual(["content:draft_write", "agent:manage"]);
    expect(draft.nav).toBe(false);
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
    // seedKey is stored/normalized state for the seed runner only. Create bodies reject it; a save
    // may return its DTO unchanged (parse accepts it) but the service ignores it and keeps the stored key.
    expect(adminRouteDataSchema.safeParse({ ...validStoredRoute, seedKey: "admin_route.home" }).success).toBe(
      true,
    );
    expect(adminRouteDataSchema.safeParse({ ...validStoredRoute, seedKey: "Bad Key" }).success).toBe(false);
    expect(adminRouteDraftSchema.safeParse({ ...validRoute, seedKey: "admin_route.home" }).success).toBe(
      false,
    );
    expect(
      adminRouteSaveSchema.safeParse({ ...validRoute, expectedRevision: 1, seedKey: "admin_route.home" })
        .success,
    ).toBe(true);
    expect(adminPanelDataSchema.safeParse({ ...validCapabilityPanel, seedKey: "admin_panel.home" }).success).toBe(
      true,
    );
    expect(adminPanelDraftSchema.safeParse({ ...validCapabilityPanel, seedKey: "admin_panel.home" }).success).toBe(
      false,
    );
    // A save accepts the DTO field (ignored by the service) so manager UI saves do not 400.
    expect(
      adminPanelSaveSchema.safeParse({
        ...validCapabilityPanel,
        seedKey: "admin_panel.home",
        expectedRevision: 1,
      }).success,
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
    expect(Object.values(platformAdminRouteTable).every((entry) => entry.path.startsWith("/api/"))).toBe(
      true,
    );
  });
});

describe("semantic admin route path overlap", () => {
  it("treats parameter names as interchangeable and static-vs-parameter as overlapping", () => {
    expect(
      adminRoutePathsOverlap("/admin/workflows/:workflowId", "/admin/workflows/:id"),
    ).toBe(true);
    expect(adminRoutePathsOverlap("/admin/workflows/new", "/admin/workflows/:workflowId")).toBe(
      true,
    );
    expect(adminRoutePathsOverlap("/admin/workflows/:workflowId", "/admin/workflows/new")).toBe(
      true,
    );
    expect(adminRoutePathsOverlap("/admin/workflows/:workflowId", "/admin/workflows/:workflowId")).toBe(
      true,
    );
  });

  it("keeps structurally distinct patterns apart", () => {
    expect(adminRoutePathsOverlap("/admin/workflows/new", "/admin/workflows/archive")).toBe(false);
    expect(adminRoutePathsOverlap("/admin", "/admin/:id")).toBe(false);
    expect(
      adminRoutePathsOverlap("/admin/workflows/:id", "/admin/workflows/:id/edit"),
    ).toBe(false);
    expect(adminRoutePathsOverlap("/admin/settings/agents", "/admin/settings/:section")).toBe(
      true,
    );
  });
});
