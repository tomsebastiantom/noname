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
  isVerticalRole,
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

/**
 * The **declared** vertical role keys a verified payload carries (D-001c).
 *
 * A ZITADEL vertical grant arrives as a project-role key (`commerce:operator`) that is not a
 * `PlatformRole`, which is why `rolesFromJwt` drops it. Permission resolution never needs this list —
 * `verticalPermissionsFromJwt` goes straight from keys to the manifest seed — but a *carrier* such as
 * the edge identity assertion does: it must hand the origin the role keys the origin projects, not a
 * permission set the edge is not allowed to compute.
 *
 * Filtered by registration, never by shape: a key is carried only when a registered vertical
 * manifest declares that role. A typo, a stale grant or a key from a project whose vertical is not
 * deployed here is ignored at the boundary, so the assertion cannot introduce vocabulary the
 * deployment does not know. Registration is per process (`registerVerticalManifest`), so a consumer
 * that asserts these keys must register the verticals it serves; until then this returns `[]`, the
 * same "no declared role" answer as a payload that carries none.
 *
 * Trust rules are `roleKeysFromTokenPayload`'s: only project-scoped claim keys from the *verified*
 * payload, never the cross-project aggregate and never a request header or body.
 */
export function verticalRoleKeysFromJwt(
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): string[] {
  return roleKeysFromTokenPayload(payload, options).filter(isVerticalRole);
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

/**
 * Org/user identity + roles from a verified JWT payload.
 *
 * `roles` stays `PlatformRole[]` for kernel consumers, which must keep describing staff roles only.
 * `verticalRoles` is the separate field a *carrier* reads (D-001c): the declared vertical role keys
 * the token was granted, so the edge assertion can hand the origin the same keys the token path
 * would have projected a schema from. They are returned side by side rather than merged, for the
 * same reason `resolveAuthContextFromVerifiedPayload` returns `verticalPermissions` separately.
 */
export async function resolveIdentityFromTokenPayload(
  accessToken: string,
  payload: Record<string, unknown>,
  options?: AuthContextOptions,
): Promise<{
  orgId: string;
  userId: string;
  roles: PlatformRole[];
  role: PlatformRole;
  verticalRoles: string[];
}> {
  const roles = await resolveRolesFromTokenPayload(accessToken, payload, options);
  return {
    orgId: orgIdFromTokenPayload(payload),
    userId: typeof payload.sub === "string" ? payload.sub : "",
    roles,
    role: primaryRoleFromKeys(roles),
    verticalRoles: verticalRoleKeysFromJwt(payload, options),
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
