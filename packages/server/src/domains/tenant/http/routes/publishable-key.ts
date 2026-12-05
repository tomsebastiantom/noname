import { PERMISSIONS } from "@noname/auth";
import type { Hono } from "hono";
import { notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { denyUnless } from "../../../auth/http/middleware";
import { generatePublishableKey } from "../../../documents/services/tenant-settings.service";
import type { TenantRouteDeps } from "./deps";

/** Publishable-key issuance/rotation (TENANT_MANAGE). Key returned once. */
export function registerTenantPublishableKeyRoutes(routes: Hono, deps: TenantRouteDeps): void {
  const { tenantSettings } = deps;

  routes.post("/:id/publishable-key/rotate", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    if (!tenantSettings) {
      return c.json({ error: "Store keys not supported" }, 503);
    }
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("id"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    // Rotation is get + generate + upsert — one flow, no second service method. The slug is dropped:
    // only the site-domain service writes it, and a stale copy here would revert a rename.
    const current = await tenantSettings.get(orgId);
    const { id: _id, orgId: _org, slug: _slug, ...rest } = current;
    const publishableKey = generatePublishableKey();
    await tenantSettings.upsert(orgId, { ...rest, publishableKey });
    return ok(c, { publishableKey });
  });
}
