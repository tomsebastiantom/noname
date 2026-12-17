/**
 * Durable store parity for the platform-admin registry, against a real Postgres.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied. This lane does
 * not apply migrations itself:
 *
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/documents/adapters/platform-admin.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createPlatformAdminService } from "../../platform-admin/service";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("platform-admin store against a real database", () => {
  it("creates, publishes, lists, versions and archives through the shared documents store", async () => {
    const { createDatabase } = await import("../../../drizzle");
    const { createPostgresDocumentStorage } = await import("./postgres");
    const db = createDatabase(databaseUrl as string);
    const storage = createPostgresDocumentStorage(db);
    const service = createPlatformAdminService({ store: storage });
    const org = `e2e-platform-admin-${randomUUID()}`;
    const actor = { actorType: "human" as const, actorId: "integration-operator" };
    try {
      const panel = await service.createPanel(
        org,
        { title: "Integration home", renderMode: "capability", panelKey: "admin_home" },
        actor,
      );
      const savedPanel = await service.savePanel({
        orgId: org,
        id: panel.id,
        input: {
          title: "Integration home edited",
          renderMode: "capability",
          panelKey: "admin_home",
          expectedRevision: 1,
        },
        actor,
      });
      expect(savedPanel.revision).toBe(2);
      const publishedPanel = await service.publishPanel(org, panel.id, 2, actor);
      expect(publishedPanel.status).toBe("published");
      expect(publishedPanel.revision).toBe(3);

      const route = await service.createRoute(
        org,
        {
          path: "/admin/integration",
          panelRef: panel.id,
          title: "Integration",
          section: "integration",
          order: 1,
          surface: "platform",
          requiredPermissions: [],
        },
        actor,
      );
      const publishedRoute = await service.publishRoute(org, route.id, route.revision, actor);
      expect(publishedRoute.status).toBe("published");

      if (!publishedRoute) throw new Error("route did not publish");
      const manifest = await service.manifest({ platformOrgId: org, callerOrgId: org, permissions: [] });
      expect(manifest.routes.map((item) => item.id)).toEqual([publishedRoute.id]);
      expect(manifest.panels.map((item) => item.id)).toEqual([panel.id]);

      const listed = await service.listPanels(
        org,
        { status: "published", q: "Integration", surface: null },
        { limit: 10, position: null },
      );
      expect(listed.items.map((item) => item.id)).toEqual([panel.id]);

      const history = await service.listPanelVersions(org, panel.id, {
        limit: 10,
        position: null,
      });
      expect(history.items.map((item) => item.revision)).toContain(3);

      const stale = await service
        .publishPanel(org, panel.id, 1, actor)
        .catch((error: unknown) => error);
      expect((stale as { code?: string }).code).toBe("REVISION_CONFLICT");

      // The last platform route and its referenced panel cannot be archived away from the manifest.
      const lastRoute = await service
        .archiveRoute(org, publishedRoute.id, publishedRoute.revision, actor)
        .catch((error: unknown) => error);
      expect((lastRoute as { code?: string }).code).toBe("LAST_PLATFORM_ROUTE");
    } finally {
      await db.execute(sql`delete from document_versions where org_id = ${org}`);
      await db.execute(sql`delete from document_ops where org_id = ${org}`);
      await db.execute(sql`delete from documents where org_id = ${org}`);
    }
  });
});
