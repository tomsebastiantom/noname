import type { Hono } from "hono";
import { notFound, ok } from "../../../../kernel/http/respond";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { TenantBootstrap } from "../../ports";
import type { TenantRouteDeps } from "./deps";

/**
 * The client's boot document (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
 *
 * Everything here is composed from durable sources: `extensions` and `publishableKey` from tenant
 * settings, `platform`/`private` from the release pointer. There is no stored manifest and no PUT —
 * enabling an extension is a tenant-settings write, assigning a bundle is a release operation.
 *
 * `no-store` because the document carries a rotatable public key; a shared cache would keep serving
 * the old one after rotation.
 */
export function registerTenantBootstrapRoutes(routes: Hono, deps: TenantRouteDeps): void {
  routes.get("/:id/bootstrap", async (c) => {
    const orgId = await resolveRouteOrgId(deps.tenantSettings, c.req.param("id"));
    if (!orgId) return notFound(c);

    const [manifest, settings] = await Promise.all([
      deps.service.getManifest(orgId),
      deps.tenantSettings ? deps.tenantSettings.get(orgId) : Promise.resolve(null),
    ]);

    const body: TenantBootstrap = {
      ...manifest,
      publishableKey: settings?.publishableKey ?? null,
    };

    c.header("Cache-Control", "no-store");
    return ok(c, body);
  });
}
