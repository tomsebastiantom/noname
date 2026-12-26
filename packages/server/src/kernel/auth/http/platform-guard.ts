import type { PermissionKey } from "@noname/auth";
import type { Context } from "hono";
import { getOrgId } from "../../../platform/org";
import { noteSwallowed } from "../../../platform/swallowed";
import { permissionsForOriginGrantRoles, resolveOriginRoleGrants } from "../role-grants";
import { listProjectAuthorizations } from "../zitadel/authorizations";
import { findZitadelUserById } from "../zitadel/users";
import { requireAuthenticatedUser } from "./guards";

export type PlatformOperator = {
  userId: string;
  roles: string[];
  permissions: PermissionKey[];
  /**
   * The operator's own email, resolved only when the caller asked (`withEmail`). Absent means "not
   * resolved" — not "has no email". Used by onboarding to refuse an invitee that is the operator.
   */
  email?: string | null;
};

/**
 * Best-effort operator email. The verified token's `email` claim is free; otherwise one ZITADEL user
 * read is made (only for routes that ask for it). A lookup failure returns `null` — callers treat the
 * value as advisory when it cannot be resolved.
 */
async function resolveOperatorEmail(
  platformOrg: string,
  userId: string,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const claim = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (claim) return claim;
  try {
    const identity = await findZitadelUserById(platformOrg, userId);
    const email = identity?.email?.trim().toLowerCase();
    return email || null;
  } catch (cause) {
    noteSwallowed("auth.platform-operator-email", cause);
    return null;
  }
}

/**
 * Verify the caller is a ZITADEL service account in the platform org with the `platform_operator` role.
 *
 * ZITADEL does not emit machine-user project roles in the access token, so the role is resolved server-side
 * from the authorization list (filtered to the platform project). The token proves the identity; ZITADEL proves
 * the role.
 */
export async function requirePlatformOperator(
  c: Context,
  options: { withEmail?: boolean } = {},
): Promise<PlatformOperator | Response> {
  const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
  if (!platformOrg) {
    return c.json({ error: "Platform operator is not configured" }, 503);
  }
  if (getOrgId(c) !== platformOrg) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const platformProject = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
  if (!platformProject) {
    return c.json({ error: "Platform project is not configured" }, 503);
  }

  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return auth;

  const userId = typeof auth.payload.sub === "string" ? auth.payload.sub.trim() : "";
  if (!userId) return c.json({ error: "Forbidden" }, 403);

  // The same origin-authoritative grant resolver the schema projection and guards use (D-004):
  // one read keyed by acting org, subject and project, one 30-second cache.
  let roles: string[];
  try {
    roles = await resolveOriginRoleGrants(
      { listProjectAuthorizations },
      { orgId: platformOrg, projectId: platformProject, subjectId: userId },
    );
  } catch (cause) {
    // A resolver outage is a denial, not a 500: same fail-closed posture as guards/schema.
    noteSwallowed("auth.platform-operator-lookup", cause);
    return c.json({ error: "Forbidden" }, 403);
  }

  if (!roles.includes("platform_operator")) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const email = options.withEmail
    ? await resolveOperatorEmail(platformOrg, userId, auth.payload)
    : undefined;
  return {
    userId,
    roles,
    permissions: permissionsForOriginGrantRoles(roles).permissions,
    ...(email !== undefined ? { email } : {}),
  };
}
