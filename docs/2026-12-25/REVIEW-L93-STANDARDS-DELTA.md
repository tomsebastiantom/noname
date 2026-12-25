# L93 — Standards delta review

**Reviewer:** review-l93-standards (signed) · **Date:** 2026-12-25
**Lane:** L93 · **Branch:** `lane/L93` · **Previous pin:** `295d19c5` · **Delta pin:** `73322fbce8e3d5ac4df542fbc6caf7dc584086a2`
**Documents read:** the original [`REVIEW-L93-STANDARDS.md`](./REVIEW-L93-STANDARDS.md),
[`docs/AGENT-OPERATING-CONTRACT.md`](../AGENT-OPERATING-CONTRACT.md), [`ACCESS-UX-LANE-PLAN.md`](./ACCESS-UX-LANE-PLAN.md),
and [`docs/progress/L93.md`](../progress/L93.md) (`Review round 1` and gates).
**Scope:** Standards verification of the delta `295d19c5..73322fbc` only. No source or test file was modified; this file is the only file written.

## Verdict

**PASS** — all seven P3 findings from the original review are fixed at root cause. No new P0/P1/P2 and no new P3 findings.

## Verification of the original findings

| Original finding | Status | Evidence at `73322fbc` |
|---|---|---|
| **P3-1** dead `inviteButtonRef` + stale comment | **Fixed** | `users` form no longer imports/declares the ref (`UsersAdminForm.tsx`); the block comment at `packages/client/src/admin/components/team/UsersAdminForm.tsx:25` now says `useAdminRouteState("access")`; `:31` matches it. The Open drawer focus return is still in `InviteMemberDrawer`, tested in `users-admin.test.tsx`. |
| **P3-2** dead `listTeamUsers` product action | **Fixed** | `packages/client/src/core/actions/team.ts` no longer defines it; `packages/catalog/src/admin-actions.ts` no longer declares it; the only client caller was rewired to the real path (`packages/client/src/core/actions/team-pager.test.ts:84` now calls `reloadTeamUsersPage`); stale `listTeamUsers`/`admin_users` examples were corrected in `skills/spec-driven-ui/SKILL.md` and `examples.md`. Remaining `listTeamUsers` hits are server identity-domain methods, not the removed client action. |
| **P3-3** Access tab paths in three owners | **Fixed** | One table and resolver now live in `packages/layout-defaults/src/routes.ts:37-59` (`AccessTabId`, `ACCESS_ROUTE_PATHS`, `activeAccessTab`). The spec reads the constants (`packages/layout-defaults/src/specs.ts:502-504,520`), the client tab resolver uses `activeAccessTab` (`packages/client/src/admin/components/team/AccessAdmin.tsx:28`), and the route seeds read the same constants (`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:480,490,501,512,523`). `AccessAdmin.test.tsx` now imports the shared resolver. |
| **P3-4** duplicate People/Teams/Folder labels | **Fixed** | Child panel titles now use `accessAdminLabels.peopleTabLabel`, `.teamsTabLabel`, `.folderAccessTabLabel` at `packages/layout-defaults/src/specs.ts:521,536,551`; the inline duplicate strings are gone. |
| **P3-5** fr-CA copy drift | **Fixed** | `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json:709` now says "comme éditrices ou comme personnes autorisées à publier" (matches the English editor/publisher meaning) and `:710` is "Appartenance à l'équipe" (matches the renamed "Team membership"). |
| **P3-6** focus-trap and seed/nav test gaps | **Fixed** | Tab wrap tests added at `packages/client/src/admin/components/shell/AdminShell.test.tsx:112` and `packages/client/src/admin/components/team/users-admin.test.tsx:271`, plus skip-link coverage at `AdminShell.test.tsx:58`. The seed test now pins the five paths, their shared `admin_access` panel, the equal manager permission rule and the single nav route at `packages/seeding/src/profiles/platform/admin-registry-seed.test.ts:191-218`. |
| **P3-7** server rule still named `.users` | **Fixed** | `packages/server/src/composition/admin-overview.ts:142` and `packages/server/src/domains/agent/http/routes/registry.ts:110` now read `ADMIN_ROUTE_PERMISSIONS.access`. |

## Delta additions checked

- **Skip link** (raised by the spec-driven-ui review): `packages/client/src/admin/components/shell/AdminShell.tsx:78-84` renders a first-focus `href="#admin-main"` anchor with a focus-revealed style; `:130` marks the main region `id="admin-main" tabIndex={-1}`. The label is a flat shell prop declared in `packages/layout-defaults/src/labels.ts:24`, `packages/catalog/src/admin-components.ts:34`, covered by both shell tests and `admin-shell-parsed-props.test.ts:27`, and translated in `fr-CA.json:10` (the shell-key parity test passes). No new authority or layout surface beyond the existing shell; acceptable scope for this lane's accessibility bar.
- **Path removal/dead code:** no dangling imports or exports of the removed `accessTabFromPathname`/`AccessTabId` client symbols; the `@noname/layout-defaults` export is used by the client and seeding and compiles in the test run.
- **Authority / operator data:** route seeds, tabs and legacy aliases still use the same `access`/`users`/`scope` rule (any of `auth:manage`/`scope:manage`); the server changes are reference renames to the identical rule object, and no handlers, schema, migrations, seeds' permission values or write gates changed. The seed contract test asserts empty `requiredPermissions` plus equal `requiredAnyPermissions`.
- **No silent catches or new casts:** none added in the delta; product casts remain only the pre-existing `as StaffRole` moved in the earlier commit.

## What was verified (repro)

All commands ran in `C:\Workspace\noname-lane-L61` at `HEAD = 73322fbce8e3d5ac4df542fbc6caf7dc584086a2`.

1. `pnpm vitest run` on 16 affected/adjacent files — **16 files, 162 tests passed**:
   - client: `AccessAdmin.test.tsx`, `users-admin.test.tsx`, `scope-admin.test.tsx`, `AdminShell.test.tsx`, `AdminNav.test.tsx`, `account-catalogue.test.ts`, `account-admin.test.tsx`, `admin-shell-parsed-props.test.ts`, `team-pager.test.ts`, `locale-admin-specs.test.ts`, `nav-rules.test.ts`
   - auth: `capabilities.test.ts`
   - catalog: `capabilities.completeness.test.ts`
   - seeding: `admin-language-pack-seed.test.ts`, `admin-registry-seed.test.ts` (the new Access nav/alias contract)
   - server: `admin-overview.test.ts`
2. `pnpm vitest run` on the other delta-touched server/catalog tests — **4 files, 18 tests passed**:
   `packages/server/src/domains/agent/http/routes/registry-routes.test.ts`,
   `packages/catalog/src/action-props.test.ts`,
   `packages/catalog/src/parse-props.test.ts`,
   `packages/catalog/src/schema-derived-types.test.ts`.
3. Biome on the **20 changed TS/TSX/JSON files** under `packages/` via `node_modules/.bin/biome.cmd check` — **Checked 20 files, no fixes applied**.
4. `git status --short` / `git rev-parse HEAD` before writing this file: `HEAD` was the pinned delta commit and no tracked source/test file was modified. Code inspection covered the full `295d19c5..73322fbc` source/test/skill/docs diff.

## Trusted, not reproduced here

- `docs/progress/L93.md` reports 19 files / **202 passed** post-fix, `pnpm -r typecheck` exit 0, `pnpm check` 2963 files, `pnpm check:contracts` (436 routes / 413 responders / 342 validated / 71 unvalidated, wire 0) and `pnpm check:surface` (surface ok, 1783 files); I did **not** rerun those broader gates.
- The coordinator-owned full `pnpm verify`, `pnpm -r build`, **fresh reset + seed** and the live browser walk at 1440px/375px remain pending/unrun at this pin. The delta therefore still has **not** been live-verified; old-URL manifest resolution, one Access nav item for admin/access-manager and the narrow/wide layout claims await that walk. The plan was updated to require the fresh reset + seed because the cutover does not retire published rows by re-seeding alone.
- No shared stack, seed or reset was touched; no source or test was modified by this reviewer.

## Non-blocking observations (no action required for merge)

- `activeAccessTab` explicitly branches on the Teams/Folder URLs and relies on the People default for `people`/`legacyPeople` (`routes.ts:39-59`); that is acceptable now and the table documents all five URLs, but a future tab must add its own branch.
- `packages/server/src/composition/admin-overview.ts` still spells its three link targets as `/admin/settings/access` literals, matching that file's other admin-link literals and pinned by its tests. This is a link target, not a route declaration; the route table's owners are unified, so I did not raise it as a finding.
- Skip-link activation focusing the main region is not asserted beyond link-target presence; the target `id`/`tabIndex` and label are tested and the implementation follows the standard bypass pattern.
