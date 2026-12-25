/**
 * Tenant project-role vocabulary — the single source of truth for which ZITADEL project roles a tenant
 * project grant must carry (RFC-FIRST-ADMIN-INVITATION-AND-TENANT-ROLE-GRANTS D3, §7.1).
 *
 * A tenant org's users can only hold project roles that are part of the tenant's project grant; ZITADEL
 * rejects any other role with `Errors.Project.Role.NotFound`. The catalog is therefore:
 *
 *   `PLATFORM_ROLES` keys (platform roles a tenant user may hold)
 *   ∪ every declared vertical role key (`ALL_VERTICAL_MANIFESTS[].roles`)
 *   ∪ the tenant service role `eval_reader`.
 *
 * Platform-only roles (`platform_operator`, `eval_operator`) stay on the platform project and never enter a
 * tenant grant.
 *
 * **Why a helper and not a constant.** `@noname/verticals` depends on `@noname/auth`, so auth cannot import
 * the vertical manifests without creating a package cycle. This module owns the vocabulary and the pure
 * merge; each consumer that already depends on `@noname/verticals` composes it with
 * `ALL_VERTICAL_MANIFESTS` in one call:
 *
 * ```ts
 * tenantProjectRoleKeys(ALL_VERTICAL_MANIFESTS.flatMap((m) => Object.keys(m.roles)))
 * ```
 *
 * That keeps one definition of the rule (which keys are tenant-grantable) while the vertical manifests stay
 * the one definition of the vertical keys — no hand-maintained role list in the server or in
 * `scripts/init/zitadel-oidc.ts`.
 */

import { PLATFORM_ROLES } from "./permissions";

/**
 * Platform service-account roles that stay on the platform project and are never part of a tenant grant.
 * A tenant's eval runner gets `eval_reader` instead.
 */
export const PLATFORM_ONLY_PROJECT_ROLE_KEYS = ["platform_operator", "eval_operator"] as const;

/** Service-account project roles a tenant project grant carries. */
export const TENANT_SERVICE_ROLE_KEYS = ["eval_reader"] as const;

/**
 * Project roles the first tenant admin receives, besides the ZITADEL org role `ORG_OWNER`.
 *
 * Mirrors `DEMO_ADMIN_ROLE_KEYS` (the demo org admin's grant): `admin` carries the tenant permissions and
 * the default vertical operator bundle carries that vertical's commands. A future vertical adds its default
 * operator bundle here (RFC §7.3). `ORG_OWNER` is never mapped to app permissions.
 */
export const FIRST_ADMIN_ROLE_KEYS = ["admin", "commerce:operator"] as const;

const PLATFORM_ONLY = new Set<string>(PLATFORM_ONLY_PROJECT_ROLE_KEYS);

/**
 * The tenant project-role catalog for a set of declared vertical role keys.
 *
 * Pure, deterministic and deduplicated: platform roles in `PLATFORM_ROLES` order, then the vertical keys in
 * caller order, then the tenant service roles. Platform-only roles are excluded even if a caller passes one,
 * so a manifest mistake cannot leak a platform role into every tenant grant.
 */
export function tenantProjectRoleKeys(verticalRoleKeys: Iterable<string>): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const key of [...PLATFORM_ROLES, ...verticalRoleKeys, ...TENANT_SERVICE_ROLE_KEYS]) {
    if (PLATFORM_ONLY.has(key) || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/** The ZITADEL project-role create payload fields derived from a role key. */
export type TenantProjectRoleSpec = {
  roleKey: string;
  displayName: string;
  group: string;
};

/**
 * The one display-name/group derivation for creating project roles — used by both
 * `scripts/init/zitadel-oidc.ts` and `ensureProjectGrant` so the two ensure paths cannot label the same
 * role differently (review P3-2).
 *
 * The key is the authority; labels are cosmetic (existing ZITADEL roles keep the labels they already have).
 * The group is the vertical prefix title-cased (`commerce:viewer` → `Commerce`, a future `loyalty:viewer`
 * → `Loyalty`), so a new vertical does not fall into `Team`; platform roles stay `Team`, `customer` is
 * `Shopper` and `eval_reader` is `Service`.
 */
export function tenantProjectRoleSpec(roleKey: string): TenantProjectRoleSpec {
  const prefix = roleKey.includes(":") ? roleKey.slice(0, roleKey.indexOf(":")) : "";
  const label = roleKey.replace(/[:_]/g, " ");
  const displayName = label.charAt(0).toUpperCase() + label.slice(1);
  let group = "Team";
  if (prefix) group = prefix.charAt(0).toUpperCase() + prefix.slice(1);
  else if (roleKey === "customer") group = "Shopper";
  else if (roleKey === "eval_reader") group = "Service";
  return { roleKey, displayName, group };
}
