import { PERMISSIONS } from "@noname/auth";
import type { Context } from "hono";
import { getOrgId } from "../../../../platform/org";
import { actingOrgDecision } from "../../../../platform/site-id";
import type { TenantSettingsService } from "../../../documents/ports";
import type { AuthService } from "../../ports";
import { requirePermission } from "../guards";

export interface AuthRouteDeps {
  service: AuthService;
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

export async function requireAuthManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  return requirePermission(c, PERMISSIONS.AUTH_MANAGE);
}

export async function requireScopeManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  return requirePermission(c, PERMISSIONS.SCOPE_MANAGE);
}

/** Access manager or store admin — tags, teams, capped user invite. */
export async function requireScopeOrAuthManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  const auth = await requirePermission(c, PERMISSIONS.SCOPE_MANAGE);
  if (!(auth instanceof Response)) return auth;
  return requireAuthManage(c);
}

/**
 * The acting-org join (SRV-ID-01).
 *
 * A permission key is platform-wide and the target org comes from the URL, so `requirePermission` alone lets a caller
 * with `auth:manage` in tenant A point tenant B's login at an IdP they control. Every `/:orgId/...` route in this
 * domain resolves its org through this function, which refuses a caller acting outside their own tenant unless they are
 * the platform operator.
 */
export function assertActingOrg(c: Context, targetOrgId: string): Response | null {
  const decision = actingOrgDecision({
    callerOrgId: getOrgId(c) ?? "",
    targetOrgId,
    platformOrgId: process.env.PLATFORM_ORG_ID,
  });
  if (decision === "allow") return null;

  // 404 rather than 403: the caller has no business knowing whether that tenant exists.
  return Response.json({ error: "Not found", code: "NOT_FOUND" }, { status: 404 });
}
