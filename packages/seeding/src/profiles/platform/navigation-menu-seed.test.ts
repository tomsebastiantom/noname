import { ADMIN_NAVIGATION_CONTENT_TYPE, type MenuNode } from "@noname/contracts";
import { expandPermissions, permissionsForServiceRoles } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { registerVerticalPermissions } from "../../../../server/src/composition/vertical-permissions";
import { NotFoundError, ValidationError } from "../../../../server/src/kernel/errors/domain-error";
import type {
  ContentPublicationSlice,
  ContentTypeDTO,
  DocumentDTO,
} from "../../../../server/src/kernel/documents/ports";
import { createContentTypesService } from "../../../../server/src/domains/documents/services/content-types.service";
import { createContentService } from "../../../../server/src/domains/documents/services/content.service";
import {
  DOCUMENT_TYPE_RULES,
  PLATFORM_DOCUMENT_TYPES,
  RESERVED_CONTENT_TYPE_NAMES,
} from "../../../../server/src/domains/documents/validation/document-type-rules";
import { isRegisteredAdminPanelCapability } from "../../../../server/src/domains/platform-admin/panel-capabilities";
import { projectAdminNavigation } from "../../../../server/src/domains/platform-admin/navigation";
import type { PlatformAdminNavigationReader } from "../../../../server/src/domains/platform-admin/ports";
import { createPlatformAdminService } from "../../../../server/src/domains/platform-admin/service";
import { createMemoryPlatformAdminStore } from "../../../../server/src/domains/platform-admin/test-store";
import { createCursorCodec } from "../../../../server/src/kernel/http/pagination";
import { adminSeedUuid, seedAdminRegistry } from "./admin-registry-seed";
import {
  ADMIN_ROUTE_SEEDS,
  PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
} from "./admin-registry-seed-data";
import {
  ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA,
  seedAdminNavigationMenus,
} from "./navigation-menu-seed";
import {
  materializeAdminNavigationMenus,
  navigationMenuSeedDefinitions,
  type NavigationMenuSeedDefinition,
} from "./navigation-menu-seed-data";

const ORG = "platform-org";
const TENANT = "tenant-org";
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "s".repeat(32) }] });
registerVerticalPermissions();

function clone<T>(value: T): T {
  return structuredClone(value);
}

/**
 * A stateful in-memory content stack with the same observable contract as the Postgres adapter
 * for the parts the navigation seed exercises: content types, draft rows, revision-checked shared
 * publication, and the publication summary attached to admin reads.
 */
function createMemoryContent() {
  const types = new Map<string, ContentTypeDTO>();
  const rows = new Map<string, DocumentDTO>();
  const publications = new Map<string, ContentPublicationSlice[]>();
  let sequence = 0;
  const now = () => new Date("2026-12-28T00:00:00.000Z");
  const settings = (orgId: string) => ({
    id: `ts-${orgId}`,
    orgId,
    slug: null,
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: { providers: [], idpIds: {}, allowPassword: true },
    branding: {},
    extensions: [],
    publishableKey: null,
  });

  const storage = {
    getTenantSettings: async (orgId: string) => settings(orgId),
    findContentTypes: async (orgId: string) =>
      [...types.values()].filter((type) => type.orgId === orgId),
    findContentTypeByName: async (orgId: string, name: string) =>
      clone(types.get(`${orgId}:${name}`) ?? null),
    createContentType: async (orgId: string, name: string, schema: ContentTypeDTO["schema"]) => {
      const type: ContentTypeDTO = {
        id: `ct-${++sequence}`,
        orgId,
        name,
        schema: clone(schema),
        createdAt: now(),
        updatedAt: now(),
      };
      types.set(`${orgId}:${name}`, type);
      return clone(type);
    },
    updateContentType: async (orgId: string, name: string, schema: ContentTypeDTO["schema"]) => {
      const key = `${orgId}:${name}`;
      const existing = types.get(key);
      if (!existing) throw new Error(`no content type ${name}`);
      const next = { ...existing, schema: clone(schema), updatedAt: now() };
      types.set(key, next);
      return clone(next);
    },
    findDocumentById: async (orgId: string, id: string) => {
      const row = rows.get(id);
      return row && row.orgId === orgId ? clone(row) : null;
    },
    findDocument: async (orgId: string, type: string, key: string) =>
      clone(
        [...rows.values()].find(
          (row) => row.orgId === orgId && row.type === type && row.key === key,
        ) ?? null,
      ),
    findDocumentsByIds: async () => [],
    createDocument: async (input: {
      orgId: string;
      type: string;
      key: string;
      data: Record<string, unknown>;
      status?: DocumentDTO["status"];
    }) => {
      const row: DocumentDTO = {
        id: `doc-${++sequence}`,
        orgId: input.orgId,
        type: input.type,
        key: input.key,
        version: 1,
        revision: 1,
        schemaVersion: 1,
        segment: "default",
        environment: "live",
        snapshotId: null,
        status: input.status ?? "draft",
        baseVersion: null,
        data: clone(input.data),
        meta: {},
        collectionId: null,
        createdAt: now(),
        updatedAt: now(),
      };
      rows.set(row.id, row);
      return clone(row);
    },
    updateDocument: async (
      orgId: string,
      id: string,
      data: Record<string, unknown>,
      meta?: Record<string, unknown>,
    ) => {
      const row = rows.get(id);
      if (!row || row.orgId !== orgId) throw new Error(`no row ${id}`);
      const next: DocumentDTO = {
        ...row,
        data: clone(data),
        meta: meta ?? row.meta,
        revision: (row.revision ?? 1) + 1,
        updatedAt: now(),
      };
      rows.set(id, next);
      return clone(next);
    },
    listDocuments: async (
      orgId: string,
      filters: {
        type?: string;
        limit?: number;
        offset?: number;
        status?: string;
        environment?: "live" | "preview";
      } = {},
    ) =>
      [...rows.values()]
        .filter(
          (row) =>
            row.orgId === orgId &&
            (!filters.type || row.type === filters.type) &&
            (!filters.status || row.status === filters.status) &&
            (!filters.environment || row.environment === filters.environment),
        )
        .slice(filters.offset ?? 0, (filters.offset ?? 0) + (filters.limit ?? 200))
        .map(clone),
    listContentEntryRows: async () => [],
    countDocuments: async () => 0,
    findDocumentsBySearchText: async () => [],
    recordDocumentOp: async () => ({ serverVersion: 1 }),
    listContentPublications: async (orgId: string, documentIds: string[]) =>
      documentIds.flatMap((id) =>
        (publications.get(id) ?? []).filter(() => rows.get(id)?.orgId === orgId).map(clone),
      ),
    publishContentLocales: async (input: {
      orgId: string;
      documentId: string;
      documentType: string;
      expectedRevision: number;
      shared: Record<string, unknown>;
      locales: Array<{ locale: string; data: Record<string, unknown> }>;
      actorId?: string | null;
    }) => {
      const row = rows.get(input.documentId);
      if (!row || row.orgId !== input.orgId || row.type !== input.documentType) {
        throw new Error(`no row ${input.documentId}`);
      }
      if ((row.revision ?? 1) !== input.expectedRevision) {
        throw new ValidationError("expectedRevision", "stale publish");
      }
      const slices = publications.get(row.id) ?? [];
      const written: ContentPublicationSlice[] = [];
      const put = (
        scope: ContentPublicationSlice["scope"],
        locale: string,
        data: Record<string, unknown>,
      ) => {
        const slice: ContentPublicationSlice = {
          documentId: row.id,
          scope,
          locale,
          data: clone(data),
          sourceVersion: input.expectedRevision,
          publishedAt: now(),
          publishedBy: input.actorId ?? null,
        };
        const index = slices.findIndex(
          (existing) => existing.scope === scope && existing.locale === locale,
        );
        if (index >= 0) slices[index] = slice;
        else slices.push(slice);
        written.push(slice);
      };
      put("shared", "", input.shared);
      for (const locale of input.locales) put("locale", locale.locale, locale.data);
      publications.set(row.id, slices);
      const next: DocumentDTO = { ...row, status: "published", updatedAt: now() };
      rows.set(row.id, next);
      return {
        slices: written.map(clone),
        revision: row.revision ?? 1,
        status: "published" as const,
      };
    },
    listPublishedContent: async () => [],
    publishDocument: async () => {
      throw new Error("not used");
    },
    findDocumentsWithDataMentioning: async () => [],
  };

  // Same published-shared authority as the Postgres reader: live, published rows only, joined to
  // their `document_publications` shared slice (never the mutable draft in `documents.data`).
  const navigationReader: PlatformAdminNavigationReader = {
    async listPublishedNavigationMenus(orgId) {
      return [...rows.values()]
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.type === ADMIN_NAVIGATION_CONTENT_TYPE &&
            row.status === "published" &&
            row.environment === "live",
        )
        .map((row) => {
          const shared = (publications.get(row.id) ?? []).find((slice) => slice.scope === "shared");
          return { documentId: row.id, data: clone(shared?.data ?? {}) };
        });
    },
  };

  return {
    storage,
    types,
    rows,
    publications,
    contentTypes: createContentTypesService(storage as never),
    content: createContentService(storage as never),
    navigationReader,
  };
}

function setup() {
  const memory = createMemoryContent();
  return {
    ...memory,
    services: {
      contentTypes: memory.contentTypes,
      content: memory.content,
      navigation: memory.navigationReader,
    },
  };
}

function allNodes(nodes: readonly MenuNode[]): MenuNode[] {
  return nodes.flatMap((node) =>
    node.kind === "group" ? [node, ...allNodes(node.children)] : [node],
  );
}

function menuOf(entries: Array<{ data: Record<string, unknown> }>, menu: string): MenuNode[] {
  const entry = entries.find((candidate) => candidate.data.menu === menu);
  if (!entry) throw new Error(`missing menu ${menu}`);
  return entry.data.nodes as MenuNode[];
}

describe("platform navigation_menu seed", () => {
  it("creates the ordinary content type with the shared capability marker and publishes one entry per menu id", async () => {
    const { services, contentTypes, content } = setup();
    // Navigation stays ordinary content: never a platform singleton or reserved document family.
    expect(RESERVED_CONTENT_TYPE_NAMES).not.toContain(ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(PLATFORM_DOCUMENT_TYPES).not.toContain(ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(Object.keys(DOCUMENT_TYPE_RULES)).not.toContain(ADMIN_NAVIGATION_CONTENT_TYPE);
    const before = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(before).toEqual([]);
    await expect(
      content.create(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
        title: "x",
        menu: "admin.sidebar",
        nodes: [],
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const summary = await seedAdminNavigationMenus(services, ORG);
    expect(summary.contentType).toBe("created");
    expect(summary.menus.map((menu) => menu.outcome)).toEqual(["created", "created"]);

    const type = await contentTypes.get(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(type?.schema).toEqual(ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA);
    expect(type?.schema.fields).toHaveLength(3);
    const nodesField = type?.schema.fields.find((field) => field.key === "nodes");
    expect(nodesField).toMatchObject({
      type: "json",
      required: true,
      isLocalizable: false,
      constraints: { format: "navigationMenu" },
    });
    expect(type?.schema.fields.every((field) => field.isLocalizable === false)).toBe(true);

    const entries = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry.status).toBe("published");
      expect(entry.publication?.shared.published).toBe(true);
    }
    expect(entries.map((entry) => entry.data.menu).sort()).toEqual([
      "admin.profile",
      "admin.sidebar",
    ]);
    expect(entries.find((entry) => entry.data.menu === "admin.sidebar")?.data.title).toBe(
      "Admin sidebar",
    );

    const sidebar = menuOf(entries, "admin.sidebar");
    const profile = menuOf(entries, "admin.profile");
    const primary = sidebar[0];
    expect(primary).toMatchObject({ id: "primary", kind: "group" });
    expect(primary).not.toHaveProperty("label");
    expect(sidebar.map((node) => node.id)).toEqual([
      "primary",
      "ai",
      "targeting",
      "observability",
      "settings",
      "platform",
    ]);
    expect(sidebar.map((node) => (node.kind === "group" ? (node.label ?? null) : null))).toEqual([
      null,
      "AI",
      "Targeting",
      "Observability",
      "Settings",
      "Platform",
    ]);
    expect(profile.map((node) => node.id)).toEqual(["account", "platform.account"]);
    expect(profile.every((node) => node.kind === "link")).toBe(true);
    // Account routes appear only in the profile menu, never in the sidebar.
    const sidebarIds = allNodes(sidebar).map((node) => node.id);
    expect(sidebarIds).not.toContain("account");
    expect(sidebarIds).not.toContain("platform.account");
    // Detail/alias routes have no link in the canonical menus.
    for (const absent of [
      "routes.detail",
      "content.detail",
      "workflows.editor",
      "layout.detail",
      "orders.detail",
      "account.security",
      "platform.legacy",
      "platform.onboarding",
    ]) {
      expect(sidebarIds).not.toContain(absent);
    }

    // Every adminRoute target is the deterministic id of an ADMIN_ROUTE_SEEDS record, never a
    // hardcoded UUID or an arbitrary route.
    const deterministicRouteIds = new Set(
      ADMIN_ROUTE_SEEDS.map((route) => adminSeedUuid(ORG, route.seedKey)),
    );
    const targets = allNodes([...sidebar, ...profile])
      .filter((node) => node.kind === "link")
      .map((node) =>
        node.kind === "link" && node.target.kind === "adminRoute" ? node.target.routeId : "",
      );
    expect(targets.length).toBeGreaterThan(20);
    for (const routeId of targets) expect(deterministicRouteIds.has(routeId)).toBe(true);

    // The commerce Orders link is the explicit extension contribution under the primary group.
    const orders = allNodes(primary?.kind === "group" ? primary.children : []).find(
      (node) => node.id === "orders",
    );
    expect(orders).toMatchObject({
      id: "orders",
      kind: "link",
      label: "Orders",
      icon: "order",
      target: { kind: "adminRoute", routeId: adminSeedUuid(ORG, "admin_route.orders") },
    });
    // Extension links appear once, in their declared menu/group.
    expect(allNodes(sidebar).filter((node) => node.id === "orders")).toHaveLength(1);
  });

  it("is idempotent on re-run and replaces canonical data on the two product-owned entries without duplicates", async () => {
    const { services, content } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const first = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    const firstRevisions = new Map(first.map((entry) => [entry.data.menu, entry.revision]));

    const second = await seedAdminNavigationMenus(services, ORG);
    expect(second.contentType).toBe("unchanged");
    expect(second.menus.map((menu) => menu.outcome)).toEqual(["unchanged", "unchanged"]);
    const afterSecond = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(afterSecond).toHaveLength(2);
    for (const entry of afterSecond) {
      expect(entry.revision).toBe(firstRevisions.get(entry.data.menu));
      expect(entry.status).toBe("published");
    }

    // Operator-visible changes to canonical product-owned data are replaced and republished.
    const sidebarEntry = afterSecond.find((entry) => entry.data.menu === "admin.sidebar")!;
    const tamperedNodes = clone(sidebarEntry.data.nodes) as MenuNode[];
    const primary = tamperedNodes[0];
    if (primary?.kind === "group") {
      const first = primary.children[0];
      if (first?.kind === "link") primary.children[0] = { ...first, label: "Tampered" };
    }
    await content.updateById(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebarEntry.id, {
      title: "Operator edited",
      menu: "admin.sidebar",
      nodes: tamperedNodes,
    });
    const tampered = await content.findById(ORG, sidebarEntry.id);
    expect(tampered?.data.title).toBe("Operator edited");

    const repaired = await seedAdminNavigationMenus(services, ORG);
    expect(repaired.menus[0]?.outcome).toBe("updated");
    const afterRepair = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(afterRepair).toHaveLength(2);
    const restored = afterRepair.find((entry) => entry.data.menu === "admin.sidebar")!;
    expect(restored.data.title).toBe("Admin sidebar");
    expect(restored.data).toEqual(sidebarEntry.data);
    expect(restored.status).toBe("published");
    expect(restored.publication?.shared.published).toBe(true);
    expect(restored.publication?.shared.hasDraftChanges).toBe(false);
  });

  it("drops retired replay/traces navigation nodes when the canonical menus are re-seeded", async () => {
    const { services, content } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const live = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = live.find((entry) => entry.data.menu === "admin.sidebar")!;
    const nodes = clone(sidebar.data.nodes) as MenuNode[];
    const observability = nodes.find((node) => node.id === "observability");
    if (observability?.kind !== "group") throw new Error("observability group missing");
    observability.children.push(
      {
        id: "replay",
        kind: "link",
        icon: "replay",
        target: { kind: "adminRoute", routeId: adminSeedUuid(ORG, "admin_route.replay") },
      },
      {
        id: "traces",
        kind: "link",
        icon: "trace",
        target: { kind: "adminRoute", routeId: adminSeedUuid(ORG, "admin_route.traces") },
      },
    );
    await content.updateById(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.id, {
      ...sidebar.data,
      nodes,
    });

    const summary = await seedAdminNavigationMenus(services, ORG);
    expect(summary.menus.find((menu) => menu.menu === "admin.sidebar")?.outcome).toBe("updated");
    const restored = (
      await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, { environment: "live" })
    ).find((entry) => entry.data.menu === "admin.sidebar")!;
    const ids = allNodes(restored.data.nodes as MenuNode[]).map((node) => node.id);
    expect(ids).not.toContain("replay");
    expect(ids).not.toContain("traces");
    expect(ids).toContain("sessions");
    expect(ids).toContain("requests");
  });

  it("updates a drifted content-type schema, and refuses to choose between duplicate menu entries", async () => {
    const { services, content, contentTypes } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const type = await contentTypes.get(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    await contentTypes.update(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      fields: type!.schema.fields.map((field) =>
        field.key === "nodes" ? { ...field, label: "Drifted label" } : field,
      ),
    });
    const summary = await seedAdminNavigationMenus(services, ORG);
    expect(summary.contentType).toBe("updated");
    expect((await contentTypes.get(ORG, ADMIN_NAVIGATION_CONTENT_TYPE))?.schema).toEqual(
      ADMIN_NAVIGATION_MENU_CONTENT_TYPE_SCHEMA,
    );

    // Two entries claiming the same seed menu id are ambiguous: fail closed rather than pick one.
    const entries = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    const sidebar = entries.find((entry) => entry.data.menu === "admin.sidebar")!;
    const duplicate = await content.create(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.data);
    expect(duplicate.data.menu).toBe("admin.sidebar");
    await expect(seedAdminNavigationMenus(services, ORG)).rejects.toThrow(
      /matches 2 existing entries/,
    );
  });

  it("rejects a malformed seed tree with the shared INVALID_NAVIGATION error before writing anything", async () => {
    const { services, content, contentTypes } = setup();
    const base = navigationMenuSeedDefinitions();
    // Cross-menu duplicate node id (`home` exists in the sidebar and is injected into the profile).
    const duplicateNode: NavigationMenuSeedDefinition[] = base.map((definition) => ({
      ...definition,
      nodes: clone(definition.nodes),
    }));
    duplicateNode[1]!.nodes.push({
      id: "home",
      kind: "link",
      order: 99,
      icon: "home",
      target: { kind: "adminRoute", routeSeedKey: "admin_route.home" },
    });
    await expect(
      seedAdminNavigationMenus(services, ORG, { definitions: duplicateNode }),
    ).rejects.toMatchObject({ code: "INVALID_NAVIGATION", details: { field: "navigation_menu" } });
    expect(await contentTypes.get(ORG, ADMIN_NAVIGATION_CONTENT_TYPE)).toBeNull();
    expect(await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE)).toEqual([]);

    // Duplicate menu ids are also rejected by the shared cross-menu validator.
    const duplicateMenu = [...base.map((d) => ({ ...d, nodes: clone(d.nodes) })), base[0]!];
    await expect(
      seedAdminNavigationMenus(services, ORG, { definitions: duplicateMenu }),
    ).rejects.toMatchObject({ code: "INVALID_NAVIGATION" });
    expect(await contentTypes.get(ORG, ADMIN_NAVIGATION_CONTENT_TYPE)).toBeNull();
  });

  it("rejects a link whose target is not a known admin route seed key", async () => {
    const { services, contentTypes } = setup();
    const definitions = navigationMenuSeedDefinitions().map((definition) => ({
      ...definition,
      nodes: clone(definition.nodes),
    }));
    definitions[0]!.nodes.push({
      id: "ghost",
      kind: "link",
      order: 999,
      icon: "home",
      target: { kind: "adminRoute", routeSeedKey: "admin_route.does-not-exist" },
    });
    await expect(seedAdminNavigationMenus(services, ORG, { definitions })).rejects.toThrow(
      /unknown route seed key 'admin_route\.does-not-exist'/,
    );
    expect(await contentTypes.get(ORG, ADMIN_NAVIGATION_CONTENT_TYPE)).toBeNull();
  });

  it("keeps the platform-org entries isolated from a tenant org's content service reads and writes", async () => {
    const { services, content } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const platformEntries = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(platformEntries).toHaveLength(2);

    // A tenant has no navigation_menu content type or entries, and cannot read/update the platform rows.
    expect(await content.findByType(TENANT, ADMIN_NAVIGATION_CONTENT_TYPE)).toEqual([]);
    for (const entry of platformEntries) {
      expect(await content.findById(TENANT, entry.id as string)).toBeNull();
      await expect(
        content.updateById(TENANT, ADMIN_NAVIGATION_CONTENT_TYPE, entry.id, entry.data),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
    // Seeding the platform org again never copies entries into the tenant org.
    await seedAdminNavigationMenus(services, ORG);
    expect(await content.findByType(TENANT, ADMIN_NAVIGATION_CONTENT_TYPE)).toEqual([]);
  });

  it("projects the seeded navigation through the admin registry manifest with deterministic route ids", async () => {
    const { services, navigationReader } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const platformMemory = createMemoryPlatformAdminStore();
    const platformService = createPlatformAdminService({
      store: platformMemory.store,
      cursorCodec,
      isKnownPanelKey: (key) =>
        key === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY || isRegisteredAdminPanelCapability(key),
      extensionInstalls: { enabledNames: async () => ["commerce"] },
      navigation: navigationReader,
    });
    await seedAdminRegistry(platformService, ORG);

    const manifest = await platformService.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [...expandPermissions(["admin"]), "commerce:orders_view"],
      userId: null,
    });
    expect(manifest.navigation?.menus.map((menu) => menu.id)).toEqual([
      "admin.sidebar",
      "admin.profile",
    ]);
    const sidebar = manifest.navigation?.menus.find((menu) => menu.id === "admin.sidebar");
    if (!sidebar) throw new Error("seeded admin.sidebar menu is missing from the manifest");
    const primary = sidebar.nodes[0]!;
    expect(primary).toMatchObject({ id: "primary", kind: "group" });
    const primaryChildren = primary.kind === "group" ? primary.children : [];
    expect(primaryChildren.map((node) => node.id)).toEqual([
      "home",
      "routes",
      "content",
      "forms",
      "workflows",
      "layout",
      "orders",
    ]);
    expect(primaryChildren.find((node) => node.id === "orders")).toMatchObject({
      label: "Orders",
      target: { kind: "adminRoute", routeId: adminSeedUuid(ORG, "admin_route.orders") },
    });
    expect(sidebar.nodes.map((node) => node.id)).toEqual([
      "primary",
      "ai",
      "targeting",
      "observability",
      "settings",
    ]);
    const childIds = (id: string): string[] => {
      const node = sidebar.nodes.find((candidate) => candidate.id === id);
      return node?.kind === "group" ? node.children.map((child) => child.id) : [];
    };
    expect(childIds("ai")).toEqual(["create", "reviews", "agents", "models", "limits"]);
    expect(childIds("targeting")).toEqual(["audiences", "flags"]);
    expect(childIds("observability")).toEqual([
      "errors",
      "sessions",
      "analytics",
      "ai-usage",
      "requests",
    ]);
    expect(childIds("settings")).toEqual(["auth", "languages", "domain", "integrations", "access"]);
    // The platform group is surface-filtered for a tenant caller.
    expect(sidebar.nodes.map((node) => node.id)).not.toContain("platform");
    const profile = manifest.navigation?.menus.find((menu) => menu.id === "admin.profile");
    if (!profile) throw new Error("seeded admin.profile menu is missing from the manifest");
    expect(profile.nodes.map((node) => node.id)).toEqual(["account"]);
    expect(profile.nodes[0]).toMatchObject({
      label: "My account",
      target: { kind: "adminRoute", routeId: adminSeedUuid(ORG, "admin_route.account") },
    });
    // Every surviving link targets a route in this caller's projected manifest.
    const routeIds = new Set(manifest.routes.map((route) => route.id));
    const linkTargets = manifest.navigation!.menus.flatMap((menu) =>
      allNodes(menu.nodes).flatMap((node) =>
        node.kind === "link" && node.target.kind === "adminRoute" ? [node.target.routeId] : [],
      ),
    );
    expect(linkTargets.length).toBeGreaterThan(10);
    for (const target of linkTargets) expect(routeIds.has(target)).toBe(true);

    // The Orders link needs both the installed extension AND its route permission; without
    // `commerce:orders_view` the seeded router permission removes the route and its link.
    const withoutOrdersPermission = await platformService.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: expandPermissions(["admin"]),
      userId: null,
    });
    const limitedPrimary = withoutOrdersPermission.navigation?.menus
      .find((menu) => menu.id === "admin.sidebar")
      ?.nodes.find((node) => node.id === "primary");
    expect(
      limitedPrimary?.kind === "group" ? limitedPrimary.children.map((node) => node.id) : [],
    ).not.toContain("orders");

    // Phase-1 anti-lockout seed guarantee: the platform sidebar includes the routes-manager entry
    // for a platform operator, so the manager is always reachable from the platform console.
    const platformManifest = await platformService.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: permissionsForServiceRoles(["platform_operator"]),
      userId: null,
    });
    const platformSidebar = platformManifest.navigation.menus.find(
      (menu) => menu.id === "admin.sidebar",
    );
    if (!platformSidebar) throw new Error("platform admin.sidebar menu is missing");
    const platformGroup = platformSidebar.nodes.find((node) => node.id === "platform");
    const managerLink =
      platformGroup?.kind === "group"
        ? platformGroup.children.find((node) => node.id === "platform.admin-routes")
        : undefined;
    expect(managerLink).toMatchObject({
      id: "platform.admin-routes",
      kind: "link",
      label: "Admin panels & routes",
      target: {
        kind: "adminRoute",
        routeId: adminSeedUuid(ORG, "admin_route.platform.admin-routes"),
      },
    });
  });

  it("finds an entry by its published shared menu when only the draft menu was mutated, and never creates a second document", async () => {
    const { services, content, navigationReader, publications } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const initialLive = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = initialLive.find((entry) => entry.data.menu === "admin.sidebar")!;
    const canonical = clone(sidebar.data);
    const initialShared = (publications.get(sidebar.id) ?? []).find(
      (slice) => slice.scope === "shared",
    )!;
    // Mutate only the draft menu id; the published shared slice still carries admin.sidebar.
    await content.updateById(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.id, {
      ...canonical,
      menu: "admin.moved",
      nodes: [],
    });
    const publishedBefore = await navigationReader.listPublishedNavigationMenus(ORG);
    expect(publishedBefore.filter((entry) => entry.data.menu === "admin.sidebar")).toHaveLength(1);
    expect(publishedBefore.find((entry) => entry.documentId === sidebar.id)?.data).toEqual(
      canonical,
    );

    const summary = await seedAdminNavigationMenus(services, ORG);
    const sidebarOutcome = summary.menus.find((menu) => menu.menu === "admin.sidebar");
    expect(sidebarOutcome?.outcome).toBe("updated");
    // No second document: the existing document was found via its published shared menu claim.
    const afterLive = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    expect(afterLive).toHaveLength(2);
    expect(afterLive.map((entry) => entry.id).sort()).toEqual(
      initialLive.map((entry) => entry.id).sort(),
    );
    const restored = afterLive.find((entry) => entry.id === sidebar.id)!;
    expect(restored.data).toEqual(canonical);
    expect(restored.status).toBe("published");
    expect(restored.publication?.shared.hasDraftChanges).toBe(false);
    // Draft-only drift was republished: the shared slice now comes from the canonical revision.
    const sharedAfter = (publications.get(sidebar.id) ?? []).find(
      (slice) => slice.scope === "shared",
    )!;
    expect(sharedAfter.data).toEqual(canonical);
    expect(sharedAfter.sourceVersion).toBe(restored.revision);
    expect(sharedAfter.sourceVersion).toBeGreaterThan(initialShared.sourceVersion);
    const publishedAfter = await navigationReader.listPublishedNavigationMenus(ORG);
    expect(publishedAfter.filter((entry) => entry.data.menu === "admin.sidebar")).toHaveLength(1);
    expect(publishedAfter.find((entry) => entry.documentId === sidebar.id)?.data).toEqual(
      canonical,
    );

    // The manifest projection still succeeds from the repaired published shared entries.
    const projected = projectAdminNavigation({
      entries: publishedAfter,
      routes: ADMIN_ROUTE_SEEDS.map((seed) => ({
        id: adminSeedUuid(ORG, seed.seedKey),
        title: seed.title,
      })),
    });
    expect(projected.menus.find((menu) => menu.id === "admin.sidebar")).toBeDefined();
  });

  it("republishes canonical shared data when a stale published shared slice is reverted-only in the draft (publish+revert)", async () => {
    const { services, content, navigationReader, publications } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const live = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = live.find((entry) => entry.data.menu === "admin.sidebar")!;
    const canonical = clone(sidebar.data);
    const canonicalNodes = canonical.nodes as MenuNode[];
    const mutatedNodes = clone(canonicalNodes);
    const primary = mutatedNodes[0];
    if (primary?.kind === "group") {
      const first = primary.children[0];
      if (first?.kind === "link") primary.children[0] = { ...first, label: "Mutated" };
    }
    const mutated = { title: "Mutated", menu: "admin.sidebar", nodes: mutatedNodes };
    const updated = await content.updateById(
      ORG,
      ADMIN_NAVIGATION_CONTENT_TYPE,
      sidebar.id,
      mutated,
    );
    await content.publish(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.id, {
      shared: true,
      expectedRevision: updated.revision ?? 1,
      audit: { actorType: "service", actorId: "test" },
    });
    const publishedMutated = (await navigationReader.listPublishedNavigationMenus(ORG)).find(
      (entry) => entry.documentId === sidebar.id,
    );
    expect(publishedMutated?.data).toEqual(mutated);
    // Revert the draft to canonical without publishing: the shared slice stays stale.
    await content.updateById(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.id, canonical);
    const beforeRerun = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const draftBefore = beforeRerun.find((entry) => entry.id === sidebar.id)!;
    expect(draftBefore.data).toEqual(canonical);
    expect(draftBefore.publication?.shared.hasDraftChanges).toBe(true);

    const summary = await seedAdminNavigationMenus(services, ORG);
    expect(summary.menus.find((menu) => menu.menu === "admin.sidebar")?.outcome).toBe("updated");
    const publishedAfter = await navigationReader.listPublishedNavigationMenus(ORG);
    const publishedSidebar = publishedAfter.filter((entry) => entry.data.menu === "admin.sidebar");
    expect(publishedSidebar).toHaveLength(1);
    expect(publishedSidebar[0]?.data).toEqual(canonical);
    const sharedAfter = (publications.get(sidebar.id) ?? []).find(
      (slice) => slice.scope === "shared",
    )!;
    expect(sharedAfter.data).toEqual(canonical);
    const liveAfter = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    expect(liveAfter).toHaveLength(2);
    const rowAfter = liveAfter.find((entry) => entry.id === sidebar.id)!;
    expect(rowAfter.data).toEqual(canonical);
    expect(rowAfter.publication?.shared.hasDraftChanges).toBe(false);
    expect(rowAfter.publication?.shared.published).toBe(true);
  });

  it("recovers after an interrupted update/publish by publishing canonical data on the next run", async () => {
    const { services, content, navigationReader, publications } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const live = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = live.find((entry) => entry.data.menu === "admin.sidebar")!;
    const canonical = clone(sidebar.data);
    const canonicalNodes = canonical.nodes as MenuNode[];
    const mutatedNodes = clone(canonicalNodes);
    const primary = mutatedNodes[0];
    if (primary?.kind === "group") {
      const first = primary.children[0];
      if (first?.kind === "link") primary.children[0] = { ...first, label: "Mutated" };
    }
    const mutated = { title: "Mutated", menu: "admin.sidebar", nodes: mutatedNodes };
    const updated = await content.updateById(
      ORG,
      ADMIN_NAVIGATION_CONTENT_TYPE,
      sidebar.id,
      mutated,
    );
    await content.publish(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.id, {
      shared: true,
      expectedRevision: updated.revision ?? 1,
    });
    expect(
      (publications.get(sidebar.id) ?? []).find((slice) => slice.scope === "shared")?.data,
    ).toEqual(mutated);
    // The seed updates the draft to canonical, then the publish is interrupted.
    let failNextPublish = true;
    const interruptedPublish: typeof content.publish = async (...args) => {
      if (failNextPublish) {
        failNextPublish = false;
        throw new Error("simulated interrupted publish");
      }
      return content.publish(...args);
    };
    const interruptedServices = {
      ...services,
      content: { ...content, publish: interruptedPublish },
    };
    await expect(seedAdminNavigationMenus(interruptedServices, ORG)).rejects.toThrow(
      /simulated interrupted publish/,
    );
    const draftAfterInterruption = (
      await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, { environment: "live" })
    ).find((entry) => entry.id === sidebar.id)!;
    expect(draftAfterInterruption.data).toEqual(canonical);
    expect(
      (await navigationReader.listPublishedNavigationMenus(ORG)).find(
        (entry) => entry.documentId === sidebar.id,
      )?.data,
    ).toEqual(mutated);

    const retry = await seedAdminNavigationMenus(services, ORG);
    expect(retry.menus.find((menu) => menu.menu === "admin.sidebar")?.outcome).toBe("updated");
    const sharedAfterRetry = (publications.get(sidebar.id) ?? []).find(
      (slice) => slice.scope === "shared",
    )!;
    expect(sharedAfterRetry.data).toEqual(canonical);
    expect(
      (await navigationReader.listPublishedNavigationMenus(ORG)).find(
        (entry) => entry.documentId === sidebar.id,
      )?.data,
    ).toEqual(canonical);
  });

  it("republishes the shared slice when a published navigation document has lost it", async () => {
    const { services, content, navigationReader, publications } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const live = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = live.find((entry) => entry.data.menu === "admin.sidebar")!;
    const canonical = clone(sidebar.data);
    // Remove the shared slice while the row remains published (the reader's left join yields {}).
    publications.set(
      sidebar.id,
      (publications.get(sidebar.id) ?? []).filter((slice) => slice.scope !== "shared"),
    );
    const missing = await navigationReader.listPublishedNavigationMenus(ORG);
    expect(missing.find((entry) => entry.documentId === sidebar.id)?.data).toEqual({});
    const summary = await seedAdminNavigationMenus(services, ORG);
    expect(summary.menus.find((menu) => menu.menu === "admin.sidebar")?.outcome).toBe("updated");
    const repaired = await navigationReader.listPublishedNavigationMenus(ORG);
    expect(repaired.find((entry) => entry.documentId === sidebar.id)?.data).toEqual(canonical);
    const sharedAfter = (publications.get(sidebar.id) ?? []).find(
      (slice) => slice.scope === "shared",
    );
    expect(sharedAfter?.data).toEqual(canonical);
  });

  it("ignores preview and archived duplicate rows when matching and verifying the seed", async () => {
    const { services, content, navigationReader, rows } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const live = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = live.find((entry) => entry.data.menu === "admin.sidebar")!;
    const previewRow: DocumentDTO = {
      ...clone(sidebar),
      id: "preview-duplicate",
      key: "preview-duplicate",
      environment: "preview",
      status: "published",
    };
    rows.set(previewRow.id, previewRow);
    const archivedRow: DocumentDTO = {
      ...clone(sidebar),
      id: "archived-duplicate",
      key: "archived-duplicate",
      environment: "live",
      status: "archived",
    };
    rows.set(archivedRow.id, archivedRow);

    const published = await navigationReader.listPublishedNavigationMenus(ORG);
    expect(published).toHaveLength(2);
    expect(published.map((entry) => entry.documentId)).not.toContain("preview-duplicate");
    expect(published.map((entry) => entry.documentId)).not.toContain("archived-duplicate");
    const summary = await seedAdminNavigationMenus(services, ORG);
    expect(summary.menus.map((menu) => menu.outcome)).toEqual(["unchanged", "unchanged"]);
    const liveAfter = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    expect(liveAfter).toHaveLength(3); // preview row is not live; archived row remains ignored
    expect(liveAfter.some((entry) => entry.id === previewRow.id)).toBe(false);
    expect(liveAfter.filter((entry) => entry.status !== "archived")).toHaveLength(2);
  });

  it("the published reader exposes only published live shared slices, never draft, preview or unpublished rows", async () => {
    const { services, content, navigationReader, rows } = setup();
    await seedAdminNavigationMenus(services, ORG);
    const live = await content.findByType(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      environment: "live",
    });
    const sidebar = live.find((entry) => entry.data.menu === "admin.sidebar")!;
    const canonical = clone(sidebar.data);
    // Draft-only title edit on the seeded entry.
    await content.updateById(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, sidebar.id, {
      ...canonical,
      title: "Draft title",
    });
    // Unpublished additional entry: live draft with no shared publication.
    await content.create(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, {
      title: "Unpublished menu",
      menu: "admin.unpublished",
      nodes: [],
    });
    // Published preview row: not `live`, so never in the published reader.
    const previewRow: DocumentDTO = {
      ...clone(sidebar),
      id: "preview-only",
      key: "preview-only",
      environment: "preview",
      status: "published",
    };
    rows.set(previewRow.id, previewRow);

    const published = await navigationReader.listPublishedNavigationMenus(ORG);
    expect(published).toHaveLength(2);
    expect(published.map((entry) => entry.data.menu).sort()).toEqual([
      "admin.profile",
      "admin.sidebar",
    ]);
    expect(published.find((entry) => entry.documentId === sidebar.id)?.data).toEqual(canonical);
    expect(published.map((entry) => entry.documentId)).not.toContain(previewRow.id);
  });

  it("rejects extension menu contributions that name an unknown menu or group", () => {
    expect(() =>
      navigationMenuSeedDefinitions([
        {
          panel: { adminRouteId: "orders" },
          menu: {
            menuId: "admin.missing",
            groupId: "primary",
            nodeId: "orders",
            label: "Orders",
            icon: "order",
            order: 70,
          },
        },
      ]),
    ).toThrow(/unknown menu 'admin\.missing'/);
    expect(() =>
      navigationMenuSeedDefinitions([
        {
          panel: { adminRouteId: "orders" },
          menu: {
            menuId: "admin.sidebar",
            groupId: "missing",
            nodeId: "orders",
            label: "Orders",
            icon: "order",
            order: 70,
          },
        },
      ]),
    ).toThrow(/unknown group 'missing'/);
  });

  it("maps every canonical sidebar/profile link to a seeded route exactly once (28 sidebar + 2 profile = 30)", () => {
    const materialized = materializeAdminNavigationMenus(ORG);
    const seedKeyByRouteId = new Map(
      ADMIN_ROUTE_SEEDS.map((route) => [adminSeedUuid(ORG, route.seedKey), route.seedKey]),
    );
    const linksOf = (menuId: string): string[] => {
      const menu = materialized.find((candidate) => candidate.menu === menuId);
      if (!menu) throw new Error(`missing seeded menu ${menuId}`);
      return allNodes(menu.nodes)
        .filter((node) => node.kind === "link")
        .map((node) => {
          if (node.kind !== "link" || node.target.kind !== "adminRoute") {
            throw new Error(`non-adminRoute link in ${menuId}`);
          }
          const seedKey = seedKeyByRouteId.get(node.target.routeId);
          if (!seedKey) throw new Error(`unknown route target ${node.target.routeId}`);
          return seedKey;
        });
    };
    const sidebarLinks = linksOf("admin.sidebar");
    const profileLinks = linksOf("admin.profile");
    // The canonical seeds are the authority for menu membership; every link resolves to a real
    // route seed key above and the exact target sets below pin the Phase-1 IA.
    const expectedSidebar = [
      "admin_route.ai",
      "admin_route.ai.limits",
      "admin_route.ai.usage",
      "admin_route.access",
      "admin_route.agents",
      "admin_route.agents.create",
      "admin_route.agents.review",
      "admin_route.analytics",
      "admin_route.audiences",
      "admin_route.auth",
      "admin_route.content",
      "admin_route.domain",
      "admin_route.errors",
      "admin_route.flags",
      "admin_route.forms",
      "admin_route.home",
      "admin_route.integrations",
      "admin_route.languages",
      "admin_route.layout",
      "admin_route.orders",
      "admin_route.platform.admin-routes",
      "admin_route.platform.home",
      "admin_route.platform.language-fallback",
      "admin_route.platform.llm",
      "admin_route.requests",
      "admin_route.routes",
      "admin_route.sessions",
      "admin_route.workflows",
    ];
    expect(sidebarLinks.slice().sort()).toEqual(expectedSidebar.slice().sort());
    expect(profileLinks.slice().sort()).toEqual([
      "admin_route.account",
      "admin_route.platform.account",
    ]);
    // Detail/alias and account routes never appear in the sidebar.
    for (const absent of [
      "admin_route.routes.detail",
      "admin_route.content.detail",
      "admin_route.workflows.editor",
      "admin_route.orders.detail",
      "admin_route.account",
      "admin_route.account.security",
      "admin_route.platform.account",
    ]) {
      expect(sidebarLinks).not.toContain(absent);
    }
    expect(new Set(sidebarLinks).size).toBe(sidebarLinks.length);
    expect(new Set(profileLinks).size).toBe(profileLinks.length);
    expect(sidebarLinks).toHaveLength(28);
    expect(profileLinks).toHaveLength(2);
    expect(sidebarLinks.length + profileLinks.length).toBe(30);
  });
});
