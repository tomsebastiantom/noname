import { PERMISSIONS } from "@noname/auth";
import type { Context } from "hono";
import { requirePermission } from "../../../../kernel/auth/http/guards";
import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import type { AuthorizationService, IdentityService } from "../../ports";

/**
 * Route deps, one per service (SRV-ID-05).
 *
 * Each registrar declares the service it actually calls: the login/config/account/MFA/IdP/team routes take the
 * identity service, the `/scope` routes take the authorization service, and only `/session` takes both — because
 * that is the one response that answers "who you are" and "what you may do" together.
 */
export interface IdentityRouteDeps {
  identity: IdentityService;
  tenantSettings?: TenantSettingsService;
  /**
   * Records privileged token issuance. Tokens themselves are ZITADEL's; what is worth recording is that a token
   * carrying platform authority was minted, to whom, and when — never the token value.
   */
  audit?: (input: {
    orgId: string;
    action: string;
    actorId: string;
    subjectId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
}

export interface AuthorizationRouteDeps {
  authorization: AuthorizationService;
  tenantSettings?: TenantSettingsService;
}

export async function requireAuthManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  return requirePermission(c, PERMISSIONS.AUTH_MANAGE);
}

/** Access manager or store admin — tags, teams, capped user invite. */
export async function requireScopeOrAuthManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  const auth = await requirePermission(c, PERMISSIONS.SCOPE_MANAGE);
  if (!(auth instanceof Response)) return auth;
  return requireAuthManage(c);
}
