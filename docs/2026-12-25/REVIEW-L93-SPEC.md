# Review — L93 Access workspace (Spec / DDD)

**Reviewed commit:** `295d19c5` on `lane/L93` (base `0dca5b82`), worktree `C:\Workspace\noname-lane-L61`.
**Reviewer:** review-l93-spec (Spec/DDD axis), delegated by lead.
**Verdict:** **PASS WITH FIXES** — the implementation matches the agreed recommendation on a fresh seed; one
release/acceptance condition and one test gap must be closed before the coordinator's walk.

## Checks run

- Narrow Vitest batch (13 files): `AccessAdmin`, `users-admin`, `scope-admin`, `AdminShell`, `AdminNav`,
  `account-catalogue`, `account-admin`, `admin-shell-parsed-props`, auth `capabilities`, catalog
  `capabilities.completeness`, seeding `admin-registry-seed` + `admin-language-pack-seed`, server
  `admin-overview` — **145 passed / 0 failed**.
- Read-only inspection of the seeded route trio with `node --import tsx`: the five Access-related route
  seeds resolve to panel `admin_access`, all with `any: [auth:manage, scope:manage]`; the only
  `nav: true` title among them is **Access**.
- No full `pnpm verify`, `pnpm -r build`, reset or live browser walk was run in this lane.

## What the commit gets right

- **One Access entry, three tabs, separate write surfaces.** `adminAccessSpec` mounts one `AccessAdmin`
  with `AccessTab` gates around three independent forms (`packages/layout-defaults/src/specs.ts:491-546`).
  `AccessAdmin` owns only the tab strip; `AccessTab` unmounts inactive children
  (`packages/client/src/admin/components/team/AccessAdmin.tsx:34-79`). People writes stay in
  `UsersAdminForm` + `InviteMemberDrawer`; content-scope writes stay in `ScopeAdminForm` + its section
  components. The shared root `loadScopeAdmin` is a **read**, not a merged write path — no ZITADEL/content
  authority merge.
- **One nav item in the fresh seed.** `access` is the only nav route; tab routes and both old URLs are
  `nav: false` aliases to the same panel and the same permission rule
  (`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:474-527`).
- **Old URLs resolve to the relevant tab.** `/admin/settings/users` → People and
  `/admin/settings/scope` → Folder access (`AccessAdmin.tsx:19-26`); the aliases are seeded with
  `permissionsFrom: ADMIN_ROUTE_PERMISSIONS.access` (`admin-registry-seed-data.ts:506-527`). An alias
  highlights the single Access nav entry because active nav is derived from the shared panel
  (`packages/client/src/platform/admin-manifest.ts:406-417`).
- **Route permissions and write guards preserved.** `ADMIN_ROUTE_PERMISSIONS.access` is the same
  `auth:manage` OR `scope:manage` rule as `users`/`scope`
  (`packages/auth/src/capabilities.ts:199-201`, test at `capabilities.test.ts:117-124`). Both forms still
  gate writes through `useAdminRouteState("access")` + `AdminWriteScope`
  (`UsersAdminForm.tsx:30,104`; `ScopeAdminForm.tsx:30,309`); component rules are unchanged
  (`capabilities.ts:109-110`). `loadScopeAdmin`'s roster read is accepted by the same
  `scope:manage` OR `auth:manage` server guard, so the access-manager role has no new read gap.
- **One Access page heading.** The panel chrome title/description come from the single `AccessAdmin`
  element (`specs.ts:497-508`); the shell renders the only heading, and the tab/form components render
  none. Pinned by `packages/client/src/admin/account-catalogue.test.ts:140-151`.
- **Spec/catalog registration is complete.** Catalogue schemas
  (`packages/catalog/src/admin-components.ts:178-198`), client map/export
  (`packages/client/src/admin/registry.ts:39,83,94-95`), public capability classification
  (`packages/auth/src/capabilities.ts:74-75`), label defaults, and the fr-CA pack all include the new
  components/labels. The spec validates against the catalogue.
- **Deep link kept.** The person drawer still links to the folder-access tab via the seeded
  `scopeHref` (`specs.ts:519`, `labels.ts:1259`, asserted in `users-admin.test.tsx:283`), and the
  overview links now target `/admin/settings/access` (`packages/server/src/composition/admin-overview.ts:365,412-413`).
- **Tests are generally sensible for the UI split:** tab gating and pathname mapping, invite
  drawer open/submit/refusal/Escape/focus return, section isolation, mobile nav dialog/Escape/focus
  return, spec validation, permissions, overview links and language-pack keys.

## Findings

### P1 (release/acceptance condition, not a source defect) — existing DB keeps the old nav and old panels

The access panel/route cutover only takes effect on a **fresh reset + seed**. The seed intentionally does
not update published route records (`packages/seeding/src/profiles/platform/admin-registry-seed.ts:283-291`),
and the old `admin_users`/`admin_scope` panels are no longer in `PANEL_KEYS`
(`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:186-205`), so on an existing
database:

- published `/admin/settings/users` and `/admin/settings/scope` routes keep their old `panelRef`, old
  titles and `nav: true`; the sidebar therefore shows **Team members, Content access and Access**:
  the "one nav item" acceptance target fails;
- those old URLs open the old panels, not the new Access tabs;
- the old panels lack newly required flat strings (`inviteButtonLabel` for `UsersAdminForm`; `section`,
  `teamsHelpText`/`folderAccessHelpText` for `ScopeAdminForm`). `ScopeAdminForm` defaults a missing
  `section` to `folder-access` (`ScopeAdminForm.tsx:29`), so an old `/admin/settings/scope` silently
  loses Teams/membership and renders unlabeled help copy.

`docs/progress/L93.md:44-47,73` already states the fresh-reset requirement, but the agreed lane plan's
post-merge gate says only `seed` (`docs/2026-12-25/ACCESS-UX-LANE-PLAN.md:49-50`). **Required fix:** the
coordinator must run a fresh reset + `seed:admin-registry` (and the language pack) before the walk, and
the plan/resume instruction should say reset+seed, not seed alone. No code change is demanded while
pre-launch; do not run the acceptance walk against the old rows.

### P2 — Access route seeds and the "one nav item" contract are not pinned by a test

`packages/seeding/src/profiles/platform/admin-registry-seed.test.ts:155-184` lists the required seeded
paths and does not include `/admin/settings/access`, its two tabs, or the two aliases. I could find no
test asserting that the aliases resolve to `admin_access`, are `nav:false`, or that exactly one Access
nav item exists. `AccessAdmin.test.tsx:52-58` tests only the component's pathname-to-tab function; it
would still pass if the seed forgot an alias route or made it a second nav entry. **Fix:** add a
seed/manifest-level case (fresh seed → one `Access` nav, `users`/`scope` aliases to `admin_access`,
tab routes resolvable, editor/access-manager projection as expected). This is the one place where the
new contract is currently untested end to end.

### P3 — Analysis of record is not in the reviewed tree

`docs/2026-12-25/ACCESS-UX-LANE-PLAN.md:4` and `docs/progress/L93.md:5` link
`docs/2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md`, but that file does not exist on `lane/L93`
(in the main checkout it is untracked). The recommendation the plan implements is therefore absent from
the merged history. **Fix:** include the analysis document in the merge, or link a committed spec.

### P3 — Access path literals have three homes (existing pattern, now wider)

Tab hrefs in the spec (`specs.ts:500-503`), the pathname mapping in `AccessAdmin.tsx:19-26`, and the
seeded route paths (`admin-registry-seed-data.ts:474-527`) repeat the same strings. It works for the
seeded values, and the pattern already exists for sibling hrefs, but an operator rename through "Admin
panels & routes" would leave the tab strip and active-tab logic pointing at the old paths. Not a
blocker for this lane; note it as a follow-up if route paths become operator-editable in practice.

## DDD note

The domain boundary the analysis asked to preserve is preserved: people/identity writes
(`inviteTeamUser`, role, lifecycle) and content-scope writes (`createScopeCollection`, team bindings,
agent unbind, membership slots) stay in separate forms and separate server-owned guards. Grouping them
under one read-only `AccessAdmin` frame is a UI composition, not a merged aggregate or merged write
contract. No P0 anti-pattern.

Signed: **review-l93-spec**, Spec/DDD reviewer — 2026-12-25.
