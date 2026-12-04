import { orgIdFromTokenPayload } from "../jwt/claims";
import {
  type RoleLookupOptions,
  roleKeysFromTokenPayload,
  rolesFromTokenPayload,
} from "../jwt/roles";
import {
  expandPermissions,
  type PermissionKey,
  type PlatformRole,
  primaryRoleFromKeys,
} from "../permissions";
import {
  type VerticalPermissionKey,
  verticalPermissionsForRoleKeys,
} from "../vertical-permissions";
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

/**
 * The vertical permissions a payload grants (VER-03 item 7).
 *
 * Vertical role keys (`commerce:viewer`) are not `PLATFORM_ROLES`, so `rolesFromJwt` filters them out
 * on purpose — the platform role helpers must keep describing staff roles only. This reads the raw
 * project-role claim keys and resolves them through the manifest seed instead, which is the only path
 * from a vertical role to a vertical permission.
 *
 * The OIDC userinfo fallback used by {@link resolveRolesFromTokenPayload} returns platform roles only;
 * a token that carries no project-role claim at all therefore contributes no vertical permissions. That
 * is the same "no roles in the token" case in which it contributes no platform permissions either.
 */
export function verticalPermissionsFromJwt(
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): VerticalPermissionKey[] {
  return verticalPermissionsForRoleKeys(roleKeysFromTokenPayload(payload, options));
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
 *
 * `permissions` stays the core vocabulary; `verticalPermissions` carries the keys a registered vertical
 * declared for the caller's role keys (VER-03 item 7). They are returned separately rather than merged
 * so a kernel-only consumer keeps a `PermissionKey[]` and only the guards that may see a vertical key
 * opt into it.
 */
export async function resolveAuthContextFromVerifiedPayload(
  accessToken: string,
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): Promise<{
  roles: PlatformRole[];
  permissions: PermissionKey[];
  verticalPermissions: VerticalPermissionKey[];
}> {
  const roles = await resolveRolesFromTokenPayload(accessToken, payload, options);
  return {
    roles,
    permissions: expandPermissions(roles),
    verticalPermissions: verticalPermissionsFromJwt(payload, options),
  };
}
