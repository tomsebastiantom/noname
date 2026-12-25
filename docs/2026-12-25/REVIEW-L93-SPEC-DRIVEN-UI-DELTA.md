# L93 spec-driven-UI delta review

**Reviewer:** review-l93-ui (spec-driven-ui)
**Lane:** L93 · branch `lane/L93`
**Delta:** `295d19c5` → `73322fbc` (reviewed commit `73322fbc`, worktree `C:\Workspace\noname-lane-L61`)
**Prior review:** [REVIEW-L93-SPEC-DRIVEN-UI.md](./REVIEW-L93-SPEC-DRIVEN-UI.md) (`295d19c5`: PASS WITH FIXES, no P0/P1)
**Verdict:** **PASS** — no new P0/P1/P2 findings. The two P2 findings and the actionable P3 findings from the first review are closed; the remaining items are documented residuals or pre-existing, non-blocking follow-ups.

## Evidence run

No source or test files were modified by this review; only this review document was written. No full verify/build, typecheck/lint/contracts rerun, seed/reset, or live browser walk was run (lane/coordinator own those).

- `pnpm exec vitest run` on 15 scoped files: **15 files / 138 tests passed**:
  `AccessAdmin`, `users-admin`, `scope-admin`, `AdminShell`, `AdminNav`, `account-catalogue`, `admin-shell-parsed-props`, `team-pager`, `catalog capabilities.completeness`, auth `capabilities`, `admin-registry-seed`, `admin-language-pack-seed`, `catalog-renderer-parity`, `admin-manifest`, and server `admin-overview`.
- Read the full delta diff (`295d19c5..73322fbc`) and searched the current tree for stale `listTeamUsers` / access-path references.
- Not rerun here: the lane's broader gates (`pnpm -r typecheck`, `pnpm check`, contracts, check:surface) and the coordinator-owned full verify/build, fresh reset+seed, and live 1440/375 walk. Those remain acceptance conditions.

## Prior findings — verified closure

| Prior finding | Status | Evidence in `73322fbc` |
|---|---|---|
| **P2-1** fresh reset is a precondition because re-seed does not retire published rows | **Closed as release gate** | `docs/2026-12-25/ACCESS-UX-LANE-PLAN.md:49-50` now names **fresh reset + seed** in the coordinator gate and states why; `docs/progress/L93.md:44-49,90` repeats it. This is explicitly a coordinator-owned precondition, not a source fix. |
| **P2-2** `AccessAdmin` hardcoded all five URLs / ignored spec hrefs | **Closed** | One shared table + resolver: `packages/layout-defaults/src/routes.ts:37-58` (`ACCESS_ROUTE_PATHS`, `activeAccessTab`), exported from `packages/layout-defaults/src/index.ts:23-27`. Spec hrefs now read it (`specs.ts:50,502-504,520`), client tab active-state reads it (`AccessAdmin.tsx:2,28`), and route seeds read it (`admin-registry-seed-data.ts:480-523`). Route-tab mapping tests and the seed-level contract test cover it. |
| **P3-1** invite role options remain raw enum copy | **Documented residual** | Still `InviteMemberDrawer.tsx:174` (`{option}`). The lane explicitly records this as pre-existing raw tokens; no change was claimed for it. It remains a P3 copy-ownership residual if role labels should be localized. |
| **P3-2** missing skip-to-content link | **Closed** | `AdminShell.tsx:33,77-82,126-132` adds the first-focus skip link labelled from a flat prop and `id="admin-main"` / `tabIndex={-1}` on `<main>`. `skipToContentLabel` is in the schema (`admin-components.ts:34`), base labels (`labels.ts:24`), and fr-CA (`fr-CA.json:10`); tests at `AdminShell.test.tsx:58-70`. |
| **P3-3** retired `admin_users` example and `listTeamUsers` references | **Closed** | Project skill examples/docs updated (`skills/spec-driven-ui/examples.md`, `SKILL.md`). The client action and catalogue entry were removed; `team-pager.test.ts:5,84` now calls `reloadTeamUsersPage`. Search finds no remaining client/catalogue/layout/seeding references to the retired client action; the server-side identity method with that name remains, correctly. |
| Duplicate child/tab labels | **Closed** | Child titles now reuse `accessAdminLabels` (`specs.ts:521,536,551`); tab and child names have one base owner. |
| fr-CA copy drift | **Corrected** | `fr-CA.json:709` now has "… comme personnes autorisées à publier"; `:710` has "Appartenance à l'équipe" matching base "Team membership". |
| Focus-trap / seed-contract test gaps | **Closed** | Tab containment tests added for both dialogs (`AdminShell.test.tsx:112`, `users-admin.test.tsx` new "wraps Tab focus inside the invite drawer") and the seeding test now asserts five access routes share `admin_access`, the same manager rule, and exactly one nav item (`admin-registry-seed.test.ts:175-217`). |

## Spec-driven-UI conformance on the delta

- **Layout spec remains the source:** `adminAccessSpec` still drives the page, tab labels, hrefs, and three `AccessTab`-gated forms; child titles come from the base label owner (`specs.ts:499-556`). No handwritten org route was introduced.
- **Flat props preserved:** `skipToContentLabel` and the existing access labels are flat, required schema props; no `config`/`labels` split was added (`admin-components.ts:27-40,178-199`).
- **Registry/schema/capability completeness preserved:** `AccessAdmin`/`AccessTab` remain registered and permission-classified; no stale `listTeamUsers` client action remains. `catalog-renderer-parity`, capability completeness, account-catalogue and seeding tests all pass in the scoped batch.
- **No fetch added in registered components:** the delta adds no fetch; the new route resolver is a pure function plus a small navigation anchor. (Legacy direct pager helpers remain as noted below.)
- **Permission/auth boundary unchanged:** the delta only renames server references from `ADMIN_ROUTE_PERMISSIONS.users` to the equal `.access` rule (`admin-overview.ts:141`, `agent/http/routes/registry.ts:110`); the permission rule and write guards are unchanged.
- **Safety:** no new component became public; `AccessAdmin`/`AccessTab` stay explicit structural `{}` wrappers, and their data-bearing children remain `MANAGE_SCOPE_OR_AUTH`. The added skip link, `main` id, and focus-trap tests improve the accessibility path.

## Non-blocking residuals

1. **P3 — canonical path still has extra homes outside the shared table.** `packages/server/src/composition/admin-overview.ts:368,415-416` and the seed console message in `packages/seeding/src/profiles/platform/index.ts:345-346` still spell `/admin/settings/access` directly; `packages/client/src/platform/admin-layout.ts:46` still has a comment naming `/admin/settings/users` → "Team members". The five Access URLs that drive the tabs are now single-sourced, so this is not a regression in this delta, but an operator route rename would still leave those links/log lines stale. A follow-up can import `ACCESS_ROUTE_PATHS` there and refresh the comment.
2. **P3 — invite role option labels remain raw enum tokens** (`InviteMemberDrawer.tsx:174`), documented residual from the first review.
3. **P3 — legacy direct API helpers inside touched catalog components remain** (`ScopeAdminForm.tsx:109` → `fetchTeamMembers`; `TeamMemberDrawer.tsx:76` → `fetchTeamUserAccess`). Not introduced by L93 and not part of the claimed delta fixes; track separately under the fetch-boundary rule.

## Merge/acceptance conditions

- The prior P2-1 is closed only as a **gate instruction**: the coordinator must actually run a fresh reset + seed and the live walk before treating the old URLs, one Access nav item, and wide/narrow rendering as proven. Re-seeding an existing database alone still leaves the old published records in place.
- No live browser render was checked in either review; no full typecheck/build/contracts rerun was done in this delta review. The lane's own record reports those green.

**Signed:** review-l93-ui (spec-driven-ui) · 2026-12-25
