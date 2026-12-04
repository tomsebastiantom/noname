import type { Hono } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { notFound, ok } from "../../../../kernel/http/respond";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { IdentityRouteDeps } from "./deps";
import { mfaEnrollmentConfirmSchema } from "./schemas";

export function registerAuthMfaRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.post("/:orgId/mfa/totp/register", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    return ok(
      c,
      await identity.startTotpEnrollment({
        userId: auth.userId,
        userToken: auth.userToken,
      }),
    );
  });

  routes.post("/:orgId/mfa/totp/confirm", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const body = parseBody(
      mfaEnrollmentConfirmSchema.safeParse(await c.req.json()),
      "TOTP confirmation payload",
    );

    await identity.confirmTotpEnrollment({
      orgId,
      userId: auth.userId,
      userToken: auth.userToken,
      code: body.code,
    });
    return ok(c, { ok: true });
  });
}
