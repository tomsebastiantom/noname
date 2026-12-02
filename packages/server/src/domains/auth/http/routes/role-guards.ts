import {
  canAssignRole,
  expandPermissionsFromKeys,
  isPlatformRole,
  type PlatformRole,
  primaryTeamRole,
  resolveRolesFromTokenPayload,
} from "@noname/auth";
import type { Context } from "hono";
import { requireAuthenticatedUser } from "../../../../kernel/auth/http/guards";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { zitadelIssuer } from "../../../../platform/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../../../platform/zitadel-project-id";

export async function assignerPlatformRoles(c: Context): Promise<PlatformRole[]> {
  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return [];

  const payload = await resolveRolesFromTokenPayload(auth.userToken, auth.payload, {
    projectId: zitadelProjectIdOrNull() ?? undefined,
    issuer: zitadelIssuer(),
  });
  return payload.filter(isPlatformRole);
}

export async function assertCanAssignRole(c: Context, targetRole: string): Promise<void> {
  const assignerRoles = await assignerPlatformRoles(c);
  if (!canAssignRole(assignerRoles, targetRole)) {
    throw new ValidationError("role", "Cannot assign this role");
  }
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
