/**
 * Durable store parity and real-Postgres concurrency for the platform-admin registry.
 *
 * Skipped unless `DATABASE_URL` points at a live database with the migrations applied through the
 * package's `db:migrate` entrypoint (journaled Drizzle migrations + concurrent indexes):
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/documents/adapters/platform-admin.integration.test.ts
 *
 * This lane does not apply migrations itself. Without a database these are reported as skipped,
 * never as passing durable evidence.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ConflictError, type DomainError } from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  uniqueViolationConstraint,
} from "../../../kernel/errors/postgres-errors";
import type { PlatformAdminService } from "../../platform-admin/ports";
import { createPlatformAdminService } from "../../platform-admin/service";

const databaseUrl = process.env.DATABASE_URL;

const ACTOR = { actorType: "human" as const, actorId: "integration-operator" };

async function makeService() {
  const { createDatabase } = await import("../../../drizzle");
  const { createPostgresDocumentStorage } = await import("./postgres");
  const db = createDatabase(databaseUrl as string);
  const storage = createPostgresDocumentStorage(db);
  const service = createPlatformAdminService({ store: storage });
  return { db, storage, service };
}

async function cleanup(
  db: Awaited<ReturnType<typeof makeService>>["db"],
  orgId: string,
): Promise<void> {
  await db.execute(sql`delete from document_versions where org_id = ${orgId}`);
  await db.execute(sql`delete from document_ops where org_id = ${orgId}`);
  await db.execute(sql`delete from documents where org_id = ${orgId}`);
}

async function createPublishedPanel(
  service: PlatformAdminService,
  orgId: string,
  title = "Integration home",
) {
  const panel = await service.createPanel(
    orgId,
    { title, renderMode: "capability", panelKey: "platform_admin_routes_manager" },
    ACTOR,
  );
  return service.publishPanel(orgId, panel.id, panel.revision, ACTOR);
}

async function createPublishedRoute(
  service: PlatformAdminService,
  orgId: string,
  panelId: string,
  path: string,
  requiredPermissions: string[] = [],
) {
  const route = await service.createRoute(
    orgId,
    {
      path,
      panelRef: panelId,
      title: path,
      section: "integration",
      order: 1,
      surface: "platform",
      requiredPermissions,
    },
    ACTOR,
  );
  return service.publishRoute(orgId, route.id, route.revision, ACTOR);
}

describe.skipIf(!databaseUrl)("platform-admin store against a real database", () => {
  it("publishes immutable snapshots while drafts diverge, lists, versions and archives", async () => {
    const { db, service } = await makeService();
    const org = `e2e-platform-admin-${randomUUID()}`;
    try {
      const panel = await createPublishedPanel(service, org);
      const route = await createPublishedRoute(service, org, panel.id, "/admin/integration");

      // A draft edit keeps the live snapshot and manifest untouched until publish.
      const draftRoute = await service.saveRoute({
        orgId: org,
        id: route.id,
        input: {
          path: "/admin/integration",
          panelRef: panel.id,
          title: "Draft title",
          section: "integration",
          order: 1,
          surface: "platform",
          requiredPermissions: [],
          expectedRevision: route.revision,
        },
        actor: ACTOR,
      });
      expect(draftRoute.status).toBe("published");
      expect(draftRoute.publishedRevision).toBe(route.revision);
      let manifest = await service.manifest({
        platformOrgId: org,
        callerOrgId: org,
        permissions: [],
      });
      expect(manifest.routes.find((item) => item.id === route.id)?.title).toBe(
        "/admin/integration",
      );

      const republished = await service.publishRoute(org, route.id, draftRoute.revision, ACTOR);
      manifest = await service.manifest({ platformOrgId: org, callerOrgId: org, permissions: [] });
      expect(manifest.routes.find((item) => item.id === route.id)?.title).toBe("Draft title");

      const history = await service.listRouteVersions(org, route.id, {
        limit: 10,
        position: null,
      });
      expect(history.items.map((item) => item.revision)).toEqual([
        republished.revision,
        route.revision,
      ]);
      // Wall-clock publication timestamps must not override the monotonic revision ordering.
      await db.execute(sql`
        update document_versions
        set published_at = case
          when version = ${republished.revision} then '2020-01-01T00:00:00Z'::timestamptz
          else '2030-01-01T00:00:00Z'::timestamptz
        end
        where org_id = ${org} and document_id = ${route.id}
      `);
      manifest = await service.manifest({ platformOrgId: org, callerOrgId: org, permissions: [] });
      expect(manifest.routes.find((item) => item.id === route.id)?.title).toBe("Draft title");

      const listed = await service.listPanels(
        org,
        { status: "published", q: "Integration", surface: null },
        { limit: 10, position: null },
      );
      expect(listed.items.map((item) => item.id)).toEqual([panel.id]);

      // A draft panel edit never auto-publishes over the live panel snapshot.
      const panelDraft = await service.savePanel({
        orgId: org,
        id: panel.id,
        input: {
          title: "Draft panel title",
          renderMode: "capability",
          panelKey: "platform_admin_routes_manager",
          expectedRevision: panel.revision,
        },
        actor: ACTOR,
      });
      expect(panelDraft.publishedRevision).toBe(panel.revision);
      manifest = await service.manifest({ platformOrgId: org, callerOrgId: org, permissions: [] });
      expect(manifest.panels.find((item) => item.id === panel.id)?.title).toBe("Integration home");
      const republishedPanel = await service.publishPanel(
        org,
        panel.id,
        panelDraft.revision,
        ACTOR,
      );
      manifest = await service.manifest({ platformOrgId: org, callerOrgId: org, permissions: [] });
      expect(manifest.panels.find((item) => item.id === panel.id)?.title).toBe("Draft panel title");

      const stale = await service
        .publishPanel(org, panel.id, 1, ACTOR)
        .catch((error: unknown) => error);
      expect((stale as { code?: string }).code).toBe("REVISION_CONFLICT");

      // Last operator-visible platform route cannot be archived; the referenced panel is locked too.
      const lastRoute = await service
        .archiveRoute(org, route.id, republished.revision, ACTOR)
        .catch((error: unknown) => error);
      expect((lastRoute as DomainError).code).toBe("LAST_PLATFORM_ROUTE");
      const panelInUse = await service
        .archivePanel(org, panel.id, republishedPanel.revision, ACTOR)
        .catch((error: unknown) => error);
      expect((panelInUse as DomainError).code).toBe("ADMIN_PANEL_IN_USE");
    } finally {
      await cleanup(db, org);
    }
  });

  it("serialises overlapping semantic path drafts: exactly one wins", async () => {
    const { db, service } = await makeService();
    const org = `e2e-platform-admin-path-${randomUUID()}`;
    try {
      const panel = await createPublishedPanel(service, org);
      const input = (path: string) => ({
        path,
        panelRef: panel.id,
        title: "Concurrent path",
        section: "concurrency",
        order: 1,
        surface: "platform" as const,
        requiredPermissions: [],
      });
      const results = await Promise.allSettled([
        service.createRoute(org, input("/admin/workflows/:workflowId"), ACTOR),
        service.createRoute(org, input("/admin/workflows/:id"), ACTOR),
        service.createRoute(org, input("/admin/workflows/new"), ACTOR),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      for (const result of results.filter((item) => item.status === "rejected")) {
        expect((result as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
      }
      const listed = await service.listRoutes(
        org,
        { status: null, q: null, surface: null },
        { limit: 10, position: null },
      );
      expect(listed.items).toHaveLength(1);
    } finally {
      await cleanup(db, org);
    }
  });

  it("serialises concurrent CAS saves: exactly one commits", async () => {
    const { db, service } = await makeService();
    const org = `e2e-platform-admin-cas-${randomUUID()}`;
    try {
      const panel = await service.createPanel(
        org,
        { title: "CAS panel", renderMode: "capability", panelKey: "platform_admin_routes_manager" },
        ACTOR,
      );
      const save = (title: string) =>
        service.savePanel({
          orgId: org,
          id: panel.id,
          input: {
            title,
            renderMode: "capability",
            panelKey: "platform_admin_routes_manager",
            expectedRevision: panel.revision,
          },
          actor: ACTOR,
        });
      const results = await Promise.allSettled([save("A"), save("B")]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      expect(rejected).toHaveLength(1);
      const rejection = rejected[0];
      if (!rejection) throw new Error("expected one rejected save");
      expect((rejection.reason as DomainError).code).toBe("REVISION_CONFLICT");
      const latest = await service.getPanel(org, panel.id);
      expect(latest?.revision).toBe(panel.revision + 1);
    } finally {
      await cleanup(db, org);
    }
  });

  it("serialises concurrent anti-lockout archives so one operator-visible route survives", async () => {
    const { db, service } = await makeService();
    const org = `e2e-platform-admin-lock-${randomUUID()}`;
    try {
      const panel = await createPublishedPanel(service, org);
      const home = await createPublishedRoute(service, org, panel.id, "/admin/home");
      const manager = await createPublishedRoute(service, org, panel.id, "/admin/platform", [
        "platform:admin_routes_manage",
      ]);
      const results = await Promise.allSettled([
        service.archiveRoute(org, home.id, home.revision, ACTOR),
        service.archiveRoute(org, manager.id, manager.revision, ACTOR),
      ]);
      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const rejection = rejected[0];
      if (!rejection) throw new Error("expected one rejected archive");
      expect(["LAST_PLATFORM_ROUTE", "LAST_ROUTE_MANAGER_ACCESS"]).toContain(
        (rejection.reason as DomainError).code,
      );
      const live = await service.listRoutes(
        org,
        { status: "published", q: null, surface: null },
        { limit: 10, position: null },
      );
      expect(live.items).toHaveLength(1);
    } finally {
      await cleanup(db, org);
    }
  });

  it("enforces the exact-path surface-family unique indexes at the database boundary", async () => {
    const { db, storage } = await makeService();
    const org = `e2e-platform-admin-unique-${randomUUID()}`;
    try {
      const draft = {
        orgId: org,
        type: "admin_route",
        key: randomUUID(),
        status: "draft" as const,
        data: { path: "/admin/unique", section: "unique", surface: "platform" },
      };
      await storage.createDocument(draft);
      try {
        await storage.createDocument({ ...draft, key: randomUUID() });
        throw new Error("expected the duplicate platform path index to reject");
      } catch (error) {
        expect(isPostgresUniqueViolation(error)).toBe(true);
        expect(uniqueViolationConstraint(error)).toBe("documents_admin_route_platform_path_unique");
      }
      // A tenant-only route at the same path is a different surface family and is allowed.
      await expect(
        storage.createDocument({
          ...draft,
          key: randomUUID(),
          data: { ...draft.data, surface: "tenant" },
        }),
      ).resolves.toMatchObject({ type: "admin_route" });
    } finally {
      await cleanup(db, org);
    }
  });
});
