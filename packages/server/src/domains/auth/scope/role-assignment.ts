import {
  canAssignRole,
  hasPermission,
  isPlatformRole,
  isVerticalRole,
  PERMISSIONS,
  type PermissionKey,
  type PlatformRole,
  type StaffRole,
  verticalRoleOwner,
} from "@noname/auth";

/**
 * Who may hand out which role and, since L57, who may act on which person.
 *
 * Both are pure so the rule is testable without a token: a platform role follows the platform rule; a vertical's role
 * — a name its manifest declared (VER-03) — is granted by an admin and nobody else.
 *
 * Returns the refusal message, or null when the assignment is allowed. Declaration is still not a grant: the
 * permission the role carries is resolved per request.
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

/**
 * The access-manager cap on lifecycle actions (ADMIN-ACCESS-AND-USER-MANAGEMENT-UX §5.5): an access manager may
 * manage every staff member **except** a store admin.
 *
 * `roleAssignmentRefusal` already stops an access manager from *granting* admin; without this rule they could still
 * take an admin account over — reset its MFA or password, rename it, deactivate it — which is the same authority by
 * another route. Only `auth:manage` (the store-admin bundle) may act on an admin. The route's permission guard has
 * already established that the caller holds `scope:manage` or `auth:manage`.
 */
export function lifecycleTargetRefusal(
  actorPermissions: Iterable<PermissionKey>,
  targetRole: StaffRole | null,
): string | null {
  if (targetRole !== "admin") return null;
  if (hasPermission(actorPermissions, PERMISSIONS.AUTH_MANAGE)) return null;
  return "Only a store admin may perform account actions on a store admin";
}
