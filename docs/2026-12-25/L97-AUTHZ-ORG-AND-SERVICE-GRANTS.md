# L97 — org-bound role grants and origin service-role resolution

**Date:** 2026-12-25
**Findings:** D-005 (P1, cross-tenant role assertion), D-004 (service roles never cross the edge assertion)
**Implementation:** `lane/L97-authz` commits `6651aba1` + review fixes `ceedabc2` + delta fixes `69693d45`; ledger
`docs/progress/L97.md`

## Decision

1. **A role grant is `(roleKey, grantOrgId)`, not a role name.** ZITADEL emits a project-role claim as
   `{ <roleKey>: { <grantOrgId>: <orgName> } }`. `@noname/auth` now parses that map into
   `ZitadelRoleGrant { roleKey, grantOrgIds }` (`roleGrantsFromClaim` / `roleGrantsFromTokenPayload`) and exposes
   one filter (`roleKeysGrantedInOrg`) that keeps only grants whose org map contains the acting org. The
   permission-resolving API requires `actingOrgId` at compile time; an empty/blank value keeps nothing.
   Malformed/non-map entries and empty org maps prove no grant and are dropped. The cross-project aggregate
   claim remains refused. An unconfigured project is not a wildcard: with `projectId` absent/blank no claim is
   read unless `allowProjectIdFallback: true` is explicit, and the project-less aggregate
   `urn:zitadel:iam:org:project:roles` is excluded from that scan too.
2. **The acting org is the filter key at both boundaries.** The edge resolves the request org from host/path
   (unchanged, so shared storefront/multi-domain flows keep working) and filters grants to it before minting the
   assertion. A **private (non-public)** request whose known token home differs from the acting org and has no
   assertable grant there fails closed with 403. Public lanes — including optional-auth writes such as
   `commerce.checkout` — are never refused at the edge; the origin is their authority and the role filter still
   applies. A token with no provable home (some service/agent tokens omit the org claim) is not cross-org:
   its grants are still filtered and the origin's resolver decides. The edge derives a missing home from the
   org-keyed role map when one is present. The origin filters token claims to the acting org and requires an
   assertion's `org` to equal the route's org.
3. **Platform-org grants are ordinary org-scoped grants.** They are accepted only when the acting org is the
   platform org; platform requests read the platform project (`projectIdForActingOrg`), tenant requests the
   tenant project. If the platform org is configured without `ZITADEL_PLATFORM_PROJECT_ID`, the project is
   undefined and callers fail closed — there is no tenant-project fallback.
4. **The origin is the only authority for service grants (D-004).** `resolveOriginRoleGrants` in
   `packages/server/src/kernel/auth/role-grants.ts` reads ZITADEL project authorizations keyed
   `(acting org, subject, project)` through `ProjectAuthorizationsPort` and the existing `cachedProjectRoles`
   (30 s TTL, failures not cached). Schema permissions, HTTP guards and the platform guard all use it. It expands
   **service + vertical** roles; only the platform-org projection also unions staff roles, preserving prior
   behaviour. Lookups run only when the token carries **no project-role claim at all** (or for the platform
   org); a human whose org-A role claim was filtered out for org B does not trigger a live ZITADEL read, and
   the userinfo fallback likewise runs only for a token with no role claim. `capabilities/invoke.ts` (membership
   and the live revocation read) also goes through this resolver. A failed lookup leaves the grant family empty;
   the platform guard answers 403, not 500.
5. **The edge never asserts service keys.** Edge assertion roles are the platform + declared vertical keys
   granted in the acting org. Asserted service keys are ignored by the origin until the resolver confirms a
   role. The assertion envelope is now **v2**; the origin accepts exactly v2 and rejects v1 (`bad_version`),
   because a v1 origin/edge pair can carry unfiltered roles. `roles: string[]` is unchanged.

## Precedent

- **Keycloak organization-scoped roles / service accounts:** roles are evaluated inside an organization
  context, and service-account role mappings are read server-side rather than trusted from the token.
- **Keystone project-scoped tokens:** a token is scoped to one project and roles are assigned per project;
  another project requires its own scoped token/grant.
- **GitHub App installation tokens:** the token carries installation identity while permissions are resolved
  server-side against the installation.
- **ZITADEL:** the project-role claim is already org-keyed; the defect was reading only its outer keys.

## Alternatives rejected

- Pinning the request org to the token home (breaks shared storefronts/multi-domain access).
- Trusting host/path while asserting or expanding unfiltered role names (the P1).
- Filtering only at the edge or only at the origin (the other boundary can still leak).
- Splitting service-grant lookups between schema permissions and guards (two authorities/caches).
- Asserting service roles from the edge (would make the edge depend on ZITADEL grants and let stale grants
  cross the boundary).
- Re-querying ZITADEL for every role-bearing human (unnecessary round trips; verified claims stay the authority
  for staff/vertical roles).
- Accepting a v1 assertion (or documenting edge-first deployment while v1 stays accepted) — an old edge's
  unfiltered roles would still expand at the new origin. v2 + exact-version checking closes the skew, at the cost
  of a coordinated (not one-side rolling) deployment.
- Refusing public optional-auth writes at the edge when the token home differs — an anonymous guest succeeds on
  checkout while a signed-in customer gets 403. The origin is the authority on public lanes.
- Triggering the service-grant lookup whenever resolved permissions are empty — a cross-org human role claim
  would cause a live ZITADEL read for a request that has no grant here.

## Shape changes to note for callers

- `@noname/auth`: `resolveIdentityFromTokenPayload` returns `{ orgId, userId, roleGrants }` (no `role`/`roles`/
  `verticalRoles`); new exports `RoleClaimOptions`, `ZitadelRoleGrant`, `roleGrantsFromClaim`,
  `roleGrantsFromTokenPayload`, `roleKeysGrantedInOrg`, `roleGrantsFromUserinfo`, `tokenCarriesProjectRoleClaim`;
  `RoleLookupOptions.actingOrgId` is required and permission-resolving functions take the options argument
  non-optionally; `rolesFromUserinfo` takes a `RoleLookupOptions` object. `EDGE_ASSERTION_VERSION` is 2.
- `@noname/workers`: `EdgeContext` is `{ orgId, userId, roleGrants }` (`orgId` is the token home, not the acting
  org, derived from the role map when absent); the proxy computes filtered roles for HMAC, edit-mode and the
  assertion and mints v2.
- Server: `projectSessionAuthority` input gained `orgId`; `AgentRegistryService`'s `resolveCreatorPermissions`
  callback gained `orgId`; `permissionsForAssertedRoles` no longer expands service keys; role assignment/removal
  (`role-guards.ts`) resolves the caller's roles in the acting org. The compatibility aliases
  `grantProjectIdForOrg` and `permissionsForAssertedRolesWithVerticals` were deleted; callers use
  `projectIdForActingOrg` and `permissionsForAssertedRoles`. `capabilities/invoke.ts` uses the shared resolver.
- No database, env or ZITADEL configuration change; the project-role cache stays process-local. The accepted
  revocation window for project roles (including the platform guard and schema projection) is the existing
  30-second `cachedProjectRoles` TTL; failures are not cached.

## Rollback

Revert `6651aba1` and the review-fix commit (plus the ledger commits). There is no stored format, migration or
IdP state to unwind. The assertion version is exact-checked: a v2 edge and a v1 origin (or the reverse) fail
closed with `bad_version`, so a deploy or rollback of this change must move edge and origin together, not as a
one-side rolling update. The 30-second cache is process-local and self-expiring.
