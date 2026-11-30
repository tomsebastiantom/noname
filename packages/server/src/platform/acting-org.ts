import type { Context } from "hono";
import { getOrgId } from "./org";
import { actingOrgDecision } from "./site-id";

/**
 * The acting-org join (SRV-ID-01).
 *
 * A permission key is platform-wide (`@noname/auth`: "same for every store") and the target org comes from a URL
 * segment, so a permission check alone lets a caller with the right key act on another tenant. Every authenticated
 * `/:orgId/...` handler resolves its org through this function, which refuses a caller acting outside their own tenant
 * unless they are the platform operator.
 *
 * Anonymous tenant-entry routes (login, registration, password reset, session, OAuth, MFA, the boot document) resolve a
 * tenant from the path *because the caller is not authenticated yet*; joining there would refuse every signup, so they
 * are deliberately not guarded.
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
