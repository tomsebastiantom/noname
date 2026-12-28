import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { DomainError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import {
  createCursorCodec,
  InvalidCursorError,
  PAGE_CURSOR_KEYS_ENV,
} from "../../kernel/http/pagination";
import type { PlatformAdminService } from "./ports";
import {
  createPlatformAdminService,
  PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
  PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
  platformAdminListFingerprint,
  platformAdminVersionsFingerprint,
} from "./service";
import { createMemoryPlatformAdminStore } from "./test-store";

const ORG = "platform-org";
const TENANT = "tenant-org";
const ACTOR: WriteAudit = { actorType: "human", actorId: "operator-1" };
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "p".repeat(32) }] });
const navigationReader = { listPublishedNavigationMenus: async () => [] };

function setup() {
  const memory = createMemoryPlatformAdminStore();
  const service = createPlatformAdminService({
    store: memory.store,
    cursorCodec,
    navigation: navigationReader,
  });
  return { ...memory, service };
}

async function panel(service: PlatformAdminService, title = "Admin home", overrides = {}) {
  return service.createPanel(
    ORG,
    {
      title,
      renderMode: "capability",
      panelKey: "platform_admin_routes_manager",
      ...overrides,
    },
    ACTOR,
  );
}

async function specPanel(service: PlatformAdminService, title = "Spec panel") {
  return service.createPanel(
    ORG,
    {
      title,
      renderMode: "spec",
      spec: { root: "main", elements: { main: { type: "StackBase" } } },
    },
    ACTOR,
  );
}

async function publishedSpecPanel(service: PlatformAdminService, title = "Spec panel") {
  const created = await specPanel(service, title);
  return service.publishPanel(ORG, created.id, created.revision, ACTOR);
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
      surface: "platform" as const,
      requiredPermissions: [],
      ...overrides,
    },
    ACTOR,
  );
}

async function systemRoute(
  service: PlatformAdminService,
  panelRef: string,
  overrides: Record<string, unknown> = {},
) {
  return service.createSystemRoute(
    ORG,
    {
      path: "/admin/platform",
      panelRef,
      title: "Platform registry",
      surface: "platform" as const,
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
      ...overrides,
    },
    ACTOR,
  );
}

async function publishedPanel(service: PlatformAdminService, title = "Admin home") {
  const created = await panel(service, title);
  return service.publishPanel(ORG, created.id, created.revision, ACTOR);
}

async function publishedRoute(
  service: PlatformAdminService,
  panelRef: string,
  overrides: Record<string, unknown> = {},
) {
  const created = await route(service, panelRef, overrides);
  return service.publishRoute(ORG, created.id, created.revision, ACTOR);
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

  it("rejects platform-only capabilities on tenant/both routes and ignores unregistered service overrides", async () => {
    const memory = createMemoryPlatformAdminStore();
    const injected = createPlatformAdminService({
      store: memory.store,
      cursorCodec,
      isKnownPanelKey: () => true,
      navigation: navigationReader,
    });
    const injectedPanel = await errorOf(
      injected.createPanel(
        ORG,
        { title: "Bad", renderMode: "capability", panelKey: "admin_home" },
        ACTOR,
      ),
    );
    expect(injectedPanel).toBeInstanceOf(ValidationError);
    expect(injectedPanel.details?.field).toBe("panelKey");

    const { service } = setup();
    const capabilityPanel = await publishedPanel(service);
    for (const surface of ["tenant", "both"] as const) {
      const incompatible = await errorOf(
        route(service, capabilityPanel.id, {
          path: `/admin/${surface}-capability`,
          surface,
          requiredPermissions: [],
        }),
      );
      expect(incompatible).toBeInstanceOf(ValidationError);
      expect(incompatible.details?.field).toBe("surface");
    }

    const spec = await specPanel(service);
    const tenantRoute = await route(service, spec.id, {
      path: "/admin/spec-tenant",
      surface: "tenant",
      requiredPermissions: [],
    });
    expect(tenantRoute.data.surface).toBe("tenant");
  });

  it("rejects unknown permission names and unknown panel references", async () => {
    const { service } = setup();
    const p = await panel(service);
    const badPermission = await errorOf(
      route(service, p.id, { requiredPermissions: ["platform:not_a_permission"] }),
    );
    expect(badPermission).toBeInstanceOf(ValidationError);
    expect(badPermission.details?.field).toBe("requiredPermissions");

    const missingPanel = await errorOf(route(service, "99999999-9999-4999-8999-999999999999"));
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
    const p = await specPanel(service);
    await route(service, p.id, { path: "/admin/family", surface: "platform" });

    const platformDup = await errorOf(
      route(service, p.id, { path: "/admin/family", surface: "platform" }),
    );
    expect(platformDup.httpStatus).toBe(409);
    const bothDup = await errorOf(route(service, p.id, { path: "/admin/family", surface: "both" }));
    expect(bothDup.httpStatus).toBe(409);

    // A tenant-only route occupies a different surface family and is allowed.
    const tenantRoute = await route(service, p.id, {
      path: "/admin/family",
      surface: "tenant",
      title: "Tenant home",
    });
    expect(tenantRoute.data.surface).toBe("tenant");
  });

  it("rejects semantic path collisions: parameter names and static-vs-parameter", async () => {
    const { service } = setup();
    const p = await specPanel(service);
    await route(service, p.id, { path: "/admin/workflows/:workflowId", surface: "platform" });

    for (const path of ["/admin/workflows/:id", "/admin/workflows/new"]) {
      const dup = await errorOf(route(service, p.id, { path, surface: "platform" }));
      expect(dup.httpStatus).toBe(409);
    }
    const disjointSurface = await route(service, p.id, {
      path: "/admin/workflows/:id",
      surface: "tenant",
    });
    expect(disjointSurface.data.path).toBe("/admin/workflows/:id");
    const deeper = await route(service, p.id, {
      path: "/admin/workflows/:id/edit",
      surface: "platform",
    });
    expect(deeper.data.path).toBe("/admin/workflows/:id/edit");
  });

  it("validates route IDs before any uuid SQL lookup", async () => {
    const { service } = setup();
    expect(await service.getPanel(ORG, "not-a-uuid")).toBeNull();
    expect(await service.getRoute(ORG, "not-a-uuid")).toBeNull();
    expect(await errorOf(service.publishPanel(ORG, "not-a-uuid", 1, ACTOR))).toBeInstanceOf(
      NotFoundError,
    );
    expect(await errorOf(service.archiveRoute(ORG, "not-a-uuid", 1, ACTOR))).toBeInstanceOf(
      NotFoundError,
    );
    expect(
      await errorOf(service.listRouteVersions(ORG, "not-a-uuid", { limit: 10, position: null })),
    ).toBeInstanceOf(NotFoundError);
  });

  it("requires the panel to have a live publication at route publish time, not draft time", async () => {
    const { service, ops, versions } = setup();
    const p = await panel(service);
    const created = await route(service, p.id);
    expect(created.status).toBe("draft");

    const opsBefore = ops.length;
    const versionsBefore = versions.length;
    const refused = await errorOf(service.publishRoute(ORG, created.id, created.revision, ACTOR));
    expect(refused).toBeInstanceOf(ValidationError);
    expect(refused.details?.field).toBe("panelRef");
    // The refusal rolls back with the transaction: no publication snapshot and no audit entry.
    expect(ops).toHaveLength(opsBefore);
    expect(versions).toHaveLength(versionsBefore);

    const publishedPanelDto = await service.publishPanel(ORG, p.id, p.revision, ACTOR);
    const publishedRouteDto = await service.publishRoute(ORG, created.id, created.revision, ACTOR);
    expect(publishedRouteDto.status).toBe("published");
    expect(publishedPanelDto.status).toBe("published");
  });
});

describe("platform admin revision, publication and history", () => {
  it("enforces revision concurrency on save and lifecycle commands", async () => {
    const { service } = setup();
    const p = await panel(service);
    expect(p.revision).toBe(1);
    expect(p.publishedRevision).toBeNull();

    const staleSave = await errorOf(
      service.savePanel({
        orgId: ORG,
        id: p.id,
        input: {
          title: "Renamed",
          renderMode: "capability",
          panelKey: "platform_admin_routes_manager",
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
        panelKey: "platform_admin_routes_manager",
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
    expect(published.publishedRevision).toBe(3);
  });

  it("keeps a published route live while its draft changes, publishing only on an explicit publish", async () => {
    const { service, ops } = setup();
    const p = await publishedPanel(service);
    const created = await route(service, p.id, { title: "Original title" });
    const published = await service.publishRoute(ORG, created.id, created.revision, ACTOR);
    expect(published.publishedRevision).toBe(published.revision);

    let versions = await service.listRouteVersions(ORG, created.id, {
      limit: 10,
      position: null,
    });
    expect(versions.items).toHaveLength(1);
    expect(versions.items[0]?.revision).toBe(published.revision);
    expect(versions.items[0]?.data.path).toBe("/admin/home");

    const saved = await service.saveRoute({
      orgId: ORG,
      id: created.id,
      input: {
        path: "/admin/home",
        panelRef: p.id,
        title: "Edited draft",
        surface: "platform",
        requiredPermissions: [],
        expectedRevision: published.revision,
      },
      actor: ACTOR,
    });
    expect(saved.status).toBe("published");
    expect(saved.revision).toBe(published.revision + 1);
    expect(saved.publishedRevision).toBe(published.revision);

    let manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.routes.find((item) => item.id === created.id)?.title).toBe("Original title");

    versions = await service.listRouteVersions(ORG, created.id, { limit: 10, position: null });
    expect(versions.items).toHaveLength(1);

    const republished = await service.publishRoute(ORG, created.id, saved.revision, ACTOR);
    expect(republished.revision).toBe(saved.revision + 1);
    manifest = await service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] });
    expect(manifest.routes.find((item) => item.id === created.id)?.title).toBe("Edited draft");

    versions = await service.listRouteVersions(ORG, created.id, { limit: 10, position: null });
    expect(versions.items.map((version) => version.revision)).toEqual([
      republished.revision,
      published.revision,
    ]);

    const operations = ops.map((op) => op.operation);
    expect(operations).toContain("platform_admin.route.create");
    expect(operations).toContain("platform_admin.route.save");
    expect(operations).toContain("platform_admin.route.publish");
    expect(ops.every((op) => op.actorId === ACTOR.actorId)).toBe(true);
  });

  it("does not auto-publish edits to a panel referenced by a live route", async () => {
    const { service } = setup();
    const p = await publishedPanel(service, "Original panel");
    const published = await publishedRoute(service, p.id, { title: "Home" });
    expect(published.status).toBe("published");

    const edited = await service.savePanel({
      orgId: ORG,
      id: p.id,
      input: {
        title: "Draft panel edit",
        renderMode: "capability",
        panelKey: "platform_admin_routes_manager",
        expectedRevision: p.revision,
      },
      actor: ACTOR,
    });
    expect(edited.status).toBe("published");
    expect(edited.revision).toBe(p.revision + 1);
    expect(edited.publishedRevision).toBe(p.revision);

    let manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.panels.find((item) => item.id === p.id)?.title).toBe("Original panel");

    const republished = await service.publishPanel(ORG, p.id, edited.revision, ACTOR);
    manifest = await service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] });
    expect(manifest.panels.find((item) => item.id === p.id)?.title).toBe("Draft panel edit");
    expect(republished.publishedRevision).toBe(republished.revision);
  });

  it("selects the latest snapshot by monotonic revision, not wall-clock publishedAt", async () => {
    const { service, versions } = setup();
    const first = await publishedPanel(service, "First title");
    await publishedRoute(service, first.id, { path: "/admin/ordering-home", title: "Ordering" });
    const draft = await service.savePanel({
      orgId: ORG,
      id: first.id,
      input: {
        title: "Second title",
        renderMode: "capability",
        panelKey: "platform_admin_routes_manager",
        expectedRevision: first.revision,
      },
      actor: ACTOR,
    });
    const second = await service.publishPanel(ORG, first.id, draft.revision, ACTOR);
    const snapshots = versions.filter((version) => version.documentId === first.id);
    expect(snapshots).toHaveLength(2);
    const older = snapshots.find((version) => version.version === first.revision);
    const newer = snapshots.find((version) => version.version === second.revision);
    expect(older).toBeDefined();
    expect(newer).toBeDefined();
    // A backward/equal wall clock must not make the older publication win.
    older!.publishedAt = new Date("2030-01-01T00:00:00.000Z");
    newer!.publishedAt = new Date("2020-01-01T00:00:00.000Z");

    const panel = await service.getPanel(ORG, first.id);
    expect(panel?.publishedRevision).toBe(second.revision);
    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.panels.find((item) => item.id === first.id)?.title).toBe("Second title");
    expect(manifest.panels.find((item) => item.id === first.id)?.revision).toBe(second.revision);
  });

  it("rejects saving a published panel draft to a capability incompatible with a live referring route", async () => {
    const { service } = setup();
    const spec = await publishedSpecPanel(service, "Spec panel");
    await publishedRoute(service, spec.id, {
      path: "/admin/tenant-live",
      surface: "tenant",
      requiredPermissions: [],
    });

    const incompatible = await errorOf(
      service.savePanel({
        orgId: ORG,
        id: spec.id,
        input: {
          title: "Manager draft",
          renderMode: "capability",
          panelKey: "platform_admin_routes_manager",
          expectedRevision: spec.revision,
        },
        actor: ACTOR,
      }),
    );
    expect(incompatible.code).toBe("ADMIN_PANEL_CAPABILITY_INCOMPATIBLE");
    expect(incompatible.httpStatus).toBe(409);
    expect(incompatible.details).toMatchObject({
      panelId: spec.id,
      panelKey: "platform_admin_routes_manager",
      routeSurface: "tenant",
    });
    const unchanged = await service.getPanel(ORG, spec.id);
    expect(unchanged?.data.renderMode).toBe("spec");
    expect(unchanged?.revision).toBe(spec.revision);
  });

  it("rejects republishing a panel whose capability becomes incompatible with a live tenant route", async () => {
    const { service } = setup();
    const spec = await publishedSpecPanel(service, "Spec panel");
    const tenantDraft = await route(service, spec.id, {
      path: "/admin/tenant-republish",
      surface: "tenant",
      requiredPermissions: [],
    });
    // No live route exists yet, so the draft capability change is allowed while the published
    // snapshot stays spec and keeps the tenant route valid.
    const managerDraft = await service.savePanel({
      orgId: ORG,
      id: spec.id,
      input: {
        title: "Manager draft",
        renderMode: "capability",
        panelKey: "platform_admin_routes_manager",
        expectedRevision: spec.revision,
      },
      actor: ACTOR,
    });
    expect(managerDraft.status).toBe("published");
    expect(managerDraft.publishedRevision).toBe(spec.revision);

    const liveTenant = await service.publishRoute(ORG, tenantDraft.id, tenantDraft.revision, ACTOR);
    expect(liveTenant.status).toBe("published");

    const incompatible = await errorOf(
      service.publishPanel(ORG, spec.id, managerDraft.revision, ACTOR),
    );
    expect(incompatible.code).toBe("ADMIN_PANEL_CAPABILITY_INCOMPATIBLE");
    expect(incompatible.httpStatus).toBe(409);
    expect(incompatible.details).toMatchObject({
      panelId: spec.id,
      routeId: tenantDraft.id,
      routeSurface: "tenant",
      panelKey: "platform_admin_routes_manager",
    });
    const unchanged = await service.getPanel(ORG, spec.id);
    expect(unchanged?.publishedRevision).toBe(spec.revision);
    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [],
    });
    expect(manifest.routes.find((item) => item.path === "/admin/tenant-republish")?.surface).toBe(
      "tenant",
    );
  });

  it("blocks archiving a panel referenced by a live route", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const published = await publishedRoute(service, p.id);

    const panelInUse = await errorOf(service.archivePanel(ORG, p.id, p.revision, ACTOR));
    expect(panelInUse.code).toBe("ADMIN_PANEL_IN_USE");

    const sparePanel = await publishedPanel(service, "Spare");
    await publishedRoute(service, sparePanel.id, { path: "/admin/spare", title: "Spare" });

    const archived = await service.archiveRoute(ORG, published.id, published.revision, ACTOR);
    expect(archived.status).toBe("archived");
    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.routes.map((item) => item.path)).toEqual(["/admin/spare"]);
    expect(manifest.panels.map((item) => item.id)).toEqual([sparePanel.id]);

    const archivedPanel = await service.archivePanel(ORG, p.id, p.revision, ACTOR);
    expect(archivedPanel.status).toBe("archived");
  });

  it("fails the manifest with a typed error for an invalid snapshot instead of skipping it", async () => {
    const { service, versions } = setup();
    const p = await publishedPanel(service);
    const published = await publishedRoute(service, p.id);
    const snapshot = versions.find((version) => version.documentId === published.id);
    expect(snapshot).toBeDefined();
    snapshot!.data.path = "not a canonical /admin path";

    const invalid = await errorOf(
      service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] }),
    );
    expect(invalid.code).toBe("ADMIN_REGISTRY_INVALID");
    expect(invalid.httpStatus).toBe(500);
  });

  it("fails the manifest when a published route references a panel with no live snapshot", async () => {
    const { service, rows } = setup();
    const p = await publishedPanel(service);
    await publishedRoute(service, p.id);
    const panelRow = rows.find((row) => row.id === p.id);
    expect(panelRow).toBeDefined();
    panelRow!.status = "archived";

    const invalid = await errorOf(
      service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] }),
    );
    expect(invalid.code).toBe("ADMIN_REGISTRY_INVALID");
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

describe("platform admin locks and operator-visible counting", () => {
  function editorInput(
    data: {
      path: string;
      panelRef: string;
      title: string;
      surface: "platform" | "tenant" | "both";
      requiredPermissions: string[];
      requiredAnyPermissions?: string[];
      requiredExtension?: string;
    },
    revision: number,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      path: data.path,
      panelRef: data.panelRef,
      title: data.title,
      surface: data.surface,
      requiredPermissions: data.requiredPermissions,
      ...(data.requiredAnyPermissions?.length
        ? { requiredAnyPermissions: data.requiredAnyPermissions }
        : {}),
      ...(data.requiredExtension ? { requiredExtension: data.requiredExtension } : {}),
      expectedRevision: revision,
      ...overrides,
    };
  }

  it("rejects removed route navigation fields on editor saves instead of preserving them", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const created = await publishedRoute(service, p.id);
    for (const legacy of [
      { nav: false },
      { profileMenu: true },
      { section: "Navigation" },
      { order: 10 },
      { icon: "home" },
    ]) {
      const rejected = await errorOf(
        service.saveRoute({
          orgId: ORG,
          id: created.id,
          input: {
            ...editorInput(created.data, created.revision),
            ...legacy,
          },
          actor: ACTOR,
        }),
      );
      expect(rejected).toBeInstanceOf(ValidationError);
    }
  });

  it("refuses to archive a system route and keeps its reservation fields immutable", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    await publishedRoute(service, p.id, { path: "/admin/home", title: "Home" });
    const created = await systemRoute(service, p.id);
    const publishedSystem = await service.publishRoute(ORG, created.id, created.revision, ACTOR);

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
          title: "Platform registry",
          surface: "platform",
          requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
          expectedRevision: publishedSystem.revision,
        },
        actor: ACTOR,
      }),
    );
    expect(changePath.code).toBe("SYSTEM_ROUTE_LOCKED");

    for (const overrides of [
      { panelRef: "99999999-9999-4999-8999-999999999999" },
      { surface: "tenant" },
      { requiredPermissions: [] },
      { requiredAnyPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
      { requiredExtension: "commerce" },
    ]) {
      const locked = await errorOf(
        service.saveRoute({
          orgId: ORG,
          id: publishedSystem.id,
          input: editorInput(publishedSystem.data, publishedSystem.revision, overrides),
          actor: ACTOR,
        }),
      );
      expect(locked.code).toBe("SYSTEM_ROUTE_LOCKED");
    }

    // Presentation may be edited as a draft; the published snapshot stays live until publish.
    const renamedDraft = await service.saveRoute({
      orgId: ORG,
      id: publishedSystem.id,
      input: {
        path: "/admin/platform",
        panelRef: p.id,
        title: "Platform registry draft",
        surface: "platform",
        requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
        expectedRevision: publishedSystem.revision,
      },
      actor: ACTOR,
    });
    expect(renamedDraft.status).toBe("published");
    let manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(manifest.routes.find((item) => item.id === renamedDraft.id)?.title).toBe(
      "Platform registry",
    );

    const renamed = await service.publishRoute(ORG, renamedDraft.id, renamedDraft.revision, ACTOR);
    manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(manifest.routes.find((item) => item.id === renamed.id)?.title).toBe(
      "Platform registry draft",
    );
  });

  it("refuses to remove the last operator-visible platform route", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const only = await publishedRoute(service, p.id);
    const error = await errorOf(service.archiveRoute(ORG, only.id, only.revision, ACTOR));
    expect(error.code).toBe("LAST_PLATFORM_ROUTE");
  });

  it("counts only routes actually manifest-visible to the platform_operator bundle", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const home = await publishedRoute(service, p.id, { path: "/admin/home", title: "Home" });
    // This route *contains* admin_routes_manage but needs content:draft_write too, which the
    // platform_operator bundle does not grant, so it is not a route-manager entry for that operator.
    const fakeManager = await publishedRoute(service, p.id, {
      path: "/admin/fake-manager",
      title: "Fake manager",
      requiredPermissions: [
        PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
        PERMISSIONS.CONTENT_DRAFT_WRITE,
      ],
    });

    // Archiving home would leave only the operator-invisible fake manager â†’ the last platform
    // route lock must still fire (a naive "any route" counter would wrongly let this through).
    const archiveHome = await errorOf(service.archiveRoute(ORG, home.id, home.revision, ACTOR));
    expect(archiveHome.code).toBe("LAST_PLATFORM_ROUTE");

    // A real operator-visible manager route plus the fake one: removing the real manager must fail.
    const realManager = await publishedRoute(service, p.id, {
      path: "/admin/platform",
      title: "Real manager",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    const archiveReal = await errorOf(
      service.archiveRoute(ORG, realManager.id, realManager.revision, ACTOR),
    );
    expect(archiveReal.code).toBe("LAST_ROUTE_MANAGER_ACCESS");

    // The operator-invisible fake route itself can be archived; it never counted as access.
    const archivedFake = await service.archiveRoute(
      ORG,
      fakeManager.id,
      fakeManager.revision,
      ACTOR,
    );
    expect(archivedFake.status).toBe("archived");
  });

  it("allows draft edits but refuses publishing a change that removes the last manager access", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    await publishedRoute(service, p.id, { path: "/admin/home", title: "Home" });
    const manager = await publishedRoute(service, p.id, {
      path: "/admin/platform",
      title: "Manager",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });

    const draft = await service.saveRoute({
      orgId: ORG,
      id: manager.id,
      input: {
        path: "/admin/platform",
        panelRef: p.id,
        title: "Manager no longer",
        surface: "platform",
        requiredPermissions: [],
        expectedRevision: manager.revision,
      },
      actor: ACTOR,
    });
    expect(draft.status).toBe("published");
    const blocked = await errorOf(service.publishRoute(ORG, manager.id, draft.revision, ACTOR));
    expect(blocked.code).toBe("LAST_ROUTE_MANAGER_ACCESS");

    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(manifest.routes.find((item) => item.id === manager.id)?.requiredPermissions).toContain(
      PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
    );
  });

  it("lets a draft or tenant-only route be archived without platform locks", async () => {
    const { service } = setup();
    const p = await publishedPanel(service);
    const draft = await route(service, p.id, { path: "/admin/draft", title: "Draft" });
    const archivedDraft = await service.archiveRoute(ORG, draft.id, draft.revision, ACTOR);
    expect(archivedDraft.status).toBe("archived");

    const tenantPanel = await publishedSpecPanel(service, "Tenant spec panel");
    const tenantOnly = await publishedRoute(service, tenantPanel.id, {
      path: "/admin/tenant-home",
      title: "Tenant home",
      surface: "tenant",
    });
    const archivedTenant = await service.archiveRoute(
      ORG,
      tenantOnly.id,
      tenantOnly.revision,
      ACTOR,
    );
    expect(archivedTenant.status).toBe("archived");
  });
});

describe("platform admin list paging", () => {
  it("serves a first/final page without cursor key material", async () => {
    vi.stubEnv(PAGE_CURSOR_KEYS_ENV, "");
    try {
      const memory = createMemoryPlatformAdminStore();
      const service = createPlatformAdminService({
        store: memory.store,
        navigation: navigationReader,
      });
      const listFilter = { status: null, q: null, surface: null };

      const p = await panel(service, "Keyless panel");
      const panels = await service.listPanels(ORG, listFilter, { limit: 10, position: null });
      expect(panels.items.map((item) => item.id)).toEqual([p.id]);
      expect(panels.nextCursor).toBeNull();

      const r = await route(service, p.id, { path: "/admin/keyless" });
      const routes = await service.listRoutes(ORG, listFilter, { limit: 10, position: null });
      expect(routes.items.map((item) => item.id)).toEqual([r.id]);
      expect(routes.nextCursor).toBeNull();

      const first = await service.publishPanel(ORG, p.id, p.revision, ACTOR);
      await service.publishPanel(ORG, p.id, first.revision, ACTOR);
      const versions = await service.listPanelVersions(ORG, p.id, { limit: 10, position: null });
      expect(versions.items).toHaveLength(2);
      expect(versions.nextCursor).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails loudly when a next-page cursor needs keys and none are configured", async () => {
    vi.stubEnv(PAGE_CURSOR_KEYS_ENV, "");
    try {
      const memory = createMemoryPlatformAdminStore();
      const service = createPlatformAdminService({
        store: memory.store,
        navigation: navigationReader,
      });
      await panel(service, "First");
      await panel(service, "Second");
      await expect(
        service.listPanels(
          ORG,
          { status: null, q: null, surface: null },
          { limit: 1, position: null },
        ),
      ).rejects.toThrow(PAGE_CURSOR_KEYS_ENV);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("walks updatedAt DESC, id DESC with equal timestamps and no duplicates or gaps", async () => {
    const { service, rows } = setup();
    for (let index = 0; index < 5; index += 1) {
      await panel(service, `Panel ${index}`);
    }
    const timestamp = new Date("2026-12-17T12:00:00.000Z");
    for (const row of rows) row.updatedAt = timestamp;
    const expected = rows.map((row) => row.id).sort((a, b) => (a < b ? 1 : -1));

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

describe("platform admin concurrent mutations (in-memory lock)", () => {
  it("serialises overlapping path drafts so exactly one wins", async () => {
    const { service, rows } = setup();
    const p = await panel(service);
    const results = await Promise.allSettled([
      route(service, p.id, { path: "/admin/workflows/:workflowId", surface: "platform" }),
      route(service, p.id, { path: "/admin/workflows/:id", surface: "platform" }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(DomainError);
    expect(((rejected[0] as PromiseRejectedResult).reason as DomainError).httpStatus).toBe(409);
    expect(rows.filter((row) => row.type === "admin_route")).toHaveLength(1);
  });

  it("serialises the same expectedRevision so exactly one save commits", async () => {
    const { service } = setup();
    const p = await panel(service, "Concurrent panel");
    const save = (title: string) =>
      service.savePanel({
        orgId: ORG,
        id: p.id,
        input: {
          title,
          renderMode: "capability",
          panelKey: "platform_admin_routes_manager",
          expectedRevision: p.revision,
        },
        actor: ACTOR,
      });
    const results = await Promise.allSettled([save("A"), save("B")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as DomainError).code).toBe(
      "REVISION_CONFLICT",
    );
    const latest = await service.getPanel(ORG, p.id);
    expect(latest?.revision).toBe(p.revision + 1);
  });
});

describe("admin manifest projection", () => {
  it("filters by caller org type and effective permissions; a tenant never receives platform metadata", async () => {
    const { service } = setup();
    const p = await publishedSpecPanel(service, "Manifest spec panel");
    const platformRoute = await publishedRoute(service, p.id, {
      path: "/admin/platform",
      title: "Platform",
      surface: "platform",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    const platformHome = await publishedRoute(service, p.id, {
      path: "/admin/home",
      title: "Platform home",
      surface: "platform",
    });
    const tenantRoute = await publishedRoute(service, p.id, {
      path: "/admin/tenant",
      title: "Tenant",
      surface: "tenant",
      requiredPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });
    const bothRoute = await publishedRoute(service, p.id, {
      path: "/admin/both",
      title: "Both",
      surface: "both",
      requiredPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
    });
    expect([platformRoute.id, platformHome.id, tenantRoute.id, bothRoute.id]).toHaveLength(4);

    const tenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      // Even an adversarial platform permission claim cannot cross the surface boundary.
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    });
    expect(tenant.orgType).toBe("tenant");
    expect(tenant.routes.map((item) => item.path).sort()).toEqual(["/admin/both", "/admin/tenant"]);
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
    expect(platform.routes.map((item) => item.path).sort()).toEqual(["/admin/both", "/admin/home"]);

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
    const published = await publishedRoute(service, p.id, { path: "/admin/live", title: "Live" });
    const spare = await publishedRoute(service, p.id, { path: "/admin/spare", title: "Spare" });

    let manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.routes.map((item) => item.id).sort()).toEqual([published.id, spare.id].sort());
    expect(manifest.routes.find((item) => item.id === draft.id)).toBeUndefined();

    await service.archiveRoute(ORG, published.id, published.revision, ACTOR);
    manifest = await service.manifest({ platformOrgId: ORG, callerOrgId: ORG, permissions: [] });
    expect(manifest.routes.map((item) => item.id)).toEqual([spare.id]);
  });

  it("sorts manifest routes by path and always emits the required navigation menus", async () => {
    const { service } = setup();
    const p = await publishedSpecPanel(service, "Sort panel");
    await publishedRoute(service, p.id, { path: "/admin/z", title: "Alpha" });
    await publishedRoute(service, p.id, { path: "/admin/a", title: "Omega" });
    await publishedRoute(service, p.id, { path: "/admin/m", title: "Middle" });

    const manifest = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
    });
    expect(manifest.routes.map((item) => item.path)).toEqual(["/admin/a", "/admin/m", "/admin/z"]);
    expect(manifest.navigation).toEqual({ menus: [] });
    for (const route of manifest.routes) {
      for (const legacy of ["nav", "profileMenu", "section", "order", "icon"]) {
        expect(route, `${route.path} ${legacy}`).not.toHaveProperty(legacy);
      }
    }
  });
});
