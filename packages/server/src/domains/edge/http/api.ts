import { canDraftFromPermissions, EDIT_MODE_FORBIDDEN_ERROR, PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import type { ProjectAuthorizationsPort } from "../../../kernel/auth/project-authorizations";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import { error, notFound, ok } from "../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../platform/org";
import { resolveSiteIdToOrgId } from "../../../platform/site-id";
import { noteSwallowed } from "../../../platform/swallowed";
import { isAudienceKey } from "../../audiences/audience-key";
import { previewSchemaOptions, readPreviewSession, resolvePreviewRequest } from "../../preview";
import type { EdgeService } from "../ports";
import { resolveSchemaPermissions } from "./schema-permissions";

const EDGE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createEdgeRoutes(
  service: EdgeService,
  tenantSettings: TenantSettingsService,
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">,
) {
  const routes = new Hono();

  routes.get("/schema/:siteId", async (c) => {
    const siteId = c.req.param("siteId");
    const orgId = getOrgId(c) || (await resolveSiteIdToOrgId(tenantSettings, siteId));
    if (!orgId) return notFound(c);

    // Admin preview (RFC-PREVIEW-001). Same permission as the audiences panel; a preview renders a
    // different visitor's variant, so an anonymous or non-admin caller must not be able to ask for it.
    const requestedAudience = c.req.query("previewAudience")?.trim() || null;
    const requestedLocale = c.req.query("locale")?.trim() || null;
    const permissions = await resolveSchemaPermissions(c, orgId, authorizations);
    if (requestedAudience && !isAudienceKey(requestedAudience)) {
      return error(c, "Invalid preview audience", 400);
    }
    if (requestedAudience && !permissions.has(PERMISSIONS.TENANT_MANAGE)) {
      return error(c, "Preview requires tenant admin", 403);
    }
    // The editor lane is a higher-privilege render (it returns the stored document, not the projected
    // visitor view) and it is exempt from the public readiness gate. Verify draft authority here, in
    // the origin route, mirroring the worker's `canDraft` gate: a direct caller cannot become an
    // editor just by adding `?edit=true`.
    const requestedEdit = c.req.query("edit") === "true";
    if (requestedEdit && !canDraftFromPermissions(permissions)) {
      return error(c, EDIT_MODE_FORBIDDEN_ERROR, 403);
    }

    // The signed view context (cookie, minted by an authenticated editor) carries the same three axes the
    // query string used to: environment, audience and locale. One precedence rule, in the preview domain,
    // so the toolbar, the reviewer's link and this route cannot disagree.
    const previewSession = readPreviewSession(c);
    const view = resolvePreviewRequest({
      session: previewSession,
      orgId,
      requestedAudienceKey: requestedAudience,
      requestedLocale,
      canPreviewAudience: permissions.has(PERMISSIONS.TENANT_MANAGE),
    });
    // An explicit locale that is not a language tag is the caller's mistake, not a silent fallback: the
    // mint route answers 400 for the same input, and the two must agree.
    if (view.localeInvalid) return error(c, "Invalid preview locale", 400);

    const schema = await service.getSchema(orgId, {
      template: c.req.query("template") || undefined,
      url: c.req.query("url") ?? undefined,
      contentRef: c.req.query("contentRef") ?? undefined,
      verifiedUserId: getUserId(c) || null,
      sessionId: c.req.header("x-session-id") ?? null,
      edit: requestedEdit,
      ...previewSchemaOptions(view),
      permissions,
    });
    return ok(c, schema);
  });

  routes.post("/experience/rendered", async (c) => {
    const userId = getUserId(c);
    if (!userId) return error(c, "Verified account required", 401);
    const sessionId = c.req.header("x-session-id")?.trim() ?? "";
    if (!EDGE_UUID_RE.test(sessionId)) return error(c, "Valid session id required", 400);

    let decisionId: unknown;
    try {
      const body = await c.req.json<{ decisionId?: unknown }>();
      decisionId = body.decisionId;
    } catch (cause) {
      noteSwallowed("edge.api", cause);
      return error(c, "Invalid experience render confirmation", 400);
    }
    if (typeof decisionId !== "string" || !EDGE_UUID_RE.test(decisionId)) {
      return error(c, "Invalid experience render confirmation", 400);
    }

    const accepted = await service.recordExperienceRendered(
      getOrgId(c),
      userId,
      sessionId,
      decisionId,
    );
    return accepted ? ok(c, { accepted: true }) : notFound(c);
  });

  return routes;
}
