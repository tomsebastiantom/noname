import { userIdFromAccessToken } from "@noname/auth";
import type { Hono } from "hono";
import { ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { notFound, ok } from "../../../../kernel/http/respond";
import { parseBody } from "../../../../platform/parse-body";
import { resolveRouteOrgId } from "../../../../platform/site-id";
import type { IdentityRouteDeps } from "./deps";
import { loginBodySchema, mfaVerifyBodySchema } from "./schemas";
import { appendSessionCookie } from "../session-cookie";

/**
 * Only tokens that can act across tenants are worth an audit row. A tenant user's own session is not a control-plane
 * credential, and recording every login would drown the privileged ones.
 */
async function recordPlatformToken(
  deps: IdentityRouteDeps,
  orgId: string,
  result: { accessToken: string; expiresIn?: number },
): Promise<void> {
  if (!deps.audit) return;
  const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
  if (!platformOrg || orgId !== platformOrg) return;

  const { createHash } = await import("node:crypto");
  await deps.audit({
    orgId,
    action: "platform.token.issued",
    actorId: "auth",
    subjectId: "platform-token",
    metadata: {
      // A hash makes the row correlatable without ever storing the credential.
      tokenHash: createHash("sha256").update(result.accessToken).digest("hex").slice(0, 32),
      expiresIn: result.expiresIn ?? null,
    },
  });
}

function completedUserId(accessToken: string): string {
  const userId = userIdFromAccessToken(accessToken);
  if (!userId) {
    throw new ServiceUnavailableError(
      "Identity provider access token omitted the subject — cannot create a session",
    );
  }
  return userId;
}

export function registerAuthLoginRoutes(routes: Hono, deps: IdentityRouteDeps): void {
  const { identity, tenantSettings } = deps;

  routes.post("/:orgId/login", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const body = parseBody(loginBodySchema.safeParse(await c.req.json()), "login payload");

    const result = await identity.login({
      orgId,
      email: body.email,
      password: body.password,
      clientId: body.clientId,
      redirectUri: body.redirectUri,
      codeVerifier: body.codeVerifier,
    });

    if (result.mfaRequired) {
      return ok(c, {
        mfaRequired: true,
        sessionId: result.sessionId,
        sessionToken: result.sessionToken,
        authRequestId: result.authRequestId,
      });
    }

    if (!result.accessToken || !result.refreshToken || !result.expiresIn) {
      throw new ServiceUnavailableError("Sign-in did not produce a complete token pair");
    }

    const userId = completedUserId(result.accessToken);
    await appendSessionCookie(c, {
      orgId,
      userId,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      expiresIn: result.expiresIn,
    });
    await recordPlatformToken(deps, orgId, {
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
    });

    return ok(c, {
      email: result.email ?? null,
      displayName: result.displayName ?? null,
    });
  });

  routes.post("/:orgId/mfa/verify", async (c) => {
    const orgId = await resolveRouteOrgId(tenantSettings, c.req.param("orgId"));
    if (!orgId) return notFound(c);
    const body = parseBody(mfaVerifyBodySchema.safeParse(await c.req.json()), "MFA payload");

    const result = await identity.verifyMfa({ orgId, ...body });
    await appendSessionCookie(c, {
      orgId,
      userId: completedUserId(result.accessToken),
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
