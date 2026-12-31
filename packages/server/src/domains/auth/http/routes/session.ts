import { authSessionStatusSchema } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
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
      orgId,
    });
    const expiresAt = sessionExpiresAt(c, auth.payload);
    // No avatar fields: the account page reads `GET /me/avatar`, so a profile-photo read is not part of every session
    // (H1). This response stays identity + authority only, and never carries a storage URL or a signed capability.
    return ok(
      c,
      authSessionStatusSchema.parse({
        ...status,
        ...authority,
        expiresAt,
      }),
    );
  });
}

/**
 * The cookie session's server-enforced deadline, derived by the edge from the decrypted payload. Direct origin
 * calls (tests) fall back to the verified token's own `exp`; a request carrying neither cannot make a claim about
 * session expiry.
 */
function sessionExpiresAt(c: Context, payload: Record<string, unknown>): number {
  const header = Number.parseInt(c.req.header("x-session-expires-at") ?? "", 10);
  if (Number.isFinite(header) && header > 0) return header;
  const exp = payload.exp;
  if (typeof exp === "number" && Number.isFinite(exp) && exp > 0) return Math.floor(exp * 1000);
  throw new ServiceUnavailableError("Session expiry metadata is unavailable");
}
