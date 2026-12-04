import {
  allowProjectIdFallbackFromEnv,
  primaryTeamRole,
  resolveAuthContextFromVerifiedPayload,
} from "@noname/auth";
import type { Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { notFound, ok } from "../../../../kernel/http/respond";
import { zitadelIssuer } from "../../../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../../kernel/runtime/zitadel-project-id";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { AuthRouteDeps } from "./deps";

export function registerAuthSessionRoutes(routes: Hono, deps: AuthRouteDeps): void {
  const { service, tenantSettings } = deps;

  routes.get("/:orgId/session", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const status = await service.getSessionStatus(orgId, auth.userId);
    const projectId = zitadelProjectIdOrNull() ?? undefined;
    const { roles, permissions, verticalPermissions } = await resolveAuthContextFromVerifiedPayload(
      auth.userToken,
      auth.payload,
      {
        projectId,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      },
    );
    const teamRole = primaryTeamRole(roles);
    return ok(c, {
      ...status,
      roles,
      // One flat list for the session consumer: the client evaluates the same projection rules the
      // server does (`matchesPermissionRule`), so a vertical key such as `commerce:orders_view` has to
      // arrive here or the orders panel would be projected away from every session (VER-03 item 7).
      permissions: [...permissions, ...verticalPermissions],
      teamRole,
    });
  });
}
