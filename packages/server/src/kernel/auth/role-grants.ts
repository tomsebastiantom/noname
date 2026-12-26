import {
  expandPermissionsFromKeys,
  type PermissionKey,
  permissionsForServiceRoles,
  tokenCarriesProjectRoleClaim,
  type VerticalPermissionKey,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { ProjectAuthorizationsPort } from "./project-authorizations";
import { cachedProjectRoles } from "./service-authorizations";

/**
 * Is this request acting for the configured platform organization?
 *
 * The platform org is one configured identity (`PLATFORM_ORG_ID`); this is the single predicate used by
 * the project rule, the guards and the schema projection so they cannot disagree about which org is
 * platform.
 */
export function isPlatformOrg(
  orgId: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const platformOrg = env.PLATFORM_ORG_ID?.trim();
  return Boolean(platformOrg && orgId === platformOrg);
}

/**
 * The acting org's ZITADEL project: the platform project when acting for the platform org, the
 * tenant project otherwise. One rule, used by the claim reader and the server-side grant reader so
 * they cannot disagree about which project a role belongs to.
 */
export function projectIdForActingOrg(
  orgId: string | undefined,
  tenantProjectId: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const platformProject = env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
  if (orgId && isPlatformOrg(orgId, env)) {
    // No tenant fallback: platform roles live on the platform project, and looking them up on the
    // tenant project would silently find nothing (or an unrelated role). Undefined fails closed.
    return platformProject;
  }
  return tenantProjectId;
}

/**
 * Does the verified payload carry a project-role claim for **any** project?
 *
 * The role-less trigger for the origin service-grant lookup must not be scoped to the configured
 * project: a human whose only claim is another project's grant (a platform grant on a tenant request)
 * is not a service account, and triggering a live read for it would contradict the D-005/L97 rule
 * that a cross-org token causes no ZITADEL lookup. The flag only widens *detection* to every project
 * claim; it expands no role.
 */
export function tokenCarriesAnyProjectRoleClaim(payload: Record<string, unknown>): boolean {
  return tokenCarriesProjectRoleClaim(payload, { allowProjectIdFallback: true });
}

export interface OriginRoleGrantQuery {
  orgId: string;
  projectId: string;
  subjectId: string;
}

/**
 * The origin-authoritative service-grant resolver (D-004).
 *
 * A ZITADEL service account carries no project roles in its access token, so the origin reads its
 * authorizations server-side. The query is keyed by `(acting org, subject, project)` — the same key
 * the 30-second `cachedProjectRoles` cache uses — so the schema projection and the HTTP guards share
 * one read and one cache instead of each inventing its own lookup. A lookup failure throws; callers
 * catch it and leave the grant family empty (fail closed).
 */
export async function resolveOriginRoleGrants(
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">,
  query: OriginRoleGrantQuery,
): Promise<string[]> {
  return cachedProjectRoles(
    (orgId, projectId) => authorizations.listProjectAuthorizations(orgId, projectId),
    query.orgId,
    query.projectId,
    query.subjectId,
  );
}

export interface OriginGrantPermissions {
  permissions: PermissionKey[];
  verticalPermissions: VerticalPermissionKey[];
}

/**
 * Expand role keys resolved at the origin: **service** and **vertical** families.
 *
 * A service account's grant is not a staff token role; expanding the platform role table here would
 * be a second authority for role names the origin just resolved. `includeStaff` is opt-in and used
 * only by the capability live-revocation read, which needs a delegating human's full current role
 * set; guards, the platform guard and the schema projection expand service + vertical only.
 */
export function permissionsForOriginGrantRoles(
  roleKeys: Iterable<string>,
  options: { includeStaff?: boolean } = {},
): OriginGrantPermissions {
  const roles = [...new Set(roleKeys)];
  const staff = options.includeStaff ? expandPermissionsFromKeys(roles) : [];
  return {
    permissions: [...new Set<PermissionKey>([...staff, ...permissionsForServiceRoles(roles)])],
    verticalPermissions: [...new Set<VerticalPermissionKey>(verticalPermissionsForRoleKeys(roles))],
  };
}
