import { PERMISSIONS } from "@noname/auth";
import { siteDomainChangeSchema, siteDomainSchema } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import type { TenantRouteDeps } from "./deps";

function notConfigured(c: Context) {
  return error(c, "Site domain is not configured", 503, "SERVICE_UNAVAILABLE");
}

/**
 * The tenant admin surface for the site's domain: read the slug, change it.
 *
 * The target org is **only** the authenticated one. A body that carries an `orgId` is refused rather
 * than stripped, because silently ignoring it would answer 200 to a cross-tenant write attempt and
 * leave the caller believing it landed. Renaming another tenant is the platform route
 * (`/api/platform/tenants/:orgId/domain`), which requires a platform operator.
 */
export function registerTenantDomainRoutes(routes: Hono, deps: TenantRouteDeps): void {
  const domain = deps.siteDomain;

  routes.get("/domain", async (c) => {
    if (!domain) return notConfigured(c);
    // The same permission the write needs: the slug is the site's identity, and this surface is the
    // tenant admin panel, not a public endpoint (the public fact is the resolve route).
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org id required", 400);

    return ok(c, parseWire(siteDomainSchema, await domain.read(orgId), "site domain"));
  });

  routes.put("/domain", async (c) => {
    if (!domain) return notConfigured(c);
    const denied = await denyUnless(c, PERMISSIONS.TENANT_MANAGE);
    if (denied) return denied;

    const orgId = getOrgId(c);
    if (!orgId) return error(c, "org id required", 400);

    const body: unknown = await c.req.json().catch(() => null);
    if (body && typeof body === "object" && "orgId" in body) {
      return error(c, "Cross-tenant site domain change refused", 403);
    }

    const parsed = siteDomainChangeSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid site domain", details: parsed.error.flatten() }, 400);
    }

    const changed = await domain.change({
      orgId,
      // Same value on purpose: this route can only ever act on the caller's org.
      actorOrgId: orgId,
      slug: parsed.data.slug,
      actorId: getUserId(c),
      actorType: "user",
      via: "tenant",
    });

    return ok(c, parseWire(siteDomainSchema, changed.domain, "site domain"));
  });
}
