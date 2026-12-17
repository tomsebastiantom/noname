import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import {
  createPlatformAdminService,
  PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
  platformAdminListFingerprint,
  platformAdminVersionsFingerprint,
  PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
} from "./service";
import { createMemoryPlatformAdminStore } from "./test-store";
import type { PlatformAdminService } from "./ports";

const ORG = "platform-org";
const TENANT = "tenant-org";
const ACTOR: WriteAudit = { actorType: "human", actorId: "operator-1" };
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "p".repeat(32) }] });

function setup() {
  const memory = createMemoryPlatformAdminStore();
  const service = createPlatformAdminService({ store: memory.store, cursorCodec });
  return { ...memory, service };
}

async function panel(service: PlatformAdminService, title = "Admin home", overrides = {}) {
  return service.createPanel(
    ORG,
    {
      title,
      renderMode: "capability",
      panelKey: "admin_home",
      ...overrides,
    },
    ACTOR,
  );
}

async function route(
  service: PlatformAdminService,
  panelRef: string,
  overrides: Record<string, unknown> = {},
) {
  return service.createRoute(
    ORG,
    {
      path: "/admin/home",
      panelRef,
      title: "Admin home",
      section: "home",
      order: 1,
      surface: "platform" as const,
      requiredPermissions: [],
      ...overrides,
    },
    ACTOR,
  );
}

async function publishedPanel(service: PlatformAdminService, title = "Admin home") {
  const created = await panel(service, title);
  return service.publishPanel(ORG, created.id, created.revision, ACTOR);
}

async function errorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    return error as DomainError;
  }
  throw new Error("expected the call to reject");
}

describe("platform admin model validation", () => {
  it("rejects an unknown panel capability and an invalid json-render component", async () => {
    const { service } = setup();
    const unknownCapability = await errorOf(
      service.createPanel(
        ORG,
        { title: "Bad", renderMode: "capability", panelKey: "not_registered" },
        ACTOR,
      ),
    );
    expect(unknownCapability).toBeInstanceOf(ValidationError);
    expect(unknownCapability.details?.field).toBe("panelKey");

    const badSpec = await errorOf(
      service.createPanel(
        ORG,
        {
          title: "Bad spec",
          renderMode: "spec",
          spec: { root: "main", elements: { main: { type: "NoSuchComponent" } } },
        },
        ACTOR,
      ),
    );
    expect(badSpec).toBeInstanceOf(ValidationError);
    expect(badSpec.details?.field).toBe("spec");
  });

  it("rejects unknown permission names and unknown panel references", async () => {
    const { service } = setup();
    const p = await panel(service);
    const badPermission = await errorOf(
      route(service, p.id, { requiredPermissions: ["platform:not_a_permission"] }),
    );
    expect(badPermission).toBeInstanceOf(ValidationError);
    expect(badPermission.details?.field).toBe("requiredPermissions");

    const missingPanel = await errorOf(
      route(service, "99999999-9999-4999-8999-999999999999"),
    );
    expect(missingPanel).toBeInstanceOf(ValidationError);
    expect(missingPanel.details?.field).toBe("panelRef");
  });

  it("rejects escaped and malformed admin paths before storing a route", async () => {
    const { service, rows } = setup();
    const p = await panel(service);
    for (const path of [
      "/admin/%2e%2e/secret",
      "/admin/../secret",
      "/admin//double",
      "/admin/routes?next=/",
      "/admin/routes#fragment",
      "/admin/routes/",
      "/admin/:",
      "/administrator",
      "/admin/a/./b",
    ]) {
      const error = await errorOf(route(service, p.id, { path }));
      expect(error).toBeInstanceOf(ValidationError);
      expect(error.details?.field).toBe("path");
    }
    expect(rows.filter((row) => row.type === "admin_route")).toHaveLength(0);
  });

  it("rejects duplicate paths per surface family and allows a disjoint family", async () => {
    const { service } = setup();
    const p = await panel(service);
    await route(service, p.id, { path: "/admin/family", surface: "platform" });

    const platformDup = await errorOf(
      route(service, p.id, { path: "/admin/family", surface: "platform" }),
    );
    expect(platformDup.httpStatus).toBe(409);
    const bothDup = await errorOf(
      route(service, p.id, { path: "/admin/family", surface: "both" }),
    );
    expect(bothDup.httpStatus).toBe(409);

    // A tenant-only route occupies a different surface family and is allowed.
    const tenantRoute = await route(service, p.id, {
      path: "/admin/family",
      surface: "tenant",
      title: "Tenant home",
    });
    expect(tenantRoute.data.surface).toBe("tenant");
  });

  it("requires the panel to be published at route publish time, not at draft time", async () => {
    const { service } = setup();
    const p = await panel(service);
    const created = await route(service, p.id);
    expect(created.status).toBe("draft");

    const refused = await errorOf(
      service.publishRoute(ORG, created.id, created.revision, ACTOR),
    );
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused.details?.field).toBe("panelRef");

    const publishedPanelDto = await service.publishPanel(ORG, p.id, p.revision, ACTOR);
    const publishedRoute = await service.publishRoute(
      ORG,
      created.id,
      created.revision,
      ACTOR,
    );
    expect(publishedRoute.status).toBe("published");
    expect(publishedPanelDto.status).toBe("published");
  });
});

describe("platform admin revision, publication and history", () => {
  it("enforces revision concurrency on save and lifecycle commands", async () => {
    const { service } = setup();
    const p = await panel(service);
    expect(p.revision).toBe(1);

    const staleSave = await errorOf(
      service.savePanel({
        orgId: ORG,
        id: p.id,
        input: {
          title: "Renamed",
          renderMode: "capability",
          panelKey: "admin_home",
          expectedRevision: 2,
        },
        actor: ACTOR,
      }),
    );
    expect(staleSave.code).toBe("REVISION_CONFLICT");
    expect(staleSave.httpStatus).toBe(409);

    const saved = await service.savePanel({
      orgId: ORG,
      id: p.id,
      input: {
        title: "Renamed",
        renderMode: "capability",
        panelKey: "admin_home",
        expectedRevision: 1,
      },
      actor: ACTOR,
    });
    expect(saved.revision).toBe(2);

    const stalePublish = await errorOf(service.publishPanel(ORG, p.id, 1, ACTOR));
    expect(stalePublish.code).toBe("REVISION_CONFLICT");
    const published = await service.publishPanel(ORG, p.id, 2, ACTOR);
    expect(published.status).toBe("published");
    expect(published.revision).toBe(3);
  });

  it("keeps live history immutable while a save returns a published route to draft", async () => {
    const { service, ops } = setup();
    const p = await publishedPanel(service);
    const created = await route(service, p.id);
    const published = await service.publishRoute(ORG, created.id, created.revision, ACTOR);
    expect(published.revision).toBe(2);
    const spare = await route(service, p.id, { path: "/admin/spare", title: "Spare" });
    await service.publishRoute(ORG, spare.id, spare.revision, ACTOR);

    let versions = await service.listRouteVersions(ORG, created.id, {
      limit: 10,
      position: null,
    });
    expect(versions.items).toHaveLength(1);
    expect(versions.items[0]?.revision).toBe(2);
    expect(versions.items[0]?.data.path).toBe("/admin/home");

    const saved = await service.saveRoute({
      orgId: ORG,
      id: created.id,
      input: {
        path: "/admin/home",
        panelRef: p.id,
        title: "Edited draft",
        section: "home",
        order: 1,
        surface: "platform",
        requiredPermissions: [],
        expectedRevision: 2,
      },
      actor: ACTOR,
    });
    expect(saved.status).toBe("draft");
    expect(saved.revision).toBe(3);

    const manifestDraft = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifestDraft.routes.map((item) => item.id)).toEqual([spare.id]);

    const republished = await service.publishRoute(ORG, created.id, 3, ACTOR);
    expect(republished.revision).toBe(4);
    versions = await service.listRouteVersions(ORG, created.id, { limit: 10, position: null });
    expect(versions.items.map((version) => version.revision)).toEqual([4, 2]);

    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.routes.map((item) => item.title).sort()).toEqual(["Edited draft", "Spare"]);

    const operations = ops.map((op) => op.operation);
    expect(operations).toContain("platform_admin.route.create");
    expect(operations).toContain("platform_admin.route.save");
    expect(operations).toContain("platform_admin.route.publish");
    expect(ops.every((op) => op.actorId === ACTOR.actorId)).toBe(true);
  });

  it("blocks archiving a panel in use and hides an archived route from the manifest", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const created = await route(service, p.id);
    const published = await service.publishRoute(ORG, created.id, created.revision, ACTOR);

    const panelInUse = await errorOf(
      service.archivePanel(ORG, p.id, p.revision, ACTOR),
    );
    expect(panelInUse.code).toBe("ADMIN_PANEL_IN_USE");

    // Editing a panel used by a live route keeps it published instead of hiding that route.
    const livePanelEdit = await service.savePanel({
      orgId: ORG,
      id: p.id,
      input: {
        title: "Live panel edit",
        renderMode: "capability",
        panelKey: "admin_home",
        expectedRevision: p.revision,
      },
      actor: ACTOR,
    });
    expect(livePanelEdit.status).toBe("published");
    const liveManifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(liveManifest.panels.find((item) => item.id === p.id)?.title).toBe("Live panel edit");

    // Archiving the route would hide the last platform route, so seed another one first.
    const sparePanel = await publishedPanel(service, "Spare");
    const spare = await route(service, sparePanel.id, { path: "/admin/spare", title: "Spare" });
    await service.publishRoute(ORG, spare.id, spare.revision, ACTOR);

    const archived = await service.archiveRoute(ORG, published.id, published.revision, ACTOR);
    expect(archived.status).toBe("archived");
    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.routes.map((item) => item.path)).toEqual(["/admin/spare"]);

    const archivedPanel = await service.archivePanel(
      ORG,
      p.id,
      livePanelEdit.revision,
      ACTOR,
    );
    expect(archivedPanel.status).toBe("archived");
  });

  it("pages publication history with a query-bound cursor", async () => {
    const { service } = setup();
    const p = await panel(service);
    let revision = p.revision;
    for (let index = 0; index < 3; index += 1) {
      const published = await service.publishPanel(ORG, p.id, revision, ACTOR);
      revision = published.revision;
    }
    const seen: number[] = [];
    let position: readonly [string, string] | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.listPanelVersions(ORG, p.id, { limit: 1, position });
      seen.push(...page.items.map((item) => item.revision));
      if (!page.nextCursor) break;
      position = cursorCodec.decode<readonly [string, string]>(page.nextCursor, {
        kind: PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
        fingerprint: platformAdminVersionsFingerprint(ORG, p.id),
      });
    }
    expect(seen).toHaveLength(3);
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
    expect(new Set(seen).size).toBe(3);

    const first = await service.listPanelVersions(ORG, p.id, { limit: 1, position: null });
    expect(() =>
      cursorCodec.decode(first.nextCursor!, {
        kind: PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
        fingerprint: platformAdminVersionsFingerprint(ORG, "other-document"),
      }),
    ).toThrow(InvalidCursorError);
  });
});

describe("platform admin locks", () => {
  it("refuses to archive a system route and keeps its reservation fields immutable", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const home = await route(service, p.id, { path: "/admin/home", title: "Home" });
    await service.publishRoute(ORG, home.id, home.revision, ACTOR);
    const systemRoute = await route(service, p.id, {
      path: "/admin/platform",
      title: "Platform",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
      system: true,
    });
    const publishedSystem = await service.publishRoute(
      ORG,
      systemRoute.id,
      systemRoute.revision,
      ACTOR,
    );

    const archive = await errorOf(
      service.archiveRoute(ORG, publishedSystem.id, publishedSystem.revision, ACTOR),
    );
    expect(archive.code).toBe("SYSTEM_ROUTE_LOCKED");

    const changePath = await errorOf(
      service.saveRoute({
        orgId: ORG,
        id: publishedSystem.id,
        input: {
          path: "/admin/other",
          panelRef: p.id,
          title: "Platform",
          section: "platform",
          order: 1,
          surface: "platform",
          requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
          system: true,
          expectedRevision: publishedSystem.revision,
        },
        actor: ACTOR,
      }),
    );
    expect(changePath.code).toBe("SYSTEM_ROUTE_LOCKED");

    // Presentation may change, and a published system route stays published (never hidden by a save).
    const renamed = await service.saveRoute({
      orgId: ORG,
      id: publishedSystem.id,
      input: {
        path: "/admin/platform",
        panelRef: p.id,
        title: "Platform registry",
        section: "platform",
        order: 1,
        surface: "platform",
        requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
        system: true,
        expectedRevision: publishedSystem.revision,
      },
      actor: ACTOR,
    });
    expect(renamed.status).toBe("published");
    expect(renamed.revision).toBe(publishedSystem.revision + 1);
    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(manifest.routes.find((item) => item.id === renamed.id)?.title).toBe(
      "Platform registry",
    );
  });

  it("refuses to hide the last platform route or the last route-manager entry", async () => {
    const lastPlatform = setup();
    const p1 = await publishedPanel(lastPlatform.service);
    const only = await route(lastPlatform.service, p1.id);
    const publishedOnly = await lastPlatform.service.publishRoute(
      ORG,
      only.id,
      only.revision,
      ACTOR,
    );
    const error = await errorOf(
      lastPlatform.service.archiveRoute(ORG, publishedOnly.id, publishedOnly.revision, ACTOR),
    );
    expect(error.code).toBe("LAST_PLATFORM_ROUTE");

    const lastManager = setup();
    const p2 = await publishedPanel(lastManager.service);
    const home = await route(lastManager.service, p2.id, {
      path: "/admin/home",
      title: "Home",
    });
    await lastManager.service.publishRoute(ORG, home.id, home.revision, ACTOR);
    const manager = await route(lastManager.service, p2.id, {
      path: "/admin/platform",
      title: "Platform registry",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    const publishedManager = await lastManager.service.publishRoute(
      ORG,
      manager.id,
      manager.revision,
      ACTOR,
    );

    const archive = await errorOf(
      lastManager.service.archiveRoute(ORG, publishedManager.id, publishedManager.revision, ACTOR),
    );
    expect(archive.code).toBe("LAST_ROUTE_MANAGER_ACCESS");

    const hideByDraftSave = await errorOf(
      lastManager.service.saveRoute({
        orgId: ORG,
        id: publishedManager.id,
        input: {
          path: "/admin/platform",
          panelRef: p2.id,
          title: "Renamed manager",
          section: "platform",
          order: 2,
          surface: "platform",
          requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
          expectedRevision: publishedManager.revision,
        },
        actor: ACTOR,
      }),
    );
    expect(hideByDraftSave.code).toBe("LAST_ROUTE_MANAGER_ACCESS");
  });

  it("lets a draft or tenant-only route be archived without platform locks", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const draft = await route(service, p.id, { path: "/admin/draft", title: "Draft" });
    const archivedDraft = await service.archiveRoute(ORG, draft.id, draft.revision, ACTOR);
    expect(archivedDraft.status).toBe("archived");

    const tenantOnly = await route(service, p.id, {
      path: "/admin/tenant-home",
      title: "Tenant home",
      surface: "tenant",
    });
    const publishedTenant = await service.publishRoute(
      ORG,
      tenantOnly.id,
      tenantOnly.revision,
      ACTOR,
    );
    const archivedTenant = await service.archiveRoute(
      ORG,
      publishedTenant.id,
      publishedTenant.revision,
      ACTOR,
    );
    expect(archivedTenant.status).toBe("archived");
  });
});

describe("platform admin list paging", () => {
  it("walks updatedAt DESC, id DESC with equal timestamps and no duplicates or gaps", async () => {
    const { service, rows } = setup();
    for (let index = 0; index < 5; index += 1) {
      await panel(service, `Panel ${index}`);
    }
    const timestamp = new Date("2026-12-17T12:00:00.000Z");
    for (const row of rows) row.updatedAt = timestamp;
    const expected = rows
      .map((row) => row.id)
      .sort((a, b) => (a < b ? 1 : -1));

    const filter = { status: null, q: null, surface: null };
    const seen: string[] = [];
    let position: readonly [string, string] | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await service.listPanels(ORG, filter, { limit: 2, position });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((item) => item.id));
      if (!page.nextCursor) break;
      position = cursorCodec.decode<readonly [string, string]>(page.nextCursor, {
        kind: PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
        fingerprint: platformAdminListFingerprint("admin_panel", filter),
      });
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual(expected);

    const first = await service.listPanels(ORG, filter, { limit: 2, position: null });
    const otherFilter = { ...filter, status: "draft" as const };
    expect(() =>
      cursorCodec.decode(first.nextCursor!, {
        kind: PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
        fingerprint: platformAdminListFingerprint("admin_panel", otherFilter),
      }),
    ).toThrow(InvalidCursorError);
  });
});

describe("admin manifest projection", () => {
  it("filters by caller org type and effective permissions; a tenant never receives platform metadata", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const platformRoute = await route(service, p.id, {
      path: "/admin/platform",
      title: "Platform",
      surface: "platform",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    const platformHome = await route(service, p.id, {
      path: "/admin/home",
      title: "Platform home",
      surface: "platform",
    });
    const tenantRoute = await route(service, p.id, {
      path: "/admin/tenant",
      title: "Tenant",
      surface: "tenant",
      requiredPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });
    const bothRoute = await route(service, p.id, {
      path: "/admin/both",
      title: "Both",
      surface: "both",
      requiredPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });
    for (const created of [platformRoute, platformHome, tenantRoute, bothRoute]) {
      await service.publishRoute(ORG, created.id, created.revision, ACTOR);
    }

    const tenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      // Even an adversarial platform permission claim cannot cross the surface boundary.
      permissions: [
        PERMISSIONS.CONTENT_DRAFT_WRITE,
        PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
      ],
    });
    expect(tenant.orgType).toBe("tenant");
    expect(tenant.routes.map((item) => item.path).sort()).toEqual([
      "/admin/both",
      "/admin/tenant",
    ]);
    expect(tenant.routes.every((item) => item.surface !== "platform")).toBe(true);
    expect(tenant.panels.map((item) => item.id)).toEqual([p.id]);

    const tenantWithoutContent = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [],
    });
    expect(tenantWithoutContent.routes).toEqual([]);
    expect(tenantWithoutContent.panels).toEqual([]);

    const platform = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });
    expect(platform.orgType).toBe("platform");
    expect(platform.routes.map((item) => item.path).sort()).toEqual([
      "/admin/both",
      "/admin/home",
    ]);

    const platformManage = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(platformManage.routes.map((item) => item.path).sort()).toEqual([
      "/admin/home",
      "/admin/platform",
    ]);
  });

  it("omits unpublished and archived definitions from the manifest", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const draft = await route(service, p.id, { path: "/admin/draft", title: "Draft" });
    const published = await route(service, p.id, { path: "/admin/live", title: "Live" });
    const spare = await route(service, p.id, { path: "/admin/spare", title: "Spare" });
    const publishedLive = await service.publishRoute(ORG, published.id, published.revision, ACTOR);
    await service.publishRoute(ORG, spare.id, spare.revision, ACTOR);

    let manifest = await service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] });
    expect(manifest.routes.map((item) => item.id).sort()).toEqual([published.id, spare.id].sort());
    expect(manifest.routes.find((item) => item.id === draft.id)).toBeUndefined();

    await service.archiveRoute(ORG, published.id, publishedLive.revision, ACTOR);
    manifest = await service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] });
    expect(manifest.routes.map((item) => item.id)).toEqual([spare.id]);
  });
});
