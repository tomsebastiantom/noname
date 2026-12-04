import type { Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { notFound, ok } from "../../../../kernel/http/respond";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { AuthorizationRouteDeps, IdentityRouteDeps } from "./deps";

/**
 * The one route that needs both services (SRV-ID-05): identity supplies the facts about the session (MFA
 * enrolment, the org's admin-MFA policy), authorization supplies what the caller may do (roles, the flat
 * permission list, the primary team role). The response body is unchanged — the two halves are merged here
 * rather than by a composite service, so neither service has to know the other exists.
 */
export function registerAuthSessionRoutes(
  routes: Hono,
  deps: IdentityRouteDeps & AuthorizationRouteDeps,
): void {
  const { identity, authorization, tenantSettings } = deps;

  routes.get("/:orgId/session", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const status = await identity.getSessionStatus(orgId, auth.userId);
    const authority = await authorization.projectSessionAuthority({
      userToken: auth.userToken,
      payload: auth.payload,
    });
    return ok(c, { ...status, ...authority });
  });
}
