# Final micro-delta review — L93 Access workspace (Spec / DDD)

**Reviewed delta:** `73322fbc..c93e8773` on `lane/L93`, new tip `c93e8773`.
**Reviewer:** review-l93-spec (Spec/DDD axis), delegated by lead.
**Verdict:** **PASS** — no new spec/DDD issue. The last hardcoded Access URLs are now sourced from
`ACCESS_ROUTE_PATHS`; no authority, route or write-boundary change.

## Checks run

- `packages/server/src/composition/admin-overview.test.ts` — **11 passed / 0 failed**.
- `pnpm --filter @noname/seeding typecheck` — **exit 0**.
- `pnpm --filter @noname/server typecheck` — **exit 0**.
- Read-only inspection of the full delta and search for remaining literal Access paths.
- No full `pnpm verify`, `pnpm -r build`, reset or live browser walk was run in this lane.

## Verified fixes

- **Server overview links.** `packages/server/src/composition/admin-overview.ts:19` imports
  `ACCESS_ROUTE_PATHS`; the team-MFA attention link (`:369`) and both team metrics
  (`:413-422`) now use `ACCESS_ROUTE_PATHS.people`. Values are identical to the removed literals, so
  the existing `/admin/settings/access` routing contract and overview tests are unchanged.
- **Seeding console URLs.** `packages/seeding/src/profiles/platform/index.ts:1` imports the table; the
  Access/Team console lines (`:345-346`) now use `ACCESS_ROUTE_PATHS.people` / `.teams`. Console output
  only — no seed data, route or permission change.
- `ACCESS_ROUTE_PATHS` already exists in `packages/layout-defaults/src/routes.ts:44-50` and is exported
  through the package barrel; both packages already carry the `@noname/layout-defaults` workspace
  dependency, and the typechecks above confirm the new value imports resolve.
- **Docs updated.** `docs/progress/L93.md` now records the round-1 Spec/DDD P1 as a release condition
  (not a source defect), records the three `-DELTA` reviews, and lists the fresh-reset precondition and
  other residuals. This is consistent with the signed reviews.
- Only a stale comment still names the old path
  (`packages/client/src/platform/admin-layout.ts:46`, `/admin/settings/users` → "Team members"); it is
  prose, not a route/href, and needs no change for the contract.

## Residual (unchanged from round 1, non-blocking P3)

The analysis of record `docs/2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md` linked from
`docs/2026-12-25/ACCESS-UX-LANE-PLAN.md:4` and `docs/progress/L93.md:5` is still absent from the lane
tree. Commit it with the merge or repoint the plan to a committed decision record. No other open
Spec/DDD finding.

Signed: **review-l93-spec**, Spec/DDD reviewer — 2026-12-25.
