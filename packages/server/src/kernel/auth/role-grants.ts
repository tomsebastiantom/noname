import {
  expandPermissionsFromKeys,
  type PermissionKey,
  permissionsForServiceRoles,
  type VerticalPermissionKey,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { ProjectAuthorizationsPort } from "./project-authorizations";
import { cachedProjectRoles } from "./service-authorizations";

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
  const platformOrg = env.PLATFORM_ORG_ID?.trim();
  const platformProject = env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
  if (orgId && platformOrg && orgId === platformOrg) {
    // No tenant fallback: platform roles live on the platform project, and looking them up on the
    // tenant project would silently find nothing (or an unrelated role). Undefined fails closed.
    return platformProject;
  }
  return tenantProjectId;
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
 * be a second authority for role names the origin just resolved. `includeStaff` exists only for the
 * platform-org projection, which historically also unions staff roles from the platform project.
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
