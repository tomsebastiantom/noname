import { scopeResponseSchemas } from "@noname/contracts";
import type { Hono } from "hono";
import { parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, error, notFound, ok } from "../../../../kernel/http/respond";
import { assertActingOrg } from "../../../../platform/acting-org";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import {
  AUTH_DOCUMENT_EDITORS_CURSOR_KIND,
  AUTH_DOCUMENT_PUBLISHERS_CURSOR_KIND,
  AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
  AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_TEAMS_CURSOR_KIND,
  AUTH_TEAM_MEMBERS_CURSOR_KIND,
  AUTH_USER_ACCESS_CURSOR_KIND,
  assertCollectionCursorPosition,
  assertDocumentMemberCursorPosition,
  assertScopeBindingCursorPosition,
  assertTeamCursorPosition,
  assertTeamMemberCursorPosition,
  assertUserAccessCursorPosition,
  authCursorCodec,
  authDocumentMembersFingerprint,
  authScopeBindingsFingerprint,
  authScopeCatalogFingerprint,
  authTeamMembersFingerprint,
  authUserAccessFingerprint,
  normalizeAuthListSearch,
} from "../../pagination";
import { rejectUnknownAuthPageQuery } from "../page-query";
import { type AuthorizationRouteDeps, requireScopeOrAuthManage } from "./deps";
import { scopeCatalogSchema } from "./schemas";

export function registerAuthScopeRoutes(routes: Hono, deps: AuthorizationRouteDeps): void {
  const { tenantSettings, authorization } = deps;
  const codec = deps.cursorCodec ?? authCursorCodec();

  routes.get("/:orgId/scope/collections", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const rejected = rejectUnknownAuthPageQuery(c, ["q"]);
    if (rejected) return rejected;
    const q = normalizeAuthListSearch(c.req.query("q"));
    if (q.length > 200) {
      return error(c, "q must be at most 200 characters", 400, "BAD_REQUEST");
    }
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections", q || null),
    });
    const position =
      request.position === null ? null : assertCollectionCursorPosition(request.position);
    const page = await authorization.listCollectionsPage(orgId, {
      limit: request.limit,
      position,
      ...(q ? { q } : {}),
    });
    return ok(c, parseWire(scopeResponseSchemas.listCollections, page, "scope collections"));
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
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_SCOPE_TEAMS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("teams"),
    });
    const position = request.position === null ? null : assertTeamCursorPosition(request.position);
    const page = await authorization.listTeamsPage(orgId, { limit: request.limit, position });
    return ok(c, parseWire(scopeResponseSchemas.listTeams, page, "scope teams"));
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
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
      fingerprint: authScopeBindingsFingerprint("team"),
    });
    const position =
      request.position === null ? null : assertScopeBindingCursorPosition(request.position);
    const page = await authorization.listCollectionTeamBindingsPage(orgId, {
      limit: request.limit,
      position,
    });
    return ok(c, parseWire(scopeResponseSchemas.listBindings, page, "scope bindings"));
  });

  routes.get("/:orgId/scope/agent-bindings", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
      fingerprint: authScopeBindingsFingerprint("agent"),
    });
    const position =
      request.position === null ? null : assertScopeBindingCursorPosition(request.position);
    const page = await authorization.listCollectionAgentBindingsPage(orgId, {
      limit: request.limit,
      position,
    });
    return ok(c, parseWire(scopeResponseSchemas.listAgentBindings, page, "scope agent bindings"));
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

  routes.get("/:orgId/scope/team/users/:userId/access", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const userId = c.req.param("userId");
    if (!userId) return notFound(c);
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_USER_ACCESS_CURSOR_KIND,
      fingerprint: authUserAccessFingerprint(userId),
    });
    const position =
      request.position === null ? null : assertUserAccessCursorPosition(request.position);
    // Read-only summary for the team drawer: teams first, then the folders those teams can edit, then
    // documents granted directly to the person. This is intentionally an affordance (scope manager/admin),
    // not a second permission check. It is one server-ordered cursor page; the client never fetches every
    // page to display the summary.
    const page = await authorization.listUserAccessPage(orgId, userId, {
      limit: request.limit,
      position,
    });
    return ok(c, parseWire(scopeResponseSchemas.userAccess, page, "team user access"));
  });

  routes.get("/:orgId/scope/team/:team/members", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const crossTenant = assertActingOrg(c, orgId);
    if (crossTenant) return crossTenant;
    const auth = await requireScopeOrAuthManage(c);
    if (auth instanceof Response) return auth;
    const team = c.req.param("team");
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_TEAM_MEMBERS_CURSOR_KIND,
      fingerprint: authTeamMembersFingerprint(team),
    });
    const position =
      request.position === null ? null : assertTeamMemberCursorPosition(request.position);
    const page = await authorization.listTeamMembersPage(orgId, team, {
      limit: request.limit,
      position,
    });
    return ok(c, parseWire(scopeResponseSchemas.teamMembers, page, "team members"));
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
    const documentId = c.req.param("documentId");
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_DOCUMENT_EDITORS_CURSOR_KIND,
      fingerprint: authDocumentMembersFingerprint("editors", documentId),
    });
    const position =
      request.position === null ? null : assertDocumentMemberCursorPosition(request.position);
    const page = await authorization.listDocumentEditorsPage(orgId, documentId, {
      limit: request.limit,
      position,
    });
    return ok(c, parseWire(scopeResponseSchemas.documentEditors, page, "document editors"));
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
    const documentId = c.req.param("documentId");
    const rejected = rejectUnknownAuthPageQuery(c);
    if (rejected) return rejected;
    const request = parsePageRequest(c, {
      codec,
      kind: AUTH_DOCUMENT_PUBLISHERS_CURSOR_KIND,
      fingerprint: authDocumentMembersFingerprint("publishers", documentId),
    });
    const position =
      request.position === null ? null : assertDocumentMemberCursorPosition(request.position);
    const page = await authorization.listDocumentPublishersPage(orgId, documentId, {
      limit: request.limit,
      position,
    });
    return ok(c, parseWire(scopeResponseSchemas.documentPublishers, page, "document publishers"));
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
