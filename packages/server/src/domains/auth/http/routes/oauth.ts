import { userIdFromAccessToken } from "@noname/auth";
import type { Hono } from "hono";
import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";
import { notFound, ok } from "../../../../kernel/http/respond";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import { isSupportedLoginProvider } from "../../../documents/contracts";
import type { IdentityRouteDeps } from "./deps";
import { oauthCallbackBodySchema, oauthStartQuerySchema } from "./schemas";
import { appendSessionCookie } from "../session-cookie";

export function registerAuthOAuthRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.get("/:orgId/idp/:provider/start", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const provider = c.req.param("provider");
    if (!isSupportedLoginProvider(provider)) {
      throw new ValidationError("provider", "Unsupported identity provider");
    }

    const query = parseBody(
      oauthStartQuerySchema.safeParse({
        clientId: c.req.query("clientId"),
        redirectUri: c.req.query("redirectUri"),
        codeChallenge: c.req.query("codeChallenge"),
      }),
      "OAuth start parameters",
    );

    return ok(
      c,
      await identity.startIdpLogin({
        orgId,
        provider,
        clientId: query.clientId,
        redirectUri: query.redirectUri,
        codeChallenge: query.codeChallenge,
      }),
    );
  });

  routes.post("/:orgId/callback", async (c) => {
    const body = parseBody(
      oauthCallbackBodySchema.safeParse(await c.req.json()),
      "OAuth callback payload",
    );
    const result = await identity.exchangeOAuthCallback(body);
    const userId = userIdFromAccessToken(result.accessToken);
    if (!userId) {
      throw new ServiceUnavailableError(
        "Identity provider access token omitted the subject — cannot create a session",
      );
    }
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId") ?? "");
    if (!orgId) {
      throw new ServiceUnavailableError("Cannot resolve the organization for the OAuth session");
    }
    await appendSessionCookie(c, {
      orgId,
      userId,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresIn: result.expiresIn,
    });
    return ok(c, {
      email: result.email ?? null,
      displayName: result.displayName ?? null,
    });
  });
}
