import {
  canAssignRole,
  expandPermissionsFromKeys,
  isPlatformRole,
  isVerticalRole,
  type PlatformRole,
  primaryTeamRole,
  resolveRolesFromTokenPayload,
  verticalRoleOwner,
} from "@noname/auth";
import type { Context } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { zitadelIssuer } from "../../../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../../kernel/runtime/zitadel-project-id";

export async function assignerPlatformRoles(c: Context): Promise<PlatformRole[]> {
  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return [];

  const payload = await resolveRolesFromTokenPayload(auth.userToken, auth.payload, {
    projectId: zitadelProjectIdOrNull() ?? undefined,
    issuer: zitadelIssuer(),
  });
  return payload.filter(isPlatformRole);
}

/**
 * Who may hand out which role. Pure, so the rule is testable without a token: a platform role follows the platform rule; a vertical's role — a name its manifest
 * declared (VER-03) — is granted by an admin and nobody else.
 *
 * Returns the refusal message, or null when the assignment is allowed. Declaration is still not a grant: the permission the role carries is resolved per request.
 */
export function roleAssignmentRefusal(
  assignerRoles: PlatformRole[],
  targetRole: string,
): string | null {
  if (!isPlatformRole(targetRole)) {
    if (!isVerticalRole(targetRole)) {
      const owner = verticalRoleOwner(targetRole);
      return owner
        ? `Role '${targetRole}' belongs to vertical '${owner}' but that vertical is not registered`
        : "Cannot assign this role";
    }
    return assignerRoles.includes("admin") ? null : "Only an admin may assign a vertical role";
  }

  return canAssignRole(assignerRoles, targetRole) ? null : "Cannot assign this role";
}

export async function assertCanAssignRole(c: Context, targetRole: string): Promise<void> {
  const refusal = roleAssignmentRefusal(await assignerPlatformRoles(c), targetRole);
  if (refusal) throw new ValidationError("role", refusal);
}

export async function resolveAssignerPermissions(c: Context): Promise<PlatformRole[]> {
  return assignerPlatformRoles(c);
}

/** Primary staff role for user list display. */
export function displayRoleFromKeys(roleKeys: string[]): PlatformRole {
  const roles = roleKeys.filter(isPlatformRole);
  return primaryTeamRole(roles) ?? "editor";
}

export { expandPermissionsFromKeys };
