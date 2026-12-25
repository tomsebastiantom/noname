# Delta review — L93 Access workspace (Spec / DDD)

**Reviewed delta:** `295d19c5..73322fbc` on `lane/L93`, new tip `73322fbc`.
**Reviewer:** review-l93-spec (Spec/DDD axis), delegated by lead.
**Verdict:** **PASS** — all actionable findings from
[REVIEW-L93-SPEC.md](REVIEW-L93-SPEC.md) are closed; only non-blocking P3 residuals remain.

## Checks run

- Narrow Vitest batch (10 files): `AccessAdmin`, `users-admin`, `AdminShell`, `team-pager`,
  `admin-shell-parsed-props`, `account-catalogue`, catalog `capabilities.completeness`,
  `admin-registry-seed`, `admin-language-pack-seed`, server `admin-overview` — **94 passed / 0 failed**.
- `packages/server/src/domains/agent/http/routes/registry-routes.test.ts` — **9 passed / 0 failed**.
- Read-only source inspection of the shared route table and its four consumers (spec, client, seed,
  labels) plus the removed action references.
- No full `pnpm verify`, `pnpm -r build`, reset or live browser walk was run in this lane.

## Closed findings

- **P1 (fresh reset precondition) — closed in the agreed gate.**
  `docs/2026-12-25/ACCESS-UX-LANE-PLAN.md:49-50` now explicitly requires **fresh reset + seed** after
  merge and states why re-seeding alone is insufficient. The progress ledger carries the same note
  (`docs/progress/L93.md:44-47`).
- **P2 (seed/nav test gap) — closed.** The seed test now:
  - includes `/admin/settings/access`, both tab URLs and both legacy aliases in the required seeded paths
    (`packages/seeding/src/profiles/platform/admin-registry-seed.test.ts:175-179`);
  - asserts the `admin_access` panel exists, all five routes reference it, all five carry the empty
    `requiredPermissions` plus `auth:manage`/`scope:manage` as `requiredAnyPermissions`, and exactly one
    route is nav-enabled (`/admin/settings/access`)
    (`packages/seeding/src/profiles/platform/admin-registry-seed.test.ts:194-216`).
  This pins the one-Access-nav and legacy-alias contract at the seed level.
- **P3 (duplicated Access path literals) — closed for spec/client/seed.** One table now owns the five
  paths and the active-tab resolver:
  `packages/layout-defaults/src/routes.ts:44-58` (`ACCESS_ROUTE_PATHS`, `activeAccessTab`), exported
  through `packages/layout-defaults/src/index.ts:23-27`. Consumers: spec/cross-link
  (`specs.ts:502-504,520`), client tab resolver (`AccessAdmin.tsx:2,28`), route seeds
  (`admin-registry-seed-data.ts:480,490,501,512,523`). The component-local pathname map is gone.
- **P3 (child titles not from labels) — closed.** Child element titles now come from
  `accessAdminLabels.peopleTabLabel` / `teamsTabLabel` / `folderAccessTabLabel`
  (`packages/layout-defaults/src/specs.ts:521,536,551`); the Access page heading remains the single
  `Access` chrome from the parent element.
- **Dead client action — closed.** `listTeamUsers` is removed from the catalogue
  (`packages/catalog/src/admin-actions.ts`), the client action map (`packages/client/src/core/actions/team.ts`)
  and the pager test now starts from `reloadTeamUsersPage`. No client/spec references remain; the
  server-side identity read with that name is intentionally retained for agent hooks and the overview.

## Additional delta changes evaluated

- **Server `.access` rule references.** `admin-overview.ts:141` and
  `domains/agent/http/routes/registry.ts:110` moved from `ADMIN_ROUTE_PERMISSIONS.users` to `.access`.
  Both tables hold the identical `MANAGE_SCOPE_OR_AUTH` rule (`packages/auth/src/capabilities.ts:199-201`),
  so this is behaviour-preserving and removes reliance on the legacy route id.
- **Skip link, focus-trap tests, fr-CA copy.** Additive: `skipToContentLabel` in labels,
  catalogue schema and fr-CA; `#admin-main` target on the shell's `main`; Tab containment tests for the
  mobile nav and invite drawer. No authority or route change.
- **spec-driven-ui skill examples.** Updated from `listTeamUsers`/`admin_users` to
  `loadScopeAdmin`/`admin_access`; consistent with the removed action and new panel.
- **Skeleton/spec contract unchanged.** People and content-scope forms remain separate; write guards are
  still `useAdminRouteState("access")` + `AdminWriteScope`; no merged ZITADEL/content-scope write path.

## Remaining P3 residuals (non-blocking)

1. **Analysis of record still absent from the tree.** `docs/2026-12-25/ACCESS-UX-LANE-PLAN.md:4` and
   `docs/progress/L93.md:5` link `docs/2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md`, which is still not
   present on `lane/L93` (it is untracked in the main checkout). Commit it with the merge or repoint the
   plan to a committed decision record.
2. **Two remaining Access path literals.** `packages/server/src/composition/admin-overview.ts:368,415-416`
   and `packages/seeding/src/profiles/platform/index.ts:345-346` still hardcode the Access URLs instead of
   `ACCESS_ROUTE_PATHS`. The new table makes them trivial to centralize; no current behaviour is wrong.
3. **Ledger severity wording.** `docs/progress/L93.md:57-59` says round 1 had "no P0/P1" and calls the
   reset condition P2, while the signed round-1 Spec review recorded it as P1 (a release condition). The
   plan now carries the reset requirement, so the gate is closed; correct the ledger wording if the
   history must line up exactly.

Signed: **review-l93-spec**, Spec/DDD reviewer — 2026-12-25.
