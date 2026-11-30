import { orgIdFromTokenPayload } from "../jwt/claims";
import { type RoleLookupOptions, rolesFromTokenPayload } from "../jwt/roles";
import {
  expandPermissions,
  type PermissionKey,
  type PlatformRole,
  primaryRoleFromKeys,
} from "../permissions";
import { rolesFromUserinfo } from "./userinfo";

/** Role/permission resolution options shared by every entry point below. */
export type AuthContextOptions = RoleLookupOptions & { issuer?: string };

export function rolesFromJwt(
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): PlatformRole[] {
  return rolesFromTokenPayload(payload, options);
}

export function permissionsFromJwt(
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): PermissionKey[] {
  return expandPermissions(rolesFromJwt(payload, options));
}

/** @deprecated Use `staffUiRoleFromJwt` — legacy two-role admin|editor helper for old UI. */
export function teamRoleFromJwt(
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): "admin" | "editor" | null {
  return staffUiRoleFromJwt(payload, options);
}

/** Highest legacy staff UI role when only admin vs editor mattered. */
export function staffUiRoleFromJwt(
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): "admin" | "editor" | null {
  const roles = rolesFromJwt(payload, options);
  if (roles.includes("admin")) return "admin";
  if (roles.includes("editor")) return "editor";
  return null;
}

/** Resolve roles from a verified JWT payload, falling back to OIDC userinfo. */
export async function resolveRolesFromTokenPayload(
  accessToken: string,
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): Promise<PlatformRole[]> {
  let roles = rolesFromJwt(payload, options);
  if (roles.length === 0 && options?.issuer) {
    roles = await rolesFromUserinfo(accessToken, options.issuer, options.projectId);
  }
  return roles;
}

/** Org/user identity + roles from a verified JWT payload. */
export async function resolveIdentityFromTokenPayload(
  accessToken: string,
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): Promise<{
  orgId: string;
  userId: string;
  roles: PlatformRole[];
  role: PlatformRole;
}> {
  const roles = await resolveRolesFromTokenPayload(accessToken, payload, options);
  return {
    orgId: orgIdFromTokenPayload(payload),
    userId: typeof payload.sub === "string" ? payload.sub : "",
    roles,
    role: primaryRoleFromKeys(roles),
  };
}

/**
 * Roles and permissions from a payload that has already been signature-verified.
 *
 * This is the only resolver: there used to be a sibling that decoded the token itself, which invited exactly the
 * unverified-decode path a permission check must never take.
 */
export async function resolveAuthContextFromVerifiedPayload(
  accessToken: string,
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): Promise<{ roles: PlatformRole[]; permissions: PermissionKey[] }> {
  const roles = await resolveRolesFromTokenPayload(accessToken, payload, options);
  return { roles, permissions: expandPermissions(roles) };
}
