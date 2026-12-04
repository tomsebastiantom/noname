import { isPlatformRole, type PlatformRole } from "../permissions";

export function zitadelProjectRolesClaimKey(projectId: string): string {
  return `urn:zitadel:iam:org:project:${projectId}:roles`;
}

function rawRoleKeysFromClaim(claim: unknown): string[] {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) return [];
  return Object.keys(claim as Record<string, unknown>);
}

function roleKeysFromClaim(claim: unknown): PlatformRole[] {
  const roles: PlatformRole[] = [];
  for (const key of rawRoleKeysFromClaim(claim)) {
    if (isPlatformRole(key)) roles.push(key);
  }
  return roles;
}

function projectRolesClaimKeys(payload: Record<string, unknown>, projectId?: string): string[] {
  if (projectId) return [zitadelProjectRolesClaimKey(projectId)];
  return Object.keys(payload).filter(
    (key) => key.startsWith("urn:zitadel:iam:org:project:") && key.endsWith(":roles"),
  );
}

/**
 * Every role key carried by the trusted project-role claims, platform or vertical.
 *
 * `rolesFromTokenPayload` keeps only `PLATFORM_ROLES`; a vertical's role keys (`commerce:viewer`)
 * are not platform roles and must still be visible to the manifest seed, so `@noname/auth`'s
 * vertical-permission expansion reads the raw keys through this function. Trust rules are identical
 * to `rolesFromTokenPayload`: only project-scoped claim keys, never the cross-project aggregate.
 */
export function roleKeysFromTokenPayload(
  payload: Record<string, unknown>,
  options?: RoleLookupOptions,
): string[] {
  const found = new Set<string>();
  const claimKeys = projectRolesClaimKeys(payload, options?.projectId);
  for (const claimKey of claimKeys) {
    for (const key of rawRoleKeysFromClaim(payload[claimKey])) found.add(key);
  }
  if (found.size === 0 && options?.projectId && options.allowProjectIdFallback === true) {
    for (const claimKey of projectRolesClaimKeys(payload)) {
      for (const key of rawRoleKeysFromClaim(payload[claimKey])) found.add(key);
    }
  }
  return [...found];
}

export interface RoleLookupOptions {
  projectId?: string;
  /**
   * Opt-in ONLY, and never in a deployed environment.
   *
   * When the configured `ZITADEL_PROJECT_ID` yields no roles, this makes the
   * lookup scan EVERY `urn:zitadel:iam:org:project:*:roles` claim in the token.
   * Role *names* are not namespaced per project, so a role called `admin` in an
   * unrelated project then reads as the platform `admin`. It exists solely to
   * survive a stale local `ZITADEL_PROJECT_ID` during development.
   */
  allowProjectIdFallback?: boolean;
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

/** Parse platform role keys from a ZITADEL JWT or userinfo payload. */
export function rolesFromTokenPayload(
  payload: Record<string, unknown>,
  options?: RoleLookupOptions,
): PlatformRole[] {
  const found = new Set<PlatformRole>();

  const claimKeys = projectRolesClaimKeys(payload, options?.projectId);
  for (const claimKey of claimKeys) {
    for (const role of roleKeysFromClaim(payload[claimKey])) {
      found.add(role);
    }
  }

  // Local-dev only, and off unless explicitly enabled — see RoleLookupOptions.
  if (found.size === 0 && options?.projectId && options.allowProjectIdFallback === true) {
    for (const claimKey of projectRolesClaimKeys(payload)) {
      for (const role of roleKeysFromClaim(payload[claimKey])) {
        found.add(role);
      }
    }
  }

  // NOTE: `urn:zitadel:iam:org:projects:roles` is deliberately NOT accepted.
  // It aggregates role *names* across every project the token can see, so a role
  // called `admin` in an unrelated project would be read as the platform `admin`.
  // Only project-scoped claim keys (above) are trusted.

  return [...found];
}
