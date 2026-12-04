import type { Hono } from "hono";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { type IdentityRouteDeps, requireAuthManage } from "./deps";
import { authConfigUpdateSchema } from "./schemas";

export function registerAuthConfigRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.get("/:orgId/config", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    return ok(c, await identity.getConfig(orgId));
  });

  routes.put("/:orgId/config", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireAuthManage(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(
      authConfigUpdateSchema.safeParse(await c.req.json()),
      "auth config payload",
    );
    return ok(c, await identity.updateConfig(orgId, body));
  });
}
