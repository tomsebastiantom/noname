import {
  canAssignRole,
  isPlatformRole,
  isVerticalRole,
  type PlatformRole,
  verticalRoleOwner,
} from "@noname/auth";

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
