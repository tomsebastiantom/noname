# L97 — org-bound role grants and origin service-role resolution

**Date:** 2026-12-25
**Findings:** D-005 (P1, cross-tenant role assertion), D-004 (service roles never cross the edge assertion)
**Implementation:** `lane/L97-authz` commit `6651aba1`; ledger `docs/progress/L97.md`

## Decision

1. **A role grant is `(roleKey, grantOrgId)`, not a role name.** ZITADEL emits a project-role claim as
   `{ <roleKey>: { <grantOrgId>: <orgName> } }`. `@noname/auth` now parses that map into
   `ZitadelRoleGrant { roleKey, grantOrgIds }` (`roleGrantsFromClaim` / `roleGrantsFromTokenPayload`) and exposes
   one filter (`roleKeysGrantedInOrg`) that keeps only grants whose org map contains the acting org. A missing
   acting org keeps nothing; malformed/non-map entries and empty org maps prove no grant and are dropped. The
   cross-project aggregate claim remains refused.
2. **The acting org is the filter key at both boundaries.** The edge resolves the request org from host/path
   (unchanged, so shared storefront/multi-domain flows keep working) and filters grants to it before minting the
   assertion. A private route or any write whose acting org differs from the token home and has no assertable
   grant there fails closed with 403; a public read stays anonymous-capable. The origin filters token claims to
   the acting org and requires an assertion's `org` to equal the route's org.
3. **Platform-org grants are ordinary org-scoped grants.** They are accepted only when the acting org is the
   platform org; platform requests read the platform project (`projectIdForActingOrg`), tenant requests the
   tenant project.
4. **The origin is the only authority for service grants (D-004).** `resolveOriginRoleGrants` in
   `packages/server/src/kernel/auth/role-grants.ts` reads ZITADEL project authorizations keyed
   `(acting org, subject, project)` through `ProjectAuthorizationsPort` and the existing `cachedProjectRoles`
   (30 s TTL, failures not cached). Schema permissions, HTTP guards and the platform guard all use it. It expands
   **service + vertical** roles; only the platform-org projection also unions staff roles, preserving prior
   behaviour. Lookups run for role-less subjects (and the platform org); role-bearing humans keep using their
   verified token claims. A failed lookup leaves the grant family empty.
5. **The edge never asserts service keys.** Edge assertion roles are the platform + declared vertical keys
   granted in the acting org. Asserted service keys are ignored by the origin until the resolver confirms a
   role. The assertion wire shape is unchanged (`roles: string[]`); its semantics are now org-filtered.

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

## Shape changes to note for callers

- `@noname/auth`: `resolveIdentityFromTokenPayload` returns `{ orgId, userId, roleGrants }` (no `role`/`roles`/
  `verticalRoles`); new exports `RoleClaimOptions`, `ZitadelRoleGrant`, `roleGrantsFromClaim`,
  `roleGrantsFromTokenPayload`, `roleKeysGrantedInOrg`, `roleGrantsFromUserinfo`; `rolesFromUserinfo` takes an
  options object.
- `@noname/workers`: `EdgeContext` is `{ orgId, userId, roleGrants }` (`orgId` is the token home, not the acting
  org); the proxy computes filtered roles for HMAC, edit-mode and the assertion.
- Server: `projectSessionAuthority` input gained `orgId`; `AgentRegistryService`'s `resolveCreatorPermissions`
  callback gained `orgId`; `permissionsForAssertedRoles` no longer expands service keys.
- No database, env or ZITADEL configuration change; the project-role cache stays process-local.

## Rollback

Revert commit `6651aba1` (and the ledger commit). There is no stored format, migration or IdP state to unwind;
old assertions still verify cryptographically, but if a rollback is partial, keep the edge and origin versions
matching because the origin now compares `asserted.org` with the route org and expects filtered edge roles.
