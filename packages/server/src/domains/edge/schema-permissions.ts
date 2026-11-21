import {
  allowProjectIdFallbackFromEnv,
  permissionsForServiceRoles,
  resolveAuthContextFromVerifiedPayload,
} from "@noname/auth";
import type { Context } from "hono";
import { listProjectAuthorizations } from "../auth/adapters/zitadel/authorizations";
import { zitadelIssuer } from "../auth/adapters/zitadel/issuer";
import { zitadelProjectIdOrNull } from "../auth/adapters/zitadel/project-id";
import { requireAuthenticatedUser } from "../auth/guards";

const NO_PERMISSIONS: ReadonlySet<string> = new Set<string>();

/**
 * Permissions for projecting a schema response (RFC decisions 1, 11, 13).
 *
 * Uses the same resolver as `GET /api/auth/:slug/session`, so the document a session receives and the permission set the
 * client believes it has cannot disagree. Anonymous callers get an empty set — the storefront still renders because core
 * components are public (decision 20).
 *
 * Platform callers are special: machine and human platform tokens carry no project roles in the JWT, so their roles are
 * resolved from ZITADEL against the platform project — the same lookup `requirePlatformOperator` performs. Without this
 * the operator's own console would be projected away.
 */
export async function resolveSchemaPermissions(
  c: Context,
  orgId: string,
): Promise<ReadonlySet<string>> {
  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return NO_PERMISSIONS;

  const platformOrg = process.env.PLATFORM_ORG_ID?.trim() || undefined;
  const platformProject = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim() || undefined;
  const isPlatformOrg = Boolean(platformOrg && platformOrg === orgId);
  const projectId = isPlatformOrg ? platformProject : (zitadelProjectIdOrNull() ?? undefined);

  const granted = new Set<string>();

  // Claims-based resolution: what a tenant user's JWT already carries. A platform machine token has no project roles in
  // the token, so this can legitimately come back empty — it must not abort the ZITADEL lookup below.
  try {
    const { permissions } = await resolveAuthContextFromVerifiedPayload(
      auth.userToken,
      auth.payload,
      {
        projectId,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      },
    );
    for (const permission of permissions) granted.add(permission);
  } catch (error) {
    console.warn("[edge] schema claims resolution failed", {
      orgId,
      userId: auth.userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // Platform tokens carry no roles in the JWT: resolve them from ZITADEL against the platform project, exactly like
  // `requirePlatformOperator`. Without this the operator's own console would be projected away.
  if (isPlatformOrg && platformOrg && platformProject) {
    // Prefer the verified token subject over the edge-forwarded header: the header is absent on public schema GETs,
    // while the payload is always the token we just verified.
    const subjectId =
      typeof auth.payload.sub === "string" && auth.payload.sub.trim()
        ? auth.payload.sub.trim()
        : auth.userId;
    try {
      const rows = await listProjectAuthorizations(platformOrg, platformProject);
      const roles = (rows.find((row) => row.user?.id === subjectId)?.roles ?? [])
        .map((role) => role.key?.trim())
        .filter((role): role is string => Boolean(role));
      for (const permission of permissionsForServiceRoles(roles)) granted.add(permission);
    } catch (error) {
      console.warn("[edge] schema platform role lookup failed", {
        orgId,
        userId: subjectId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return granted;
}
