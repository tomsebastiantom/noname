import {
  expandPermissions,
  PERMISSIONS,
  permissionsForServiceRoles,
  ROLE_PERMISSIONS,
  type WriteAudit,
} from "@noname/auth";
import type { AdminRouteData } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { registerVerticalPermissions } from "../../../../server/src/composition/vertical-permissions";
import { isRegisteredAdminPanelCapability } from "../../../../server/src/domains/platform-admin/panel-capabilities";
import {
  createPlatformAdminService,
  PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
  PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND,
  platformAdminListFingerprint,
} from "../../../../server/src/domains/platform-admin/service";
import { createMemoryPlatformAdminStore } from "../../../../server/src/domains/platform-admin/test-store";
import { createCursorCodec } from "../../../../server/src/kernel/http/pagination";
import {
  adminSeedUuid,
  mergeMissingPanelStringProps,
  seedAdminRegistry,
} from "./admin-registry-seed";
import {
  ADMIN_PANEL_SEEDS,
  ADMIN_ROUTE_SEEDS,
  PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
  PLATFORM_LLM_PATH,
  PLATFORM_ONBOARDING_PANEL_KEY,
  PLATFORM_ONBOARDING_PATH,
} from "./admin-registry-seed-data";

const ORG = "platform-org";
const TENANT = "tenant-org";
const ACTOR: WriteAudit = { actorType: "service", actorId: "seed:test" };
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "s".repeat(32) }] });
registerVerticalPermissions();

function setup() {
  const memory = createMemoryPlatformAdminStore();
  let enabledExtensions: string[] = [];
  const service = createPlatformAdminService({
    store: memory.store,
    cursorCodec,
    isKnownPanelKey: (key) =>
      key === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY || isRegisteredAdminPanelCapability(key),
    extensionInstalls: { enabledNames: async () => enabledExtensions },
  });
  return {
    ...memory,
    service,
    setEnabledExtensions(names: string[]) {
      enabledExtensions = names;
    },
  };
}

async function allPanels(service: ReturnType<typeof setup>["service"]) {
  const filter = { status: null, q: null, surface: null };
  const fingerprint = platformAdminListFingerprint("admin_panel", filter);
  const items = [];
  let position: any = null;
  for (;;) {
    const page = await service.listPanels(ORG, filter, { limit: 200, position });
    items.push(...page.items);
    if (!page.nextCursor) return items;
    position = service.codec().decode(page.nextCursor, {
      kind: PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
      fingerprint,
    }) as never;
  }
}

async function allRoutes(service: ReturnType<typeof setup>["service"]) {
  const filter = { status: null, q: null, surface: null };
  const fingerprint = platformAdminListFingerprint("admin_route", filter);
  const items = [];
  let position: any = null;
  for (;;) {
    const page = await service.listRoutes(ORG, filter, { limit: 200, position });
    items.push(...page.items);
    if (!page.nextCursor) return items;
    position = service.codec().decode(page.nextCursor, {
      kind: PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND,
      fingerprint,
    }) as never;
  }
}

function saveInput(data: AdminRouteData, overrides: Record<string, unknown> = {}) {
  return {
    path: data.path,
    panelRef: data.panelRef,
    title: data.title,
    section: data.section,
    order: data.order,
    icon: data.icon,
    surface: data.surface,
    requiredPermissions: data.requiredPermissions,
    requiredAnyPermissions: data.requiredAnyPermissions ?? [],
    ...(data.requiredExtension ? { requiredExtension: data.requiredExtension } : {}),
    nav: data.nav !== false,
    profileMenu: data.profileMenu,
    ...overrides,
  };
}

describe("admin registry seed", () => {
  it("seeds every legacy admin panel and route with deterministic ids, validation, publish and no internal seedKey leak", async () => {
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
      expect("seedKey" in panel.data).toBe(false);
      expect(JSON.stringify(panel)).not.toContain("seedKey");
    }
    for (const route of routes) {
      expect(route.status).toBe("published");
      expect(route.publishedRevision).toBe(route.revision);
      expect("seedKey" in route.data).toBe(false);
      expect(panels.some((panel) => panel.id === route.data.panelRef)).toBe(true);
    }
    // Deterministic ids are derived from the seed key + org; the row key stores the seed identity
    // internally and is never part of the public DTO.
    for (const seed of ADMIN_PANEL_SEEDS) {
      const id = adminSeedUuid(ORG, seed.seedKey);
      expect((await service.getPanel(ORG, id))?.id).toBe(id);
      expect(await service.getPanelSeedKey(ORG, id)).toBe(seed.seedKey);
    }
    for (const seed of ADMIN_ROUTE_SEEDS) {
      const id = adminSeedUuid(ORG, seed.seedKey);
      expect((await service.getRoute(ORG, id))?.id).toBe(id);
      expect(await service.getRouteSeedKey(ORG, id)).toBe(seed.seedKey);
    }

    const managerPanel = panels.find(
      (panel) => panel.data.panelKey === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    );
    expect(managerPanel?.data.renderMode).toBe("capability");
    const managerRoute = routes.find((route) => route.data.path === "/admin/platform/admin-routes");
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

    const paths = new Set(routes.map((route) => route.data.path));
    for (const path of [
      "/admin",
      "/admin/platform",
      "/admin/platform/onboarding",
      "/admin/platform/llm",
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
      "/admin/settings/access",
      "/admin/settings/access/teams",
      "/admin/settings/access/folder-access",
      "/admin/settings/users",
      "/admin/settings/scope",
      "/admin/settings/agents",
      "/admin/settings/ai",
      "/admin/settings/agents/review",
      "/admin/settings/agents/policy",
      "/admin/agents/create",
      "/admin/agents/runs/:runId",
      "/admin/settings/account",
      "/admin/settings/security",
      "/admin/settings/analytics",
      "/admin/settings/flags",
      "/admin/settings/replay",
      "/admin/settings/traces",
    ]) {
      expect(paths.has(path), path).toBe(true);
    }
    // One Access nav item owns the workspace; its tab routes and both legacy URLs are aliases to
    // the same panel with the same manager rule. A second nav row on this panel would duplicate
    // the sidebar entry the cutover deliberately removed.
    const accessPaths = new Set([
      "/admin/settings/access",
      "/admin/settings/access/teams",
      "/admin/settings/access/folder-access",
      "/admin/settings/users",
      "/admin/settings/scope",
    ]);
    const accessPanelId = adminSeedUuid(ORG, "admin_panel.admin_access");
    expect(panels.some((panel) => panel.id === accessPanelId)).toBe(true);
    const accessRoutes = routes.filter((route) => accessPaths.has(route.data.path));
    expect(accessRoutes).toHaveLength(accessPaths.size);
    for (const route of accessRoutes) {
      expect(route.data.panelRef).toBe(accessPanelId);
      expect(route.data.requiredPermissions).toEqual([]);
      expect([...(route.data.requiredAnyPermissions ?? [])].sort()).toEqual(
        [PERMISSIONS.AUTH_MANAGE, PERMISSIONS.SCOPE_MANAGE].sort(),
      );
    }
    expect(
      accessRoutes.filter((route) => route.data.nav !== false).map((route) => route.data.path),
    ).toEqual(["/admin/settings/access"]);
    // Workflow list/editor use the server's definition-reader rule: workflows:draft or runtime:read. The seed must
    // not reintroduce the P1 role widening (no tenant:manage/runtime:define-only gate) and the detail alias matches.
    const workflowRoute = routes.find((route) => route.data.path === "/admin/workflows");
    const workflowAny = [...(workflowRoute?.data.requiredAnyPermissions ?? [])].sort();
    expect(workflowRoute?.data.requiredPermissions).toEqual([]);
    expect(workflowAny).toEqual([PERMISSIONS.RUNTIME_READ, PERMISSIONS.WORKFLOWS_DRAFT].sort());
    expect(workflowRoute?.data.nav).not.toBe(false);
    const detail = routes.find((route) => route.data.path === "/admin/workflows/:workflowId");
    expect(detail?.data.nav).toBe(false);
    expect([...(detail?.data.requiredAnyPermissions ?? [])].sort()).toEqual(workflowAny);
    expect([...(detail?.data.requiredPermissions ?? [])]).toEqual([]);
    expect(detail?.data.section).toBe("Navigation");
    const orders = routes.find((route) => route.data.path === "/admin/orders");
    expect(orders?.data.requiredExtension).toBe("commerce");
    // AI is its own sidebar section: the LLM console + Agents; Integrations keeps a titled tab strip
    // and no longer borrows the first AI section's title for its page chrome.
    const aiRoute = routes.find((route) => route.data.path === "/admin/settings/ai");
    expect(aiRoute?.data).toMatchObject({
      title: "AI & LLM",
      section: "AI",
      order: 170,
      surface: "tenant",
      requiredPermissions: [PERMISSIONS.INTEGRATIONS_MANAGE],
    });
    expect(aiRoute?.data.panelRef).toBe(adminSeedUuid(ORG, "admin_panel.admin_ai"));
    const agentsRoute = routes.find((route) => route.data.path === "/admin/settings/agents");
    expect(agentsRoute?.data.section).toBe("AI");
    const integrationsPanel = panels.find(
      (panel) => panel.id === adminSeedUuid(ORG, "admin_panel.admin_integrations"),
    );
    expect(integrationsPanel?.data.title).toBe("Integrations");
    expect(integrationsPanel?.data.description).toContain("AI providers");
    const review = routes.find((route) => route.data.path === "/admin/settings/agents/review");
    expect(review?.data.nav).toBe(false);
    expect(review?.data.requiredAnyPermissions).toEqual(
      expect.arrayContaining([PERMISSIONS.CONTENT_DRAFT_WRITE]),
    );
    // RFC §9.0: the launcher's composer and run workspace are real deep-link routes in the manifest.
    for (const path of ["/admin/agents/create", "/admin/agents/runs/:runId"]) {
      const route = routes.find((candidate) => candidate.data.path === path);
      expect(route, path).toBeDefined();
      expect(route?.data.nav).toBe(false);
      expect(route?.data.surface).toBe("tenant");
    }
    const create = routes.find((route) => route.data.path === "/admin/agents/create");
    expect(create?.data.requiredAnyPermissions).toEqual(
      expect.arrayContaining([PERMISSIONS.CONTENT_DRAFT_WRITE]),
    );
  });

  it("publishes a platform manifest for the operator, never leaks platform routes to a tenant, and gates extensions", async () => {
    const { service, setEnabledExtensions } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });

    const operator = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: permissionsForServiceRoles(["platform_operator"]),
    });
    expect(operator.orgType).toBe("platform");
    expect(operator.permissions).toEqual(
      expect.arrayContaining([
        PERMISSIONS.RELEASES_PLATFORM_READ,
        PERMISSIONS.RELEASES_PLATFORM_WRITE,
      ]),
    );
    expect(operator.routes.some((route) => route.path === "/admin")).toBe(true);
    expect(operator.routes.some((route) => route.path === "/admin/platform")).toBe(true);
    expect(operator.routes.some((route) => route.path === "/admin/platform/admin-routes")).toBe(
      true,
    );
    const llmRoute = operator.routes.find((route) => route.path === PLATFORM_LLM_PATH);
    expect(llmRoute).toBeDefined();
    expect(llmRoute?.requiredPermissions).toEqual([PERMISSIONS.PLATFORM_LLM_MANAGE]);
    expect(llmRoute?.section).toBe("Platform");
    expect(llmRoute?.surface).toBe("platform");
    const llmPanel = operator.panels.find((panel) => panel.id === llmRoute?.panelRef);
    expect(llmPanel?.title).toBe("Platform LLM");
    expect(llmPanel?.renderMode).toBe("spec");
    expect(llmPanel?.spec).toBeDefined();
    const manager = operator.routes.find((route) => route.path === "/admin/platform/admin-routes");
    expect(operator.panels.find((panel) => panel.id === manager?.panelRef)?.panelKey).toBe(
      PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
    );
    expect(JSON.stringify(operator)).not.toContain("seedKey");

    // Onboarding is the only platform create path: platform write, off the nav, and seeded.
    const onboardingRoute = operator.routes.find(
      (route) => route.path === PLATFORM_ONBOARDING_PATH,
    );
    expect(onboardingRoute).toBeDefined();
    expect(onboardingRoute).toMatchObject({
      title: "Onboard a tenant",
      section: "Platform",
      surface: "platform",
      nav: false,
      requiredPermissions: [PERMISSIONS.RELEASES_PLATFORM_WRITE],
    });
    const onboardingPanel = operator.panels.find((panel) => panel.id === onboardingRoute?.panelRef);
    expect(onboardingPanel).toMatchObject({
      title: "Onboard a tenant",
      renderMode: "spec",
    });
    expect(ADMIN_PANEL_SEEDS.some((seed) => seed.key === PLATFORM_ONBOARDING_PANEL_KEY)).toBe(true);
    const onboardingSpec = JSON.stringify(onboardingPanel?.spec);
    expect(onboardingSpec).toContain("PlatformTenantOnboarding");
    expect(onboardingSpec).toContain("defaultLocaleLabel");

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
    expect(tenant.routes.some((route) => route.path === PLATFORM_ONBOARDING_PATH)).toBe(false);
    expect(tenant.routes.some((route) => route.path === PLATFORM_LLM_PATH)).toBe(false);
    expect(
      tenant.panels.some((panel) => panel.panelKey === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY),
    ).toBe(false);
    expect(tenant.panels.some((panel) => panel.id === llmPanel?.id)).toBe(false);
    expect(tenant.panels.some((panel) => panel.id === onboardingPanel?.id)).toBe(false);
    expect(tenant.routes.some((route) => route.path === "/admin")).toBe(true);
    expect(tenant.routes.some((route) => route.path === "/admin/workflows/:workflowId")).toBe(true);
    expect(tenant.routes.some((route) => route.path === "/admin/agents/create")).toBe(true);
    expect(tenant.routes.some((route) => route.path === "/admin/agents/runs/:runId")).toBe(true);

    const customer = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: ROLE_PERMISSIONS.customer,
    });
    expect(customer.routes.some((route) => route.path === "/admin")).toBe(false);
    expect(customer.routes.some((route) => route.path === "/admin/settings/account")).toBe(true);

    // Stale permission but no installed extension: no Orders route/panel.
    expect(tenant.routes.some((route) => route.path === "/admin/orders")).toBe(false);
    const ordersPermissions = [...ROLE_PERMISSIONS.admin, "commerce:orders_view"];
    const staleReader = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: ordersPermissions,
    });
    expect(staleReader.routes.some((route) => route.path === "/admin/orders")).toBe(false);
    // The extension is installed: the same caller now sees the route and its panel.
    setEnabledExtensions(["commerce"]);
    const installedReader = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: ordersPermissions,
    });
    expect(installedReader.routes.some((route) => route.path === "/admin/orders")).toBe(true);
    expect(
      installedReader.panels.some((panel) => panel.title === "Orders" || panel.spec !== undefined),
    ).toBe(true);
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
      pendingDrafts: [],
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
    const managerRoute = afterRoutes.find(
      (route) => route.data.path === "/admin/platform/admin-routes",
    );
    const versions = await service.listRouteVersions(ORG, managerRoute!.id, {
      limit: 50,
      position: null,
    });
    expect(versions.items).toHaveLength(1);
  });

  it("never overwrites operator edits on re-seed and locks nav on system routes", async () => {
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
      input: { ...saveInput(home.data), title: "Operator title", expectedRevision: home.revision },
    });
    const manager = routes.find((route) => route.data.path === "/admin/platform/admin-routes")!;
    const renamedManager = await service.saveRoute({
      orgId: ORG,
      id: manager.id,
      actor: ACTOR,
      input: {
        ...saveInput(manager.data),
        title: "Renamed manager",
        expectedRevision: manager.revision,
      },
    });

    const third = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(third.routes).toEqual({
      created: 0,
      updated: 0,
      published: 0,
      unchanged: ADMIN_ROUTE_SEEDS.length,
    });
    expect(third.panels).toEqual({
      created: 0,
      updated: 0,
      published: 0,
      unchanged: ADMIN_PANEL_SEEDS.length,
      pendingDrafts: [],
    });
    const restored = (await allRoutes(service)).find((route) => route.id === home.id)!;
    expect(restored.data.title).toBe("Operator title");
    expect(restored.revision).toBe(edited.revision);
    expect(restored.publishedRevision).toBe(home.revision);
    const managerAfter = (await allRoutes(service)).find((route) => route.id === manager.id)!;
    expect(managerAfter.data.title).toBe("Renamed manager");
    expect(managerAfter.revision).toBe(renamedManager.revision);

    await expect(
      service.archiveRoute(ORG, manager.id, managerAfter.revision, ACTOR),
    ).rejects.toMatchObject({
      code: "SYSTEM_ROUTE_LOCKED",
    });
    // System routes also freeze nav membership, so the manager cannot be hidden from the sidebar.
    await expect(
      service.saveRoute({
        orgId: ORG,
        id: manager.id,
        actor: ACTOR,
        input: {
          ...saveInput(managerAfter.data),
          nav: false,
          expectedRevision: managerAfter.revision,
        },
      }),
    ).rejects.toMatchObject({ code: "SYSTEM_ROUTE_LOCKED" });
    await expect(
      service.saveRoute({
        orgId: ORG,
        id: manager.id,
        actor: ACTOR,
        input: {
          ...saveInput(managerAfter.data),
          path: "/admin/platform/moved",
          expectedRevision: managerAfter.revision,
        },
      }),
    ).rejects.toMatchObject({ code: "SYSTEM_ROUTE_LOCKED" });
  });

  it("adds a new label to an old published panel while keeping the operator's values", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const id = adminSeedUuid(ORG, "admin_panel.admin_platform");
    const panel = await service.getPanel(ORG, id);
    if (!panel?.data.spec) throw new Error("platform panel was not seeded as a spec");
    const elements = panel.data.spec.elements as Record<
      string,
      { type?: string; props?: Record<string, unknown> }
    >;
    const tenants = elements.platformTenants;
    expect(tenants?.type).toBe("PlatformTenantsAdmin");
    expect(tenants?.props?.languagesLabel).toBe("Languages");
    expect(tenants?.props?.onboardingHref).toBe(PLATFORM_ONBOARDING_PATH);
    expect(tenants?.props?.onboardingLinkLabel).toBe("Onboard a tenant");
    const { languagesLabel: _removed, ...withoutLanguages } = tenants?.props ?? {};
    // Simulate an older published panel: the onboarding link and invite-failed notice did not exist yet,
    // and the operator had edited the empty copy.
    const {
      onboardingHref: _href,
      onboardingLinkLabel: _link,
      inviteFailedNoticeTemplate: _inviteFailed,
      ...legacyPanel
    } = withoutLanguages;
    const edited = await service.savePanel({
      orgId: ORG,
      id,
      actor: ACTOR,
      input: {
        title: panel.data.title,
        description: panel.data.description,
        renderMode: "spec",
        spec: {
          ...panel.data.spec,
          elements: {
            ...elements,
            platformTenants: {
              ...tenants,
              props: { ...legacyPanel, emptyLabel: "Operator empty" },
            },
          },
        },
        contentRefs: panel.data.contentRefs,
        expectedRevision: panel.revision,
      },
    });
    await service.publishPanel(ORG, id, edited.revision, ACTOR);

    const reseeded = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(reseeded.panels.updated).toBe(1);
    expect(reseeded.panels.published).toBe(1);
    const restored = await service.getPanel(ORG, id);
    const restoredTenants = restored?.data.spec?.elements.platformTenants as
      { props?: Record<string, unknown> } | undefined;
    expect(restoredTenants?.props?.languagesLabel).toBe("Languages");
    expect(restoredTenants?.props?.onboardingHref).toBe(PLATFORM_ONBOARDING_PATH);
    expect(restoredTenants?.props?.onboardingLinkLabel).toBe("Onboard a tenant");
    expect(restoredTenants?.props?.inviteFailedNoticeTemplate).toBe(
      "Invite failed for {email}. The tenant was not changed.",
    );
    expect(restoredTenants?.props?.emptyLabel).toBe("Operator empty");
    // The removed inline-create labels are not re-added by the seed.
    expect(restoredTenants?.props).not.toHaveProperty("newTenantSlugLabel");
    expect(restoredTenants?.props).not.toHaveProperty("createLabel");
    expect(restored?.revision).toBeGreaterThan(edited.revision);
    expect(restored?.publishedRevision).toBe(restored?.revision);
  });

  it("migrates a known old label default while preserving tenant-customized copy", async () => {
    const seedSpec = {
      root: "panel",
      elements: {
        agentPolicyForm: {
          type: "AgentPolicyForm",
          props: {
            killSwitchUpdatedColumnHeader: "Updated",
            savedMessage: "Policy saved.",
          },
        },
      },
    };
    const oldSpec = {
      root: "panel",
      elements: {
        agentPolicyForm: {
          type: "AgentPolicyForm",
          props: {
            killSwitchUpdatedColumnHeader: "Changed",
          },
        },
      },
    };
    const migrations = [
      { elementId: "agentPolicyForm", prop: "killSwitchUpdatedColumnHeader", from: "Changed" },
    ];
    const migrated = mergeMissingPanelStringProps(oldSpec, seedSpec, migrations);
    expect(migrated.changed).toBe(true);
    expect(
      (migrated.spec.elements.agentPolicyForm as { props: Record<string, unknown> }).props,
    ).toMatchObject({ killSwitchUpdatedColumnHeader: "Updated", savedMessage: "Policy saved." });

    const customized = {
      root: "panel",
      elements: {
        agentPolicyForm: {
          type: "AgentPolicyForm",
          props: {
            killSwitchUpdatedColumnHeader: "Operator column",
            savedMessage: "Policy saved.",
          },
        },
      },
    };
    const preserved = mergeMissingPanelStringProps(customized, seedSpec, migrations);
    expect(preserved.changed).toBe(false);
    expect(preserved.spec).toBe(customized);
  });

  it("backfills missing route icons on an already-published seed route", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const home = (await allRoutes(service)).find(
      (route) => route.data.path === "/admin" && route.data.surface === "tenant",
    )!;
    const cleared = await service.saveRoute({
      orgId: ORG,
      id: home.id,
      actor: ACTOR,
      input: { ...saveInput(home.data), icon: null, expectedRevision: home.revision },
    });
    await service.publishRoute(ORG, home.id, cleared.revision, ACTOR);

    const next = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(next.routes.updated).toBe(1);
    expect(next.routes.published).toBe(1);
    const restored = (await allRoutes(service)).find((route) => route.id === home.id)!;
    expect(restored.data.icon).toBe("home");
    expect(restored.revision).toBe(restored.publishedRevision);
  });

  it("does not overwrite a custom icon on an operator-edited published route", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const home = (await allRoutes(service)).find(
      (route) => route.data.path === "/admin" && route.data.surface === "tenant",
    )!;
    const customized = await service.saveRoute({
      orgId: ORG,
      id: home.id,
      actor: ACTOR,
      input: { ...saveInput(home.data), icon: "workflow", expectedRevision: home.revision },
    });
    await service.publishRoute(ORG, home.id, customized.revision, ACTOR);

    const next = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(next.routes.updated).toBe(0);
    expect(next.routes.published).toBe(0);
    const restored = (await allRoutes(service)).find((route) => route.id === home.id)!;
    expect(restored.data.icon).toBe("workflow");
  });

  it("re-seeds the old policy column and adds the new layout/content labels to published panels", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });

    const policyId = adminSeedUuid(ORG, "admin_panel.admin_agents_policy");
    const policy = await service.getPanel(ORG, policyId);
    const policySpec = policy?.data.spec as
      | {
          root: string;
          elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
        }
      | undefined;
    if (!policy || !policySpec) throw new Error("policy panel was not seeded as a spec");
    const policyProps = policySpec.elements.agentPolicyForm?.props ?? {};
    const policyEdited = await service.savePanel({
      orgId: ORG,
      id: policyId,
      actor: ACTOR,
      input: {
        title: policy.data.title,
        description: policy.data.description,
        renderMode: "spec",
        spec: {
          ...policySpec,
          elements: {
            ...policySpec.elements,
            agentPolicyForm: {
              ...policySpec.elements.agentPolicyForm,
              props: {
                ...policyProps,
                killSwitchUpdatedColumnHeader: "Changed",
                policySectionTitle: "Operator policy",
              },
            },
          },
        },
        contentRefs: policy.data.contentRefs,
        expectedRevision: policy.revision,
      },
    });
    await service.publishPanel(ORG, policyId, policyEdited.revision, ACTOR);

    for (const [panelKey, elementId] of [
      ["admin_layout", "layoutAdmin"],
      ["admin_content", "contentAdmin"],
    ] as const) {
      const id = adminSeedUuid(ORG, `admin_panel.${panelKey}`);
      const panel = await service.getPanel(ORG, id);
      const spec = panel?.data.spec as
        | {
            root: string;
            elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
          }
        | undefined;
      if (!panel || !spec) throw new Error(`panel ${panelKey} was not seeded as a spec`);
      const props = spec.elements[elementId]?.props ?? {};
      const oldProps: Record<string, unknown> = { ...props };
      delete oldProps.savedMessage;
      delete oldProps.saveChangesLabel;
      delete oldProps.sessionUnavailableLabel;
      delete oldProps.folderReadOnlyHint;
      const edited = await service.savePanel({
        orgId: ORG,
        id,
        actor: ACTOR,
        input: {
          title: panel.data.title,
          description: panel.data.description,
          renderMode: "spec",
          spec: {
            ...spec,
            elements: {
              ...spec.elements,
              [elementId]: { ...spec.elements[elementId], props: oldProps },
            },
          },
          contentRefs: panel.data.contentRefs,
          expectedRevision: panel.revision,
        },
      });
      await service.publishPanel(ORG, id, edited.revision, ACTOR);
    }

    const reseeded = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(reseeded.panels.updated).toBe(3);
    const restoredPolicy = await service.getPanel(ORG, policyId);
    const restoredPolicyProps =
      (
        restoredPolicy?.data.spec?.elements.agentPolicyForm as
          { props?: Record<string, unknown> } | undefined
      )?.props ?? {};
    expect(restoredPolicyProps.killSwitchUpdatedColumnHeader).toBe("Updated");
    expect(restoredPolicyProps.policySectionTitle).toBe("Operator policy");

    const layoutId = adminSeedUuid(ORG, "admin_panel.admin_layout");
    const restoredLayout = await service.getPanel(ORG, layoutId);
    const restoredLayoutProps =
      (
        restoredLayout?.data.spec?.elements.layoutAdmin as
          { props?: Record<string, unknown> } | undefined
      )?.props ?? {};
    expect(restoredLayoutProps.savedMessage).toBe("Layout saved.");
    expect(restoredLayoutProps.saveChangesLabel).toBe("Save changes");
    expect(restoredLayoutProps.sessionUnavailableLabel).toContain("permissions");
    expect(restoredLayoutProps.folderReadOnlyHint).toBe(
      "Your role can keep this folder but cannot browse the folder list.",
    );

    const contentId = adminSeedUuid(ORG, "admin_panel.admin_content");
    const restoredContent = await service.getPanel(ORG, contentId);
    const restoredContentProps =
      (
        restoredContent?.data.spec?.elements.contentAdmin as
          { props?: Record<string, unknown> } | undefined
      )?.props ?? {};
    expect(restoredContentProps.folderReadOnlyHint).toBe(
      "Your role can keep this folder but cannot browse the folder list.",
    );
  });

  it("re-seeds stored admin_access People labels to the truthful copy", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const id = adminSeedUuid(ORG, "admin_panel.admin_access");
    const panel = await service.getPanel(ORG, id);
    const spec = panel?.data.spec as
      | {
          root: string;
          elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
        }
      | undefined;
    if (!panel || !spec) throw new Error("admin_access panel was not seeded as a spec");
    const props = spec.elements.people?.props ?? {};
    const oldProps: Record<string, unknown> = {
      ...props,
      objectAccessLabel: "Teams & folders",
      objectAccessHint: "Object access is managed in Access → Folder access.",
      accessEmptyLabel: "No team or folder access.",
    };
    const edited = await service.savePanel({
      orgId: ORG,
      id,
      actor: ACTOR,
      input: {
        title: panel.data.title,
        description: panel.data.description,
        renderMode: "spec",
        spec: {
          ...spec,
          elements: {
            ...spec.elements,
            people: { ...spec.elements.people, props: oldProps },
          },
        },
        contentRefs: panel.data.contentRefs,
        expectedRevision: panel.revision,
      },
    });
    await service.publishPanel(ORG, id, edited.revision, ACTOR);

    const reseeded = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(reseeded.panels.updated).toBe(1);
    expect(reseeded.panels.published).toBe(1);
    const restored = await service.getPanel(ORG, id);
    const restoredProps =
      (restored?.data.spec?.elements.people as { props?: Record<string, unknown> } | undefined)
        ?.props ?? {};
    expect(restoredProps.objectAccessLabel).toBe("Teams, folders & documents");
    expect(restoredProps.objectAccessHint).toBe(
      "Teams are managed in Access → Teams, folder access in Access → Folder access, and direct document access on the document.",
    );
    expect(restoredProps.accessEmptyLabel).toBe("No team, folder or direct document grant.");
    expect(restoredProps.accessDocumentsLabel).toBe("Documents");
    expect(restored?.publishedRevision).toBe(restored?.revision);
  });

  it("adds accessDocumentsLabel while migrating the stored admin_access defaults", () => {
    const seed = ADMIN_PANEL_SEEDS.find((entry) => entry.key === "admin_access");
    const seedSpec = seed?.spec as
      | {
          root: string;
          elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
        }
      | undefined;
    if (!seed || !seedSpec || !seed.labelMigrations) {
      throw new Error("admin_access seed has no label migrations");
    }
    const seedPeople = seedSpec.elements.people;
    if (!seedPeople) throw new Error("admin_access seed has no people element");
    const oldProps: Record<string, unknown> = {
      ...seedPeople.props,
      objectAccessLabel: "Teams & folders",
      objectAccessHint: "Object access is managed in Access → Folder access.",
      accessEmptyLabel: "No team or folder access.",
    };
    delete oldProps.accessDocumentsLabel;
    const oldSpec = {
      ...seedSpec,
      elements: {
        ...seedSpec.elements,
        people: { ...seedPeople, props: oldProps },
      },
    };
    const migrated = mergeMissingPanelStringProps(oldSpec, seedSpec, seed.labelMigrations);
    expect(migrated.changed).toBe(true);
    const props = (migrated.spec.elements.people as { props?: Record<string, unknown> } | undefined)
      ?.props;
    expect(props?.objectAccessLabel).toBe("Teams, folders & documents");
    expect(props?.objectAccessHint).toBe(
      "Teams are managed in Access → Teams, folder access in Access → Folder access, and direct document access on the document.",
    );
    expect(props?.accessEmptyLabel).toBe("No team, folder or direct document grant.");
    expect(props?.accessDocumentsLabel).toBe("Documents");
  });

  it("migrates the stored admin_orders cancellation title to the new question", () => {
    const seed = ADMIN_PANEL_SEEDS.find((entry) => entry.key === "admin_orders");
    const seedSpec = seed?.spec as
      | {
          root: string;
          elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
        }
      | undefined;
    if (!seed || !seedSpec || !seed.labelMigrations) {
      throw new Error("admin_orders seed has no label migrations");
    }
    const orders = seedSpec.elements.ordersAdmin;
    if (!orders) throw new Error("admin_orders seed has no ordersAdmin element");
    const oldSpec = {
      ...seedSpec,
      elements: {
        ...seedSpec.elements,
        ordersAdmin: {
          ...orders,
          props: {
            ...orders.props,
            cancelConfirmLabel: "Cancel this order? This will not automatically issue a refund.",
          },
        },
      },
    };
    const migrated = mergeMissingPanelStringProps(oldSpec, seedSpec, seed.labelMigrations);
    expect(migrated.changed).toBe(true);
    const props = (
      migrated.spec.elements.ordersAdmin as { props?: Record<string, unknown> } | undefined
    )?.props;
    expect(props?.cancelConfirmLabel).toBe("Cancel this order?");
  });

  it("reports a seeded panel with an unpublished draft and migrates after that draft is published", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const policyId = adminSeedUuid(ORG, "admin_panel.admin_agents_policy");
    const initial = await service.getPanel(ORG, policyId);
    const initialSpec = initial?.data.spec as
      | {
          root: string;
          elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
        }
      | undefined;
    if (!initial || !initialSpec) throw new Error("policy panel was not seeded as a spec");
    const initialProps = initialSpec.elements.agentPolicyForm?.props ?? {};

    const saveDraft = async (revision: number, props: Record<string, unknown>) => {
      return service.savePanel({
        orgId: ORG,
        id: policyId,
        actor: ACTOR,
        input: {
          title: initial.data.title,
          description: initial.data.description,
          renderMode: "spec",
          spec: {
            ...initialSpec,
            elements: {
              ...initialSpec.elements,
              agentPolicyForm: {
                ...initialSpec.elements.agentPolicyForm,
                props,
              },
            },
          },
          contentRefs: initial.data.contentRefs,
          expectedRevision: revision,
        },
      });
    };

    // Live panel has the old copy; a newer draft already exists.
    const oldLive = await saveDraft(initial.revision, {
      ...initialProps,
      killSwitchUpdatedColumnHeader: "Changed",
    });
    const oldPublished = await service.publishPanel(ORG, policyId, oldLive.revision, ACTOR);
    const pending = await saveDraft(oldPublished.revision, {
      ...initialProps,
      killSwitchUpdatedColumnHeader: "Changed",
      policySectionTitle: "Operator draft",
    });

    const skipped = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(skipped.panels.pendingDrafts).toContain("admin_agents_policy");
    expect(skipped.panels.updated).toBe(0);
    expect((await service.getPanel(ORG, policyId))?.revision).toBe(pending.revision);

    await service.publishPanel(ORG, policyId, pending.revision, ACTOR);
    const restored = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(restored.panels.updated).toBe(1);
    const liveProps = (
      (await service.getPanel(ORG, policyId))?.data.spec?.elements.agentPolicyForm as
        { props?: Record<string, unknown> } | undefined
    )?.props;
    expect(liveProps?.killSwitchUpdatedColumnHeader).toBe("Updated");
    expect(liveProps?.policySectionTitle).toBe("Operator draft");
  });

  it("retries publication of a draft seed record left by an earlier failed create/publish run", async () => {
    const { service } = setup();
    let failPanelPublish = true;
    let failRoutePublish = true;
    const flaky = {
      ...service,
      async publishPanel(orgId: string, id: string, expectedRevision: number, actor: WriteAudit) {
        if (failPanelPublish) {
          failPanelPublish = false;
          throw new Error("simulated panel publish failure");
        }
        return service.publishPanel(orgId, id, expectedRevision, actor);
      },
      async publishRoute(orgId: string, id: string, expectedRevision: number, actor: WriteAudit) {
        if (failRoutePublish) {
          failRoutePublish = false;
          throw new Error("simulated route publish failure");
        }
        return service.publishRoute(orgId, id, expectedRevision, actor);
      },
    };

    await expect(seedAdminRegistry(flaky, ORG, { actor: ACTOR })).rejects.toThrow(
      "simulated panel publish failure",
    );
    const afterPanelFailure = await allPanels(service);
    expect(afterPanelFailure).toHaveLength(1);
    expect(afterPanelFailure[0]?.status).toBe("draft");
    expect(afterPanelFailure[0]?.publishedRevision).toBeNull();
    expect(await allRoutes(service)).toHaveLength(0);

    await expect(seedAdminRegistry(flaky, ORG, { actor: ACTOR })).rejects.toThrow(
      "simulated route publish failure",
    );
    const panelsAfterRouteFailure = await allPanels(service);
    expect(panelsAfterRouteFailure).toHaveLength(ADMIN_PANEL_SEEDS.length);
    expect(panelsAfterRouteFailure.every((panel) => panel.status === "published")).toBe(true);
    const routesAfterFailure = await allRoutes(service);
    expect(routesAfterFailure).toHaveLength(1);
    expect(routesAfterFailure[0]?.status).toBe("draft");
    expect(routesAfterFailure[0]?.publishedRevision).toBeNull();

    const final = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(final.panels).toEqual({
      created: 0,
      updated: 0,
      published: 0,
      unchanged: ADMIN_PANEL_SEEDS.length,
      pendingDrafts: [],
    });
    const finalPanels = await allPanels(service);
    const finalRoutes = await allRoutes(service);
    expect(finalPanels).toHaveLength(ADMIN_PANEL_SEEDS.length);
    expect(finalRoutes).toHaveLength(ADMIN_ROUTE_SEEDS.length);
    for (const row of [...finalPanels, ...finalRoutes]) {
      expect(row.status).toBe("published");
      expect(row.publishedRevision).toBe(row.revision);
    }
  });

  it("projects manifest panel specs for the caller's effective permissions", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });

    // A spec with a write action prop and a visible read-only block.
    const panel = await service.createPanel(
      ORG,
      {
        title: "Projection probe",
        description: null,
        renderMode: "spec",
        spec: {
          root: "panel",
          elements: {
            panel: {
              type: "StackBase",
              props: { direction: "column", gap: 16, align: "stretch" },
              children: ["mount", "text"],
            },
            mount: {
              type: "MountAction",
              props: { action: "createPlatformTenant" },
            },
            text: { type: "TextBase", props: { content: "Read-only probe" } },
          },
        },
        contentRefs: [],
      },
      ACTOR,
    );
    const publishedPanel = await service.publishPanel(ORG, panel.id, panel.revision, ACTOR);
    const route = await service.createRoute(
      ORG,
      {
        path: "/admin/projection-probe",
        panelRef: publishedPanel.id,
        title: "Projection probe",
        section: "Platform",
        order: 90,
        surface: "platform",
        requiredPermissions: [],
        nav: false,
      },
      ACTOR,
    );
    await service.publishRoute(ORG, route.id, route.revision, ACTOR);

    const readOnly = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    const readOnlyRoute = readOnly.routes.find((item) => item.path === "/admin/projection-probe");
    expect(readOnlyRoute).toBeDefined();
    const readOnlySpec = JSON.stringify(
      readOnly.panels.find((item) => item.id === publishedPanel.id)?.spec,
    );
    expect(readOnlySpec).not.toContain("createPlatformTenant");
    expect(readOnlySpec).toContain("Read-only probe");

    const writer = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.RELEASES_PLATFORM_WRITE],
    });
    expect(
      JSON.stringify(writer.panels.find((item) => item.id === publishedPanel.id)?.spec),
    ).toContain("createPlatformTenant");

    // Real platform panel: without the read permission its components are projected away and
    // the route disappears; with it the read-only components remain.
    const platformPanelRoute = (await allRoutes(service)).find(
      (item) => item.data.path === "/admin/platform",
    )!;
    const hidden = await service.createRoute(
      ORG,
      {
        path: "/admin/projection-platform",
        panelRef: platformPanelRoute.data.panelRef,
        title: "Platform projection",
        section: "Platform",
        order: 91,
        surface: "platform",
        requiredPermissions: [],
        nav: false,
      },
      ACTOR,
    );
    await service.publishRoute(ORG, hidden.id, hidden.revision, ACTOR);
    const noRead = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(noRead.routes.some((item) => item.path === "/admin/projection-platform")).toBe(false);
    const withRead = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(withRead.routes.some((item) => item.path === "/admin/projection-platform")).toBe(true);
    expect(
      JSON.stringify(withRead.panels.find((item) => item.id === platformPanelRoute.data.panelRef)),
    ).toContain("PlatformTenantsAdmin");
  });

  it("finds seed records regardless of more than one page of user-created records", async () => {
    const { service } = setup();
    for (let index = 0; index < 205; index += 1) {
      await service.createPanel(
        ORG,
        {
          title: `User panel ${index}`,
          description: null,
          renderMode: "capability",
          panelKey: PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
          contentRefs: [],
        },
        ACTOR,
      );
    }
    const first = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(first.panels.created).toBe(ADMIN_PANEL_SEEDS.length);
    expect(first.routes.created).toBe(ADMIN_ROUTE_SEEDS.length);
    const second = await seedAdminRegistry(service, ORG, { actor: ACTOR });
    expect(second.panels.created).toBe(0);
    expect(second.routes.created).toBe(0);
    expect(await allPanels(service)).toHaveLength(205 + ADMIN_PANEL_SEEDS.length);
    expect(await allRoutes(service)).toHaveLength(ADMIN_ROUTE_SEEDS.length);
  });

  it("prevents duplicate rows under two concurrent seed runs", async () => {
    const { service } = setup();
    const results = await Promise.allSettled([
      seedAdminRegistry(service, ORG, { actor: ACTOR }),
      seedAdminRegistry(service, ORG, { actor: ACTOR }),
    ]);
    // Both invocations should complete: a deterministic-id/key collision is re-read as the
    // existing row, and a lost publication race is re-read as the published row.
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const panels = await allPanels(service);
    const routes = await allRoutes(service);
    expect(panels).toHaveLength(ADMIN_PANEL_SEEDS.length);
    expect(routes).toHaveLength(ADMIN_ROUTE_SEEDS.length);
    expect(new Set(panels.map((panel) => panel.id)).size).toBe(panels.length);
    expect(new Set(routes.map((route) => route.id)).size).toBe(routes.length);
  });

  it("recovers when two seed runs backfill the same legacy route icon", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });
    const home = (await allRoutes(service)).find(
      (route) => route.data.path === "/admin" && route.data.surface === "tenant",
    )!;
    const cleared = await service.saveRoute({
      orgId: ORG,
      id: home.id,
      actor: ACTOR,
      input: { ...saveInput(home.data), icon: null, expectedRevision: home.revision },
    });
    await service.publishRoute(ORG, home.id, cleared.revision, ACTOR);

    const results = await Promise.allSettled([
      seedAdminRegistry(service, ORG, { actor: ACTOR }),
      seedAdminRegistry(service, ORG, { actor: ACTOR }),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const restored = (await allRoutes(service)).find((route) => route.id === home.id)!;
    expect(restored.data.icon).toBe("home");
  });

  it("puts display language inside My account on both surfaces and keeps the fallback operator-only", async () => {
    const { service } = setup();
    await seedAdminRegistry(service, ORG, { actor: ACTOR });

    const routes = await allRoutes(service);
    const routeAt = (path: string) => routes.find((route) => route.data.path === path);
    const panels = await allPanels(service);
    const panelFor = (route: (typeof routes)[number] | undefined) =>
      panels.find((panel) => panel.id === route?.data.panelRef);

    const account = routeAt("/admin/settings/account");
    expect(account).toMatchObject({
      status: "published",
      data: {
        title: "My account",
        section: "Account",
        order: 300,
        surface: "tenant",
        requiredPermissions: [],
        profileMenu: true,
      },
    });
    const accountPanel = panelFor(account);
    expect(accountPanel?.data.title).toBe("My account");
    expect(
      Object.values(accountPanel?.data.spec?.elements ?? {}).some(
        (element) => (element as { type?: string }).type === "DisplayLanguageForm",
      ),
    ).toBe(true);
    expect(JSON.stringify(accountPanel)).not.toContain("loadUserPreferences");
    expect(routeAt("/admin/settings/account/language")).toBeUndefined();

    const platformAccount = routeAt("/admin/platform/account");
    expect(platformAccount).toMatchObject({
      status: "published",
      data: {
        title: "My account",
        section: "Account",
        order: 60,
        surface: "platform",
        system: true,
        requiredPermissions: [PERMISSIONS.RELEASES_PLATFORM_READ],
        profileMenu: true,
      },
    });
    expect(
      Object.values(panelFor(platformAccount)?.data.spec?.elements ?? {}).some(
        (element) => (element as { type?: string }).type === "AccountPage",
      ),
    ).toBe(true);
    expect(
      Object.values(panelFor(platformAccount)?.data.spec?.elements ?? {}).some(
        (element) => (element as { type?: string }).type === "DisplayLanguageForm",
      ),
    ).toBe(true);
    expect(JSON.stringify(panelFor(platformAccount))).not.toContain("loadUserPreferences");
    expect(routeAt("/admin/platform/language")).toBeUndefined();

    const fallback = routeAt("/admin/platform/language-fallback");
    expect(fallback).toMatchObject({
      status: "published",
      data: {
        title: "Admin fallback language",
        section: "Platform",
        order: 50,
        surface: "platform",
        system: true,
        requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE],
      },
    });
    expect(fallback?.data.nav).not.toBe(false);
    const fallbackPanel = panelFor(fallback);
    expect(fallbackPanel?.data.title).toBe("Admin fallback language");
    expect(
      Object.values(fallbackPanel?.data.spec?.elements ?? {}).some(
        (element) => (element as { type?: string }).type === "PlatformAdminFallbackForm",
      ),
    ).toBe(true);
    expect(JSON.stringify(fallbackPanel)).not.toContain("loadPlatformAdminLanguage");

    // Existing languages panel remains its own seeded record.
    expect(panelFor(routeAt("/admin/settings/languages"))?.data.title).toBe("Languages");

    // The tenant My account page is self-service; the display-language card inside it is visible to
    // any signed-in account (the API remains self-only). Neither gets platform routes.
    const editor = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: expandPermissions(["editor"]),
    });
    expect(editor.routes.some((route) => route.path === "/admin/settings/account")).toBe(true);
    expect(editor.routes.some((route) => route.path.startsWith("/admin/platform/language"))).toBe(
      false,
    );
    const customer = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: expandPermissions(["customer"]),
    });
    expect(customer.routes.some((route) => route.path === "/admin/settings/account")).toBe(true);
    expect(JSON.stringify(customer.panels)).toContain("DisplayLanguageForm");

    // Platform operator gets My account and the fallback; a platform caller with only
    // releases:platform_read gets My account but not the fallback setting.
    const operator = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: permissionsForServiceRoles(["platform_operator"]),
    });
    expect(operator.routes.some((route) => route.path === "/admin/platform/account")).toBe(true);
    expect(operator.routes.some((route) => route.path === "/admin/platform/language")).toBe(false);
    expect(
      operator.routes.some((route) => route.path === "/admin/platform/language-fallback"),
    ).toBe(true);
    const readOnly = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.RELEASES_PLATFORM_READ],
    });
    expect(readOnly.routes.some((route) => route.path === "/admin/platform/account")).toBe(true);
    expect(readOnly.routes.some((route) => route.path === "/admin/platform/language")).toBe(false);
    expect(
      readOnly.routes.some((route) => route.path === "/admin/platform/language-fallback"),
    ).toBe(false);
  });
});
