import { isStaffRole, type PlatformRole, primaryTeamRole, type StaffRole } from "@noname/auth";
import { ServiceUnavailableError } from "../../errors/domain-error";
import { announceProjectRolesChanged, invalidateProjectRoles } from "../service-authorizations";
import { connectRequest } from "./management";

interface AuthorizationRole {
  key?: string;
}

export interface AuthorizationRow {
  id?: string;
  user?: { id?: string };
  project?: { id?: string };
  organization?: { id?: string };
  roles?: AuthorizationRole[];
}

interface ListAuthorizationsResult {
  authorizations?: AuthorizationRow[];
}

const AUTH_SERVICE = "/zitadel.authorization.v2.AuthorizationService";

export async function listProjectAuthorizations(
  orgId: string,
  projectId: string,
): Promise<AuthorizationRow[]> {
  // Paginate rather than trusting the first 1000 rows: a truncated list would make a role look absent and
  // silently weaken every downstream permission decision. There is no row ceiling; a provider that stops
  // advancing fails loudly rather than returning a partial authorization map.
  const rows: AuthorizationRow[] = [];
  let previousPage: string | null = null;
  for (let offset = 0; ; offset += 1000) {
    const body = await connectRequest<ListAuthorizationsResult>(
      orgId,
      `${AUTH_SERVICE}/ListAuthorizations`,
      {
        pagination: { limit: 1000, offset },
      },
    );
    const page = body.authorizations ?? [];
    rows.push(...page);
    if (page.length < 1000) break;
    const signature = JSON.stringify(page);
    if (signature === previousPage) {
      throw new ServiceUnavailableError(
        "ZITADEL authorization listing did not advance past its offset",
      );
    }
    previousPage = signature;
  }

  return rows.filter((row) => row.project?.id === projectId && row.organization?.id === orgId);
}

/** userId → primary staff role from ZITADEL project authorizations. */
export async function teamRoleAssignments(
  orgId: string,
  projectId: string,
): Promise<Map<string, StaffRole>> {
  const rows = await listProjectAuthorizations(orgId, projectId);
  const map = new Map<string, StaffRole>();

  for (const row of rows) {
    const userId = row.user?.id?.trim();
    if (!userId) continue;

    const roles: PlatformRole[] = [];
    for (const role of row.roles ?? []) {
      const key = role.key?.trim();
      if (key && isStaffRole(key)) {
        roles.push(key);
      }
    }
    const primary = primaryTeamRole(roles);
    if (primary && isStaffRole(primary)) {
      map.set(userId, primary);
    }
  }

  return map;
}

async function findAuthorizationId(
  orgId: string,
  projectId: string,
  userId: string,
): Promise<string | null> {
  const rows = await listProjectAuthorizations(orgId, projectId);
  const match = rows.find((row) => row.user?.id === userId);
  return match?.id?.trim() || null;
}

/** Create or update a user's staff role on the platform project. */
export async function upsertUserTeamRole(
  orgId: string,
  projectId: string,
  userId: string,
  role: string,
): Promise<void> {
  await upsertUserProjectRoles(orgId, projectId, userId, [role]);
}

/**
 * Set a user's project role keys.
 *
 * A grant is not always one key: a vertical's role (`commerce:viewer`, VER-03 item 7) is assigned
 * alongside the platform role and is what carries that vertical's permissions. ZITADEL replaces the
 * whole grant, so the caller passes the complete set — a partial set silently revokes the rest.
 */
export async function upsertUserProjectRoles(
  orgId: string,
  projectId: string,
  userId: string,
  roleKeys: readonly string[],
): Promise<void> {
  const authorizationId = await findAuthorizationId(orgId, projectId, userId);

  if (authorizationId) {
    await connectRequest(orgId, `${AUTH_SERVICE}/UpdateAuthorization`, {
      id: authorizationId,
      roleKeys: [...roleKeys],
    });
  } else {
    await connectRequest(orgId, `${AUTH_SERVICE}/CreateAuthorization`, {
      userId,
      projectId,
      organizationId: orgId,
      roleKeys: [...roleKeys],
    });
  }

  // Only after the provider accepted the write: a failed write left the cached authorization unchanged. The local
  // eviction is immediate; the announcement lets other replicas evict the same (org, project, user) entry, with the
  // 30s TTL as the backstop when Redis fan-out is unavailable or the role was changed outside this API.
  invalidateProjectRoles(orgId, projectId, userId);
  announceProjectRolesChanged(orgId, projectId, userId);
}
