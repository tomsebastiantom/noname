import { tenantResolveSchema } from "@noname/contracts";
import type { Hono } from "hono";
import { notFound, ok } from "../../../../kernel/http/respond";
import { PLATFORM_HOST_SLUG } from "../../../../platform/site-id";
import type { TenantRouteDeps } from "./deps";

export function registerTenantResolveRoutes(routes: Hono, deps: TenantRouteDeps): void {
  routes.get("/resolve/:slug", async (c) => {
    if (!deps.tenantSettings) {
      return c.json({ error: "Store slug resolution unavailable" }, 503);
    }
    const slug = c.req.param("slug");

    // The operator surface is not a tenant: it resolves from configuration, never from a settings document.
    if (slug === PLATFORM_HOST_SLUG) {
      const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
      if (!platformOrgId) return notFound(c);
      return ok(
        c,
        tenantResolveSchema.parse({
          orgId: platformOrgId,
          slug: PLATFORM_HOST_SLUG,
          platform: true,
          servable: true,
        }),
      );
    }

    const orgId = await deps.tenantSettings.resolveStoreSlug(slug);
    if (!orgId) return notFound(c);
    const settings = await deps.tenantSettings.get(orgId);
    // Org resolution always answers; `servable` is the public-readiness decision the worker gates HTML
    // on. Never gate the org lookup itself: proxy, login and admin bootstrap depend on it while a
    // tenant is still provisioning.
    const servable = deps.readiness ? (await deps.readiness.status(orgId)).ready : false;
    return ok(c, tenantResolveSchema.parse({ orgId, slug: settings.slug ?? slug, servable }));
  });
}
