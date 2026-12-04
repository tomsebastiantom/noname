import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { denyUnless } from "../../../auth/http/middleware";
import type { TenantRouteDeps } from "./deps";

export function registerTenantComponentRoutes(routes: Hono, deps: TenantRouteDeps): void {
  const { service, tenantSettings } = deps;

  routes.post("/:id/components", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("id"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const body = await c.req.json<{ name: string; source: string }>();

    if (!body?.name || !body?.source) {
      return c.json({ error: "name and source are required" }, 400);
    }

    const { buildId } = await service.publishComponent(orgId, body.name, body.source);
    return c.json({ data: { buildId, status: "pending" } }, 202);
  });

  routes.get("/:id/builds/:buildId", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("id"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const buildId = c.req.param("buildId");

    const status = await service.getBuildStatus(orgId, buildId);
    if (!status) {
      return c.json({ error: "build not found" }, 404);
    }

    // The record holds a key; the caller gets a short-lived URL, minted here and only after the permission and cross-tenant checks above. That is what keeps a
    // build record from ever carrying a fetchable address, and what makes an expired link impossible to serve from a cached status (EXT-02).
    // One responder, one payload: the route census counts responder calls, and a second `ok()` here would be an unparsed route it cannot tell apart from a new
    // unvalidated endpoint. The record holds a key; the caller gets a short-lived URL, minted only after the permission and cross-tenant checks above.
    const entry = status.result?.remoteEntry;
    const payload =
      entry && deps.bundleStorage
        ? {
            ...status,
            result: {
              ...status.result,
              remoteEntry: {
                filename: entry.filename,
                url: await deps.bundleStorage.signedUrl(entry.key),
              },
            },
          }
        : status;

    return ok(c, payload);
  });
}
