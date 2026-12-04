import type { Hono } from "hono";
import { created, notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { type AuthorizationRouteDeps, requireScopeOrAuthManage } from "./deps";
import { scopeCatalogSchema } from "./schemas";

export function registerAuthScopeRoutes(routes: Hono, deps: AuthorizationRouteDeps): void {
  const { tenantSettings, authorization } = deps;

  routes.get("/:orgId/scope/collections", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    return ok(c, await authorization.listCollections(orgId));
  });

  routes.post("/:orgId/scope/collections", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const body = parseBody(scopeCatalogSchema.safeParse(await c.req.json()), "collection payload");
    await authorization.createCollection(orgId, body.slug, body.label ?? body.slug, body.parentId);
    return created(c, { ok: true });
  });

  routes.delete("/:orgId/scope/collections/:slug", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.deleteCollection(orgId, c.req.param("slug"));
    return ok(c, { ok: true });
  });

  routes.get("/:orgId/scope/teams", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    return ok(c, await authorization.listTeams(orgId));
  });

  routes.post("/:orgId/scope/teams", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const body = parseBody(scopeCatalogSchema.safeParse(await c.req.json()), "team payload");
    await authorization.createTeam(orgId, body.slug, body.label ?? body.slug);
    return created(c, { ok: true });
  });

  routes.delete("/:orgId/scope/teams/:slug", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.deleteTeam(orgId, c.req.param("slug"));
    return ok(c, { ok: true });
  });

  routes.get("/:orgId/scope/bindings", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    return ok(c, await authorization.listCollectionTeamBindings(orgId));
  });

  routes.get("/:orgId/scope/agent-bindings", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    return ok(c, await authorization.listCollectionAgentBindings(orgId));
  });

  routes.delete("/:orgId/scope/collection/:collection/agents/:agent/editors", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.unbindCollectionAgentEditors(
      orgId,
      c.req.param("collection"),
      c.req.param("agent"),
    );
    return ok(c, { ok: true });
  });

  routes.put("/:orgId/scope/collection/:collection/teams/:team/editors", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.bindCollectionTeamEditors(
      orgId,
      c.req.param("collection"),
      c.req.param("team"),
    );
    return ok(c, { ok: true });
  });

  routes.put("/:orgId/scope/collection/:collection/teams/:team/publishers", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.bindCollectionTeamPublishers(
      orgId,
      c.req.param("collection"),
      c.req.param("team"),
    );
    return ok(c, { ok: true });
  });

  routes.delete("/:orgId/scope/collection/:collection/teams/:team/editors", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.unbindCollectionTeamEditors(
      orgId,
      c.req.param("collection"),
      c.req.param("team"),
    );
    return ok(c, { ok: true });
  });

  routes.delete("/:orgId/scope/collection/:collection/teams/:team/publishers", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.unbindCollectionTeamPublishers(
      orgId,
      c.req.param("collection"),
      c.req.param("team"),
    );
    return ok(c, { ok: true });
  });

  routes.get("/:orgId/scope/team/:team/members", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    return ok(c, await authorization.listTeamMembers(orgId, c.req.param("team")));
  });

  routes.put("/:orgId/scope/team/:team/editors/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.grantTeamEditor(orgId, c.req.param("team"), c.req.param("userId"));
    return ok(c, { ok: true });
  });

  routes.delete("/:orgId/scope/team/:team/editors/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.revokeTeamEditor(orgId, c.req.param("team"), c.req.param("userId"));
    return ok(c, { ok: true });
  });

  routes.put("/:orgId/scope/team/:team/publishers/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.grantTeamPublisher(orgId, c.req.param("team"), c.req.param("userId"));
    return ok(c, { ok: true });
  });

  routes.delete("/:orgId/scope/team/:team/publishers/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.revokeTeamPublisher(orgId, c.req.param("team"), c.req.param("userId"));
    return ok(c, { ok: true });
  });

  routes.get("/:orgId/scope/document/:documentId/editors", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const editors = await authorization.listDocumentEditors(orgId, c.req.param("documentId"));
    return ok(c, editors);
  });

  routes.put("/:orgId/scope/document/:documentId/editors/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.grantDocumentEditor(
      orgId,
      c.req.param("documentId"),
      c.req.param("userId"),
    );
    return ok(c, { ok: true });
  });

  routes.delete("/:orgId/scope/document/:documentId/editors/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.revokeDocumentEditor(
      orgId,
      c.req.param("documentId"),
      c.req.param("userId"),
    );
    return ok(c, { ok: true });
  });

  routes.get("/:orgId/scope/document/:documentId/publishers", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const publishers = await authorization.listDocumentPublishers(orgId, c.req.param("documentId"));
    return ok(c, publishers);
  });

  routes.put("/:orgId/scope/document/:documentId/publishers/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.grantDocumentPublisher(
      orgId,
      c.req.param("documentId"),
      c.req.param("userId"),
    );
    return ok(c, { ok: true });
  });

  routes.delete("/:orgId/scope/document/:documentId/publishers/:userId", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    await authorization.revokeDocumentPublisher(
      orgId,
      c.req.param("documentId"),
      c.req.param("userId"),
    );
    return ok(c, { ok: true });
  });
}
