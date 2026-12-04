import type { Hono } from "hono";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { type IdentityRouteDeps, requireScopeOrAuthManage } from "./deps";
import { assertCanAssignRole } from "./role-guards";
import { staffInviteSchema, teamRoleUpdateSchema } from "./schemas";

export function registerAuthTeamRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.get("/:orgId/users", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;

    return ok(c, await identity.listTeamUsers(orgId));
  });

  routes.post("/:orgId/users/invite", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(staffInviteSchema.safeParse(await c.req.json()), "invite payload");
    await assertCanAssignRole(c, body.role);
    return created(c, await identity.inviteTeamUser(orgId, body));
  });

  routes.put("/:orgId/users/:userId/role", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(teamRoleUpdateSchema.safeParse(await c.req.json()), "role payload");
    await assertCanAssignRole(c, body.role);
    const userId = c.req.param("userId");
    await identity.updateTeamUserRole(orgId, userId, body.role);
    return ok(c, { ok: true });
  });
}
