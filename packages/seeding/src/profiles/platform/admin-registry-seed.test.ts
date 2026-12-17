import { PERMISSIONS, ROLE_PERMISSIONS, permissionsForServiceRoles, type WriteAudit } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { createPlatformAdminService } from "../../../../server/src/domains/platform-admin/service";
import { isRegisteredAdminPanelCapability } from "../../../../server/src/domains/platform-admin/panel-capabilities";
import { registerVerticalPermissions } from "../../../../server/src/composition/vertical-permissions";
import { createMemoryPlatformAdminStore } from "../../../../server/src/domains/platform-admin/test-store";
import { createCursorCodec } from "../../../../server/src/kernel/http/pagination";
import { seedAdminRegistry } from "./admin-registry-seed";
import {
  ADMIN_PANEL_SEEDS,
  ADMIN_ROUTE_SEEDS,
  PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
} from "./admin-registry-seed-data";

const ORG = "platform-org";
const TENANT = "tenant-org";
const ACTOR: WriteAudit = { actorType: "service", actorId: "seed:test" };
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "s".repeat(32) }] });
registerVerticalPermissions();

function setup() {
  const memory = createMemoryPlatformAdminStore();
  const service = createPlatformAdminService({
    store: memory.store,
    cursorCodec,
    isKnownPanelKey: (key) =>
      key === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY || isRegisteredAdminPanelCapability(key),
  });
  return { ...memory, service };
}

async function allPanels(service: ReturnType<typeof setup>["service"]) {
  return (
    await service.listPanels(
      ORG,
      { status: null, q: null, surface: null },
      { limit: 200, position: null },
    )
  ).items;
}

async function allRoutes(service: ReturnType<typeof setup>["service"]) {
  return (
    await service.listRoutes(
      ORG,
      { status: null, q: null, surface: null },
      { limit: 200, position: null },
    )
  ).items;
}

describe("admin registry seed", () => {
  it("seeds every legacy admin panel and route through validation, publish and system protections", async () => {
    const { service } = setup();
    const summary = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(summary.panels.created).toBe(ADMIN_PANEL_SEEDS.length);
    expect(summary.routes.created).toBe(ADMIN_ROUTE_SEEDS.length);

    const panels = await allPanels(service);
    const routes = await allRoutes(service);
    expect(panels).toHaveLength(ADMIN_PANEL_SEEDS.length);
    expect(routes).toHaveLength(ADMIN_ROUTE_SEEDS.length);
    for (const panel of panels) {
      expect(panel.status).toBe("published");
      expect(panel.publishedRevision).toBe(panel.revision);
      expect(panel.data.seedKey).toMatch(/^admin_panel\./);
    }
    for (const route of routes) {
      expect(route.status).toBe("published");
      expect(route.publishedRevision).toBe(route.revision);
      expect(route.data.seedKey).toMatch(/^admin_route\./);
      expect(panels.some((panel) => panel.id === route.data.panelRef)).toBe(true);
    }

    const managerPanel = panels.find(
      (panel) => panel.data.panelKey === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    );
    expect(managerPanel?.data.renderMode).toBe("capability");
    const managerRoute = routes.find(
      (route) => route.data.path === "/admin/platform/admin-routes",
    );
    expect(managerRoute).toMatchObject({
      status: "published",
      data: {
        title: "Admin panels & routes",
        section: "Platform",
        surface: "platform",
        order: 20,
        system: true,
        requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
      },
    });
    expect(managerRoute?.data.panelRef).toBe(managerPanel?.id);

    // Every old path survives, including the nested/detail routes and aliases.
    const paths = new Set(routes.map((route) => route.data.path));
    for (const path of [
      "/admin",
      "/admin/platform",
      "/admin/routes",
      "/admin/content/:contentType",
      "/admin/forms",
      "/admin/workflows",
      "/admin/workflows/:workflowId",
      "/admin/layout",
      "/admin/layout/:templateName",
      "/admin/orders",
      "/admin/orders/:orderId",
      "/admin/settings/auth",
      "/admin/settings/login",
      "/admin/settings/agents",
      "/admin/settings/agents/review",
      "/admin/settings/agents/policy",
      "/admin/settings/account",
      "/admin/settings/security",
      "/admin/settings/analytics",
      "/admin/settings/flags",
      "/admin/settings/replay",
      "/admin/settings/traces",
    ]) {
      expect(paths.has(path), path).toBe(true);
    }
    const detail = routes.find((route) => route.data.path === "/admin/workflows/:workflowId");
    expect(detail?.data.nav).toBe(false);
    expect(detail?.data.section).toBe("Navigation");
    const review = routes.find(
      (route) => route.data.path === "/admin/settings/agents/review",
    );
    expect(review?.data.nav).toBe(false);
    expect(review?.data.requiredAnyPermissions).toEqual(
      expect.arrayContaining([PERMISSIONS.CONTENT_DRAFT_WRITE]),
    );
  });

  it("publishes a platform manifest for the operator and never leaks a platform route to a tenant", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });

    const operator = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: permissionsForServiceRoles(["platform_operator"]),
    });
    expect(operator.orgType).toBe("platform");
    expect(operator.routes.some((route) => route.path === "/admin")).toBe(true);
    expect(operator.routes.some((route) => route.path === "/admin/platform")).toBe(true);
    expect(operator.routes.some((route) => route.path === "/admin/platform/admin-routes")).toBe(
      true,
    );
    const manager = operator.routes.find((route) => route.path === "/admin/platform/admin-routes");
    expect(operator.panels.find((panel) => panel.id === manager?.panelRef)?.panelKey).toBe(
      PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    );

    const tenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: ROLE_PERMISSIONS.admin,
    });
    expect(tenant.orgType).toBe("tenant");
    expect(tenant.routes.some((route) => route.surface === "platform")).toBe(false);
    expect(tenant.routes.some((route) => route.path === "/admin/platform/admin-routes")).toBe(
      false,
    );
    expect(tenant.routes.some((route) => route.path === "/admin/platform")).toBe(false);
    expect(tenant.panels.some((panel) => panel.panelKey === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY)).toBe(
      false,
    );
    expect(tenant.routes.some((route) => route.path === "/admin")).toBe(true);
    expect(tenant.routes.some((route) => route.path === "/admin/workflows/:workflowId")).toBe(true);

    // The dashboard's OR-requirement is any staff permission: a storefront-only customer does
    // not get it, while the self-service account page (no requirement) remains visible.
    const customer = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: ROLE_PERMISSIONS.customer,
    });
    expect(customer.routes.some((route) => route.path === "/admin")).toBe(false);
    expect(customer.routes.some((route) => route.path === "/admin/settings/account")).toBe(true);

    // The commerce orders route exists, but only for a caller holding its declared permission.
    expect(tenant.routes.some((route) => route.path === "/admin/orders")).toBe(false);
    const commerceReader = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [...ROLE_PERMISSIONS.admin, "commerce:orders_view"],
    });
    expect(commerceReader.routes.some((route) => route.path === "/admin/orders")).toBe(true);
  });

  it("is idempotent: a second run creates no rows, bumps no revision and adds no snapshot", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const beforePanels = await allPanels(service);
    const beforeRoutes = await allRoutes(service);
    const before = new Map([
      ...beforePanels.map((row) => [row.id, row.revision] as const),
      ...beforeRoutes.map((row) => [row.id, row.revision] as const),
    ]);

    const second = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(second.panels).toEqual({
      created: 0,
      updated: 0,
      published: 0,
      unchanged: ADMIN_PANEL_SEEDS.length,
    });
    expect(second.routes).toEqual({
      created: 0,
      updated: 0,
      published: 0,
      unchanged: ADMIN_ROUTE_SEEDS.length,
    });
    const afterPanels = await allPanels(service);
    const afterRoutes = await allRoutes(service);
    expect(afterPanels).toHaveLength(beforePanels.length);
    expect(afterRoutes).toHaveLength(beforeRoutes.length);
    for (const row of [...afterPanels, ...afterRoutes]) {
      expect(row.revision).toBe(before.get(row.id));
      expect(row.publishedRevision).toBe(row.revision);
    }
    const managerRoute = afterRoutes.find((route) => route.data.path === "/admin/platform/admin-routes");
    const versions = await service.listRouteVersions(
      ORG,
      managerRoute!.id,
      { limit: 50, position: null },
    );
    expect(versions.items).toHaveLength(1);
  });

  it("re-publishes canonical data after a draft edit and keeps system routes locked", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const routes = await allRoutes(service);
    const home = routes.find(
      (route) => route.data.path === "/admin" && route.data.surface === "tenant",
    )!;
    const edited = await service.saveRoute({
      orgId: ORG,
      id: home.id,
      actor: ACTOR,
      input: {
        path: home.data.path,
        panelRef: home.data.panelRef,
        title: "Operator title",
        section: home.data.section,
        order: home.data.order,
        icon: home.data.icon,
        surface: home.data.surface,
        requiredPermissions: home.data.requiredPermissions,
        requiredAnyPermissions: home.data.requiredAnyPermissions ?? [],
        nav: home.data.nav !== false,
        expectedRevision: home.revision,
      },
    });
    expect(edited.publishedRevision).toBe(home.revision);

    const third = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(third.routes.updated).toBe(1);
    expect(third.routes.published).toBe(1);
    const restored = (await allRoutes(service)).find((route) => route.id === home.id)!;
    expect(restored.data.title).toBe("Dashboard");
    expect(restored.status).toBe("published");
    expect(restored.publishedRevision).toBe(restored.revision);
    expect(restored.revision).toBeGreaterThan(edited.revision);

    const manager = (await allRoutes(service)).find(
      (route) => route.data.path === "/admin/platform/admin-routes",
    )!;
    await expect(service.archiveRoute(ORG, manager.id, manager.revision, ACTOR)).rejects.toMatchObject({
      code: "SYSTEM_ROUTE_LOCKED",
    });
    await expect(
      service.saveRoute({
        orgId: ORG,
        id: manager.id,
        actor: ACTOR,
        input: {
          path: "/admin/platform/moved",
          panelRef: manager.data.panelRef,
          title: manager.data.title,
          section: manager.data.section,
          order: manager.data.order,
          icon: manager.data.icon,
          surface: manager.data.surface,
          requiredPermissions: manager.data.requiredPermissions,
          requiredAnyPermissions: manager.data.requiredAnyPermissions ?? [],
          nav: manager.data.nav !== false,
          expectedRevision: manager.revision,
        },
      }),
    ).rejects.toMatchObject({ code: "SYSTEM_ROUTE_LOCKED" });
  });
});
