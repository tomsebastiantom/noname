import { authSessionStatusSchema, teamAvatarUrl } from "@noname/contracts";
import type { Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { notFound, ok } from "../../../../kernel/http/respond";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { AuthorizationRouteDeps, IdentityRouteDeps } from "./deps";

/**
 * The one route that needs both services (SRV-ID-05): identity supplies the facts about the session (MFA
 * enrolment, the org's admin-MFA policy, the caller's own name and email), authorization supplies what the caller may
 * do (roles, the flat permission list, the primary team role). The two halves are merged here rather than by a
 * composite service, so neither service has to know the other exists.
 */

/**
 * The identity claims a **verified** token may offer when the IdP had no value.
 *
 * This is the documented fallback (spec §5.3), never the source: the payload comes from
 * `requireAuthenticatedUser`, which only returns a signature-verified token. A request body, query parameter or header
 * named `email` is not consulted anywhere on this path.
 */
export function sessionIdentityFallback(payload: Record<string, unknown>): {
  email: string | null;
  displayName: string | null;
} {
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.trim() ? value.trim() : null;

  const fullName = [text(payload.given_name), text(payload.family_name)].filter(Boolean).join(" ");

  return {
    email: text(payload.email),
    displayName: text(payload.name) ?? (fullName || null) ?? text(payload.preferred_username),
  };
}

export function registerAuthSessionRoutes(
  routes: Hono,
  deps: IdentityRouteDeps & AuthorizationRouteDeps,
): void {
  const { identity, authorization, tenantSettings } = deps;

  routes.get("/:orgId/session", async (c) => {
    const siteId = c.req.param("orgId");
    const orgId = await resolveRouteOrgId(tenantSettings, siteId);
    if (!orgId || !siteId) return notFound(c);
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const status = await identity.getSessionStatus(
      orgId,
      auth.userId,
      sessionIdentityFallback(auth.payload),
    );
    const authority = await authorization.projectSessionAuthority({
      userToken: auth.userToken,
      payload: auth.payload,
    });
    // Identity carries the pointer's version; the stable URL is composed here from the **site segment the caller used**,
    // so the browser can fetch it back. No storage URL or signed capability ever appears in this response (RFC D6).
    return ok(
      c,
      authSessionStatusSchema.parse({
        ...status,
        avatarUrl: status.avatarVersion
          ? teamAvatarUrl(siteId, auth.userId, status.avatarVersion)
          : null,
        ...authority,
      }),
    );
  });
}
