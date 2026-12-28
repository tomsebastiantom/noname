import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import {
  type AdminLanguagePack,
  type AdminManifestNavigation,
  type MenuNode,
} from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { registerVerticalPermissions } from "../../composition/vertical-permissions";
import { createCursorCodec } from "../../kernel/http/pagination";
import { createAdminLanguageService } from "./admin-language";
import { createMemoryAdminLanguageStore } from "./admin-language-memory";
import type { PlatformAdminNavigationEntry, PlatformAdminService } from "./ports";
import { createPlatformAdminService } from "./service";
import { createMemoryPlatformAdminStore } from "./test-store";

const ORG = "platform-org";
const TENANT = "tenant-org";
const ACTOR: WriteAudit = { actorType: "human", actorId: "operator-1" };
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "n".repeat(32) }] });
const GHOST_ROUTE = "99999999-9999-4999-8999-999999999999";
registerVerticalPermissions();
const SITE_DOMAIN_PROPS = {
  title: "Site domain",
  description: "Base site domain description",
  slugLabel: "Site address",
  slugPlaceholder: "your-store",
  hint: "Lowercase letters, numbers and hyphens.",
  saveLabel: "Save domain",
  savingLabel: "Saving…",
  loadingLabel: "Loading…",
  successMessage: "Site address saved.",
  renameMayHaveLanded: "The rename may have been saved.",
};

function setup(
  options: { packs?: AdminLanguagePack[]; preferences?: Record<string, string> } = {},
) {
  const memory = createMemoryPlatformAdminStore();
  const entries: PlatformAdminNavigationEntry[] = [];
  const requestedOrgs: string[] = [];
  let enabledExtensions: string[] = [];
  const languageStore = options.packs
    ? createMemoryAdminLanguageStore({
        packs: options.packs,
        preferences: options.preferences ?? {},
      })
    : null;
  const languageService = languageStore
    ? createAdminLanguageService({ store: languageStore.store })
    : null;
  const service = createPlatformAdminService({
    store: memory.store,
    cursorCodec,
    navigation: {
      async listPublishedNavigationMenus(orgId) {
        requestedOrgs.push(orgId);
        return entries;
      },
    },
    extensionInstalls: { enabledNames: async () => enabledExtensions },
    ...(languageService
      ? {
          adminLanguage: {
            resolveForManifest: ({ userId }) => languageService.resolveForManifest(userId),
          },
        }
      : {}),
  });
  return {
    ...memory,
    service,
    entries,
    requestedOrgs,
    setMenus(menus: PlatformAdminNavigationEntry[]) {
      entries.splice(0, entries.length, ...menus);
    },
    setEnabledExtensions(names: string[]) {
      enabledExtensions = names;
    },
  };
}

async function publishPanel(service: PlatformAdminService, title: string, spec: unknown) {
  const created = await service.createPanel(
    ORG,
    { title, renderMode: "spec", spec: spec as never },
    ACTOR,
  );
  return service.publishPanel(ORG, created.id, created.revision, ACTOR);
}

async function publishRoute(
  service: PlatformAdminService,
  input: {
    key: string;
    path: string;
    panelRef: string;
    title: string;
    surface?: "tenant" | "platform" | "both";
    requiredPermissions?: string[];
    requiredExtension?: string;
  },
) {
  const created = await service.createRoute(
    ORG,
    {
      path: input.path,
      panelRef: input.panelRef,
      title: input.title,
      section: "Navigation",
      order: 10,
      surface: input.surface ?? "tenant",
      requiredPermissions: input.requiredPermissions ?? [],
      ...(input.requiredExtension ? { requiredExtension: input.requiredExtension } : {}),
    },
    ACTOR,
    { key: `admin_route.${input.key}` },
  );
  return service.publishRoute(ORG, created.id, created.revision, ACTOR);
}

function link(id: string, routeId: string, extra: Record<string, unknown> = {}): MenuNode {
  return { id, kind: "link", ...extra, target: { kind: "adminRoute", routeId } } as MenuNode;
}

function menuEntry(menu: string, nodes: MenuNode[]): PlatformAdminNavigationEntry {
  return { documentId: `doc-${menu}`, data: { title: menu, menu, nodes } };
}

const BASIC_SPEC = { root: "panel", elements: { panel: { type: "StackBase" } } };
const GATED_SPEC = {
  root: "panel",
  elements: {
    panel: {
      type: "StackBase",
      props: { direction: "column", gap: 16, align: "stretch" },
      children: ["siteDomain"],
    },
    siteDomain: { type: "SiteDomainForm", props: SITE_DOMAIN_PROPS },
  },
};

async function seedManifestFixtures(service: PlatformAdminService) {
  const basic = await publishPanel(service, "Basic panel", BASIC_SPEC);
  const gated = await publishPanel(service, "Gated panel", GATED_SPEC);
  const home = await publishRoute(service, {
    key: "home",
    path: "/admin",
    panelRef: basic.id,
    title: "Dashboard",
  });
  const content = await publishRoute(service, {
    key: "content",
    path: "/admin/content",
    panelRef: basic.id,
    title: "Content",
    requiredPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
  });
  const orders = await publishRoute(service, {
    key: "orders",
    path: "/admin/orders",
    panelRef: basic.id,
    title: "Orders",
    requiredPermissions: ["commerce:orders_view"],
    requiredExtension: "commerce",
  });
  const gatedRoute = await publishRoute(service, {
    key: "gated",
    path: "/admin/gated",
    panelRef: gated.id,
    title: "Gated",
  });
  const detail = await publishRoute(service, {
    key: "orders.detail",
    path: "/admin/orders/:orderId",
    panelRef: basic.id,
    title: "Orders",
  });
  const account = await publishRoute(service, {
    key: "account",
    path: "/admin/settings/account",
    panelRef: basic.id,
    title: "My account",
  });
  const platformHome = await publishRoute(service, {
    key: "platform.home",
    path: "/admin/platform",
    panelRef: basic.id,
    title: "Platform home",
    surface: "platform",
  });
  const platformManager = await publishRoute(service, {
    key: "platform.admin-routes",
    path: "/admin/platform/admin-routes",
    panelRef: basic.id,
    title: "Admin panels & routes",
    surface: "platform",
    requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
  });
  const platformAccount = await publishRoute(service, {
    key: "platform.account",
    path: "/admin/platform/account",
    panelRef: basic.id,
    title: "My account",
    surface: "platform",
  });

  const menus: PlatformAdminNavigationEntry[] = [
    menuEntry("admin.sidebar", [
      {
        id: "primary",
        kind: "group",
        children: [
          link("home", home.id),
          link("content", content.id),
          link("orders", orders.id),
          link("ghost", GHOST_ROUTE),
        ],
      },
      {
        id: "settings",
        kind: "group",
        label: "Settings",
        children: [link("gated", gatedRoute.id)],
      },
      {
        id: "platform",
        kind: "group",
        label: "Platform",
        children: [
          link("platform.home", platformHome.id),
          link("platform.admin-routes", platformManager.id),
        ],
      },
      {
        id: "observability",
        kind: "group",
        label: "Observability",
        children: [link("observability-missing", GHOST_ROUTE)],
      },
    ]),
    menuEntry("admin.profile", [
      link("account", account.id),
      link("platform.account", platformAccount.id),
    ]),
  ];
  return {
    panels: { basic, gated },
    routes: {
      home,
      content,
      orders,
      gated: gatedRoute,
      detail,
      account,
      platformHome,
      platformManager,
      platformAccount,
    },
    menus,
  };
}

function ids(nodes: readonly MenuNode[]): string[] {
  return nodes.map((node) => node.id);
}

function requireMenu(
  navigation: AdminManifestNavigation | undefined,
  menuId: string,
): AdminManifestNavigation["menus"][number] {
  const menu = navigation?.menus.find((candidate) => candidate.id === menuId);
  if (!menu) throw new Error(`missing manifest menu ${menuId}`);
  return menu;
}

describe("manifest.navigation from the platform-org navigation entries", () => {
  it("projects the single shared menu list against the caller's surviving routes and prunes links, groups and menus", async () => {
    const { service, setMenus, setEnabledExtensions, requestedOrgs } = setup();
    const fixture = await seedManifestFixtures(service);
    setMenus(fixture.menus);
    setEnabledExtensions(["commerce"]);

    const tenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [
        PERMISSIONS.CONTENT_DRAFT_WRITE,
        PERMISSIONS.TENANT_MANAGE,
        "commerce:orders_view",
      ],
    });
    expect(tenant.orgType).toBe("tenant");
    // The server read the platform org's entries for a tenant caller (never tenant content HTTP).
    expect(requestedOrgs).toEqual([ORG]);
    const tenantSidebar = requireMenu(tenant.navigation, "admin.sidebar");
    const tenantProfile = requireMenu(tenant.navigation, "admin.profile");
    expect(tenant.navigation?.menus.map((menu) => menu.id)).toEqual([
      "admin.sidebar",
      "admin.profile",
    ]);
    expect(ids(tenantSidebar.nodes)).toEqual(["primary", "settings"]);
    const tenantPrimary = tenantSidebar.nodes[0]!;
    expect(tenantPrimary.kind === "group" ? ids(tenantPrimary.children) : []).toEqual([
      "home",
      "content",
      "orders",
    ]);
    expect(tenantPrimary.kind === "group" ? tenantPrimary.children[0] : null).toMatchObject({
      label: "Dashboard",
    });
    const tenantSettings = tenantSidebar.nodes[1]!;
    expect(tenantSettings.kind === "group" ? ids(tenantSettings.children) : []).toEqual(["gated"]);
    expect(ids(tenantProfile.nodes)).toEqual(["account"]);
    // Detail/alias route stays resolvable in routes; no menu node targets it.
    expect(tenant.routes.some((route) => route.id === fixture.routes.detail.id)).toBe(true);
    const linkTargets = (tenant.navigation?.menus ?? []).flatMap((menu) =>
      menu.nodes.flatMap((node) =>
        node.kind === "link"
          ? [node.target.kind === "adminRoute" ? node.target.routeId : ""]
          : node.children.flatMap((child) =>
              child.kind === "link" && child.target.kind === "adminRoute"
                ? [child.target.routeId]
                : [],
            ),
      ),
    );
    expect(linkTargets).not.toContain(fixture.routes.detail.id);

    // Permission filtering: content route needs content:draft_write; does not relate to the panel.
    const noContent = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.TENANT_MANAGE, "commerce:orders_view"],
    });
    const noContentSidebar = noContent.navigation?.menus.find(
      (menu) => menu.id === "admin.sidebar",
    );
    expect(noContentSidebar?.nodes.map((node) => node.id)).toEqual(["primary", "settings"]);
    expect(
      noContentSidebar?.nodes[0]?.kind === "group" ? ids(noContentSidebar.nodes[0].children) : [],
    ).toEqual(["home", "orders"]);

    // Route permission: with the extension installed but `commerce:orders_view` absent, the
    // Orders route is filtered before projection and its link disappears from the sidebar.
    const noOrdersPermission = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.TENANT_MANAGE],
    });
    expect(noOrdersPermission.routes.some((route) => route.id === fixture.routes.orders.id)).toBe(
      false,
    );
    const noOrdersSidebar = noOrdersPermission.navigation?.menus.find(
      (menu) => menu.id === "admin.sidebar",
    );
    expect(
      noOrdersSidebar?.nodes[0]?.kind === "group" ? ids(noOrdersSidebar.nodes[0].children) : [],
    ).toEqual(["home", "content"]);

    // Extension filtering: orders link disappears when commerce is not installed.
    setEnabledExtensions([]);
    const withoutExtension = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.TENANT_MANAGE],
    });
    const noExtensionSidebar = withoutExtension.navigation?.menus.find(
      (menu) => menu.id === "admin.sidebar",
    );
    expect(
      noExtensionSidebar?.nodes[0]?.kind === "group"
        ? ids(noExtensionSidebar.nodes[0].children)
        : [],
    ).toEqual(["home", "content"]);

    // Panel projection: the gated panel (SiteDomainForm -> tenant:manage) is dropped for a caller
    // without tenant:manage, so its route disappears and the Settings group loses its only child.
    setEnabledExtensions(["commerce"]);
    const noTenantManage = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, "commerce:orders_view"],
    });
    expect(noTenantManage.routes.map((route) => route.title).sort()).toEqual([
      "Content",
      "Dashboard",
      "My account",
      "Orders",
      "Orders",
    ]);
    const noTenantSidebar = noTenantManage.navigation?.menus.find(
      (menu) => menu.id === "admin.sidebar",
    );
    expect(noTenantSidebar?.nodes.map((node) => node.id)).toEqual(["primary"]);
    expect(
      noTenantSidebar?.nodes[0]?.kind === "group" ? ids(noTenantSidebar.nodes[0].children) : [],
    ).toEqual(["home", "content", "orders"]);
  });

  it("serves the platform caller its own shared menus: only platform routes/links, no tenant actions", async () => {
    const { service, setMenus, setEnabledExtensions } = setup();
    const fixture = await seedManifestFixtures(service);
    setMenus(fixture.menus);
    setEnabledExtensions(["commerce"]);

    const platform = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(platform.orgType).toBe("platform");
    const sidebar = platform.navigation?.menus.find((menu) => menu.id === "admin.sidebar");
    expect(sidebar?.nodes.map((node) => node.id)).toEqual(["platform"]);
    const platformGroup = sidebar?.nodes[0];
    expect(platformGroup?.kind === "group" ? ids(platformGroup.children) : []).toEqual([
      "platform.home",
      "platform.admin-routes",
    ]);
    expect(platformGroup?.kind === "group" ? platformGroup.label : null).toBe("Platform");
    const profile = platform.navigation?.menus.find((menu) => menu.id === "admin.profile");
    expect(ids(profile?.nodes ?? [])).toEqual(["platform.account"]);
    expect(platform.routes.every((route) => route.surface !== "tenant")).toBe(true);
    const json = JSON.stringify(platform.navigation);
    expect(json).not.toContain("orders");
    expect(json).not.toContain("Dashboard");
    expect(json).not.toContain("Content");

    const withoutManagerPermission = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    const limitedGroup = withoutManagerPermission.navigation?.menus.find(
      (menu) => menu.id === "admin.sidebar",
    )?.nodes[0];
    expect(limitedGroup?.kind === "group" ? ids(limitedGroup.children) : []).toEqual([
      "platform.home",
    ]);
  });

  it("applies admin-language navigation overrides after projection: localized route titles default labels, and packs cannot label unlabelled groups or resurrect pruned nodes", async () => {
    const base: AdminLanguagePack = { locale: "en-US" };
    const fr: AdminLanguagePack = {
      locale: "fr-CA",
      routes: { "admin_route.home": { title: "Tableau de bord" } },
      navigation: {
        // Structural primary group: the application must ignore this pack entry.
        primary: "Principal",
        settings: "Paramètres",
        orders: "Commandes",
        gated: "Protégé",
        observability: "Observabilité",
        platform: "Plateforme",
      },
    };
    const { service, setMenus, setEnabledExtensions } = setup({
      packs: [base, fr],
      preferences: { "u-fr": "fr-CA" },
    });
    const fixture = await seedManifestFixtures(service);
    setMenus(fixture.menus);
    setEnabledExtensions(["commerce"]);

    const tenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [
        PERMISSIONS.CONTENT_DRAFT_WRITE,
        PERMISSIONS.TENANT_MANAGE,
        "commerce:orders_view",
      ],
      userId: "u-fr",
    });
    const sidebar = requireMenu(tenant.navigation, "admin.sidebar");
    const primary = sidebar.nodes[0]!;
    expect(primary).not.toHaveProperty("label");
    if (primary.kind === "group") {
      // home has no navigation pack key: its label defaults to the localized route title.
      expect(primary.children[0]).toMatchObject({ id: "home", label: "Tableau de bord" });
      expect(primary.children[1]).toMatchObject({ id: "content", label: "Content" });
      expect(primary.children[2]).toMatchObject({ id: "orders", label: "Commandes" });
    }
    const settings = sidebar.nodes[1]!;
    expect(settings).toMatchObject({ id: "settings", label: "Paramètres" });
    if (settings.kind === "group") {
      expect(settings.children[0]).toMatchObject({ id: "gated", label: "Protégé" });
    }
    // The Observability group has only a missing target: pruned, and its pack label has no effect.
    expect(sidebar.nodes.map((node) => node.id)).toEqual(["primary", "settings"]);
    expect(JSON.stringify(tenant.navigation)).not.toContain("Observabilité");
    // Platform group is absent for the tenant; its pack label does not appear.
    expect(JSON.stringify(tenant.navigation)).not.toContain("Plateforme");

    // A caller without tenant:manage has Settings/gated and orders pruned: pack labels for them
    // match no surviving node and are skipped.
    setEnabledExtensions([]);
    const limited = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      userId: "u-fr",
    });
    const limitedSidebar = limited.navigation?.menus.find((menu) => menu.id === "admin.sidebar");
    expect(limitedSidebar?.nodes.map((node) => node.id)).toEqual(["primary"]);
    expect(JSON.stringify(limited.navigation)).not.toContain("Paramètres");
    expect(JSON.stringify(limited.navigation)).not.toContain("Protégé");
    expect(JSON.stringify(limited.navigation)).not.toContain("Commandes");

    // Platform caller: labelled platform group override still applies to the surviving group.
    const platform = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
      userId: "u-fr",
    });
    const platformGroup = platform.navigation?.menus.find((menu) => menu.id === "admin.sidebar")
      ?.nodes[0];
    expect(platformGroup).toMatchObject({ id: "platform", label: "Plateforme" });
  });

  it("fails the whole manifest with a typed INVALID_NAVIGATION error for a malformed stored navigation list", async () => {
    const { service, setMenus } = setup();
    const fixture = await seedManifestFixtures(service);
    // Same published route set, but the stored published menu list is malformed (duplicate node id).
    setMenus([
      menuEntry("admin.sidebar", [
        link("home", fixture.routes.home.id),
        link("home", fixture.routes.content.id),
      ]),
    ]);
    await expect(
      service.manifest({
        platformOrgId: ORG,
        callerOrgId: TENANT,
        permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      }),
    ).rejects.toMatchObject({
      code: "INVALID_NAVIGATION",
      details: { field: "navigation_menu" },
    });

    setMenus([
      menuEntry("admin.sidebar", [link("home", fixture.routes.home.id)]),
      menuEntry("admin.sidebar", [link("content", fixture.routes.content.id)]),
    ]);
    await expect(
      service.manifest({
        platformOrgId: ORG,
        callerOrgId: TENANT,
        permissions: [],
      }),
    ).rejects.toMatchObject({ code: "INVALID_NAVIGATION" });
  });

  it("emits present-but-empty navigation when the platform org has no published entries (L140 precondition)", async () => {
    const { service, setMenus } = setup();
    const fixture = await seedManifestFixtures(service);
    setMenus([]);
    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });
    // Representation: no safe distinction exists between "not seeded" and a caller whose menu
    // legitimately pruned to empty, so the field is present with an empty menu list.
    expect(manifest.navigation).toEqual({ menus: [] });
    expect(manifest.routes.some((route) => route.id === fixture.routes.home.id)).toBe(true);
  });
});
