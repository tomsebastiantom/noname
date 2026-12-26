import { isPlatformRole, type PlatformRole } from "../permissions";

export function zitadelProjectRolesClaimKey(projectId: string): string {
  return `urn:zitadel:iam:org:project:${projectId}:roles`;
}

/**
 * One ZITADEL project-role grant: the role key and every organization it was granted in.
 *
 * ZITADEL emits a project-role claim as `{ <roleKey>: { <grantOrgId>: <orgName> } }`
 * (docs/2026-11-07/PLATFORM-OPERATOR-DESIGN.md). The inner map is keyed by organization id, not by a
 * literal `orgId` property: `{ admin: { "org-a": "Tenant A", "org-b": "Tenant B" } }` is one grant
 * map for two organizations. The *org keys* are the authority; the display values are ignored.
 */
export interface ZitadelRoleGrant {
  roleKey: string;
  grantOrgIds: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Parse one project-role claim map into grants.
 *
 * Fail closed on a malformed entry: a role whose value is not an org-keyed map (a string, an array,
 * null) proves no grant and is dropped rather than read as a role name. An empty org map proves no
 * grant either. Only non-empty organization ids are kept.
 */
export function roleGrantsFromClaim(claim: unknown): ZitadelRoleGrant[] {
  if (!isRecord(claim)) return [];
  const grants: ZitadelRoleGrant[] = [];
  for (const [roleKey, grantMap] of Object.entries(claim)) {
    if (!roleKey.trim() || !isRecord(grantMap)) continue;
    const grantOrgIds = Object.keys(grantMap).filter((orgId) => orgId.trim() !== "");
    if (grantOrgIds.length === 0) continue;
    grants.push({ roleKey, grantOrgIds });
  }
  return grants;
}

function projectRolesClaimKeys(payload: Record<string, unknown>, projectId?: string): string[] {
  const id = projectId?.trim();
  if (id) return [zitadelProjectRolesClaimKey(id)];
  // The project-less aggregate (`urn:zitadel:iam:org:project:roles`) aggregates role names
  // across projects; it is never a project-scoped claim and must not match the scan below.
  return Object.keys(payload).filter(
    (key) =>
      key !== "urn:zitadel:iam:org:project:roles" &&
      key.startsWith("urn:zitadel:iam:org:project:") &&
      key.endsWith(":roles"),
  );
}

/** Options for reading role grants out of a verified payload. */
export interface RoleClaimOptions {
  /** The configured ZITADEL project whose role claim is trusted. */
  projectId?: string;
  /**
   * Opt-in ONLY, and never in a deployed environment.
   *
   * When the configured `ZITADEL_PROJECT_ID` yields no role grants — or no project is configured at
   * all — this is the ONLY mode that scans EVERY `urn:zitadel:iam:org:project:*:roles` claim in the
   * token. Without it, an absent/unmatched project yields no grants (not a wildcard). Role *names*
   * are not namespaced per project, so a role called `admin` in an unrelated project then reads as
   * the platform `admin`. It exists solely to survive a stale local `ZITADEL_PROJECT_ID` during
   * development. The acting-org filter still applies to whatever is read.
   */
  allowProjectIdFallback?: boolean;
}

/** Options for turning grants into role keys for a request. */
export interface RoleLookupOptions extends RoleClaimOptions {
  /**
   * The organization the request acts for (resolved from host/path at the edge, or the tenant the
   * origin route resolved). A role is kept only when its grant map contains this org.
   *
   * Required so a permission-resolving caller cannot omit it: an empty value keeps no role (the
   * runtime filter still fails closed for an empty/blank org) rather than treating a missing org as
   * a wildcard. Platform-org grants are not special-cased here — they match only when this value is
   * the platform org itself.
   */
  actingOrgId: string;
}

/**
 * Does the verified payload carry a trusted project-role claim at all?
 *
 * Used to decide whether a role-less caller is a service account that needs a server-side grant
 * lookup, or a human whose role claims simply do not include the acting org (D-005). A malformed
 * non-empty claim counts as "carried" so the caller fails closed instead of turning a broken claim
 * into a ZITADEL authorization lookup. Empty `{}` and absent/null claims carry no role facts.
 */
export function tokenCarriesProjectRoleClaim(
  payload: Record<string, unknown>,
  options?: RoleClaimOptions,
): boolean {
  const carries = (value: unknown): boolean => {
    if (isRecord(value)) return Object.keys(value).length > 0;
    return value !== undefined && value !== null;
  };
  const projectId = options?.projectId?.trim();
  const configured = projectId ? projectRolesClaimKeys(payload, projectId) : [];
  if (configured.some((claimKey) => carries(payload[claimKey]))) return true;
  if (options?.allowProjectIdFallback === true) {
    for (const claimKey of projectRolesClaimKeys(payload)) {
      if (!configured.includes(claimKey) && carries(payload[claimKey])) return true;
    }
  }
  return false;
}

/**
 * Does the verified payload carry a project-role claim for **any** project?
 *
 * For decisions that must not trigger a live read for a role-bearing token (for example the userinfo
 * fallback): a claim for another project is still proof the subject is not a role-less service
 * account. This only detects claims; it expands no role and is not a wildcard for role resolution.
 */
export function tokenCarriesAnyProjectRoleClaim(payload: Record<string, unknown>): boolean {
  return tokenCarriesProjectRoleClaim(payload, { allowProjectIdFallback: true });
}

/**
 * Every role grant carried by the trusted project-role claims, keyed by role and grant org.
 *
 * Read from the *verified* payload only, and only from project-scoped claim keys — never the
 * cross-project aggregate (`urn:zitadel:iam:org:projects:roles`).
 */
export function roleGrantsFromTokenPayload(
  payload: Record<string, unknown>,
  options?: RoleClaimOptions,
): ZitadelRoleGrant[] {
  const byRole = new Map<string, Set<string>>();
  const add = (claimKey: string) => {
    for (const grant of roleGrantsFromClaim(payload[claimKey])) {
      const orgs = byRole.get(grant.roleKey) ?? new Set<string>();
      for (const orgId of grant.grantOrgIds) orgs.add(orgId);
      byRole.set(grant.roleKey, orgs);
    }
  };

  const projectId = options?.projectId?.trim();
  if (projectId) {
    for (const claimKey of projectRolesClaimKeys(payload, projectId)) add(claimKey);
  }

  // Local-dev only, and off unless explicitly enabled — see RoleClaimOptions. Without a configured
  // project this is the only path that reads any claim: `projectId: undefined` is not a wildcard.
  if (byRole.size === 0 && options?.allowProjectIdFallback === true) {
    for (const claimKey of projectRolesClaimKeys(payload)) add(claimKey);
  }

  return [...byRole].map(([roleKey, orgs]) => ({ roleKey, grantOrgIds: [...orgs] }));
}

/**
 * Role keys whose grant map contains the acting org.
 *
 * This is the one place the acting-org filter is applied to grants. The edge uses it before
 * minting an assertion; the origin uses it for token claims.
 */
export function roleKeysGrantedInOrg(
  grants: readonly ZitadelRoleGrant[],
  actingOrgId: string | undefined,
): string[] {
  const org = actingOrgId?.trim();
  if (!org) return [];
  const found = new Set<string>();
  for (const grant of grants) {
    if (grant.grantOrgIds.includes(org)) found.add(grant.roleKey);
  }
  return [...found];
}

/**
 * Every role key carried by the trusted project-role claims and granted in the acting org.
 *
 * `rolesFromTokenPayload` keeps only `PLATFORM_ROLES`; a vertical's role keys (`commerce:viewer`)
 * are not platform roles and must still be visible to the manifest seed, so `@noname/auth`'s
 * vertical-permission expansion reads the raw keys through this function.
 */
export function roleKeysFromTokenPayload(
  payload: Record<string, unknown>,
  options: RoleLookupOptions,
): string[] {
  return roleKeysGrantedInOrg(roleGrantsFromTokenPayload(payload, options), options.actingOrgId);
}

/**
 * Single policy for the fallback flag, so every runtime agrees.
 * `NODE_ENV=production` always wins: a stray env var cannot enable it there.
 */
export function allowProjectIdFallbackFromEnv(env: {
  ZITADEL_ALLOW_PROJECT_ID_FALLBACK?: string | undefined;
  NODE_ENV?: string | undefined;
}): boolean {
  if (env.NODE_ENV === "production") return false;
  return env.ZITADEL_ALLOW_PROJECT_ID_FALLBACK === "true";
}

/** Parse platform role keys from a ZITADEL JWT or userinfo payload for the acting org. */
export function rolesFromTokenPayload(
  payload: Record<string, unknown>,
  options: RoleLookupOptions,
): PlatformRole[] {
  return roleKeysFromTokenPayload(payload, options).filter(isPlatformRole);
}

// NOTE: `urn:zitadel:iam:org:projects:roles` is deliberately NOT accepted.
// It aggregates role *names* across every project the token can see, so a role
// called `admin` in an unrelated project would be read as the platform `admin`.
// Only project-scoped claim keys (above) are trusted.
