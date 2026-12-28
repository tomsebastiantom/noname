# lead-admin-account-profile-menu — My account leaves the admin sidebar

**State:** implemented and pushed; feature code landed in `95bf417b` (swept into another coordinator commit) and the review follow-up is `c5bc1dc3`; HEAD == origin/main
**Branch / SHA:** main `c5bc1dc3` (started at `624a25e5`)
**Wave:** active admin UX rollout follow-up (owner request, 2026-12-28)
**Owns:** `packages/contracts/src/platform-admin.ts`, `packages/server/src/domains/platform-admin/service.ts`, `packages/seeding/src/profiles/platform/{admin-registry-seed-data.ts,admin-registry-seed-data.test.ts,admin-registry-seed.ts,admin-registry-seed.test.ts}`, `packages/client/src/platform/{admin-manifest.ts,admin-manifest.test.ts,use-app-page-loader.ts}`, `packages/client/src/admin/components/shell/{AdminShell.tsx,AdminShell.test.tsx,AdminTopBar.tsx,AdminTopBar.test.tsx}`, `docs/2026-12-28/ADMIN-ROUTE-PROFILE-MENU.md`, `docs/README-2026-12.md`, this ledger
**Updated:** 2026-12-28T07:55:00-05:00

## Why

The owner asked why My account still appears in the admin sidebar when the top-bar profile menu already has it, and said the duplicate should be removed without shortcuts or legacy shims. Root cause: L130 shipped the profile menu, but `ADMIN_ROUTE_SEEDS` still marks `/admin/settings/account` and `/admin/platform/account` as normal sidebar routes. `adminNavSections` renders every nav route, so the Account group remained. `AdminTopBar` also looked the account link up in those sidebar sections, coupling the profile menu to the duplicate.

A plain `nav: false` was rejected as the complete fix: `platform.account` is a system route and the registry intentionally locks `nav` on system routes. Relaxing that lock would let operators hide system routes. A client path filter would be another hardcoded shortcut with the manifest still disagreeing.

## Done

- Added optional admin route contract field `profileMenu` (data, draft, save). `adminNavSections` excludes `profileMenu: true` routes; `adminAccountLink` resolves the profile-menu destination from the manifest route instead of the nav projection.
- Page loader injects `accountLink` and `platformConsole` (from `manifest.orgType`) into the shell; `AdminShell` forwards both; `AdminTopBar` renders My account from the injected route and omits tenant actions on platform manifests without depending on sidebar items.
- Seed marks both primary account routes `profileMenu: true`; `/admin/settings/security` remains the existing `nav: false` alias. No route backfill/migration ships: this is pre-production, so the seed data is the source and environments re-seed (owner direction). An idempotent re-seed of an existing published route does not add the field; pre-prod needs reset+seed. The system-route `nav` lock is untouched.
- Server normalization/save preserves `profileMenu` when the route editor omits it, so ordinary operator edits cannot clear the placement. The route editor does not expose the field.
- Tests: `admin-manifest.test.ts` account route out of sidebar + profile link + deep link; `AdminTopBar.test.tsx` profile menu from explicit account link; `AdminShell.test.tsx` sidebar has no account while profile menu does; seeding tests pin `profileMenu: true`.
- Review follow-ups: added server service tests for profileMenu preservation when the route editor omits it, explicit clearing, and system-route placement with `nav` still locked; updated the stale customer abilities test; corrected the re-seed wording; fixed the seed helper formatting gate failure.
- Decision record: `docs/2026-12-28/ADMIN-ROUTE-PROFILE-MENU.md`; README entry added.

## Decisions

| Date | Decision | Options considered (incl. precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-28 | Account placement representation | `nav:false` (blocked on system routes; weakens nav lock if relaxed), client path filter (hardcoded shortcut), remove route (profile menu loses destination), new profile/account route | **optional `profileMenu` presentation field on the route** | Explicit single source for "this route's menu is the profile menu"; system `nav` lock stays intact; no URL/permission change; Medusa/Cal.com/PostHog/GitLab place account in the avatar/profile menu. | Revert code/docs; fresh seed rebuilds records without the field. |
| 2026-12-28 | Platform-console detection | infer from sidebar URLs (breaks when account leaves nav; read-only platform user has no other nav), keep account as a sentinel | **inject `manifest.orgType === "platform"` as `platformConsole`** | Truth is manifest metadata, not a presentation side effect; keeps Open site/Notification settings omitted on platform. | Revert prop; restore section scan. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused tests | shell/manifest/account/seeding tests + `packages/server/src/domains/platform-admin/service.test.ts` | 0 | 131 pass / 0 fail across 8 files |
| Typecheck contracts | `bun check --no-script` in `packages/contracts` | 0 | 82 files |
| Typecheck server | `bun check --no-script` in `packages/server` | 0 | 1232 files |
| Typecheck seeding | `bun check --no-script` in `packages/seeding` | 0 | 415 files |
| Typecheck client | `bun check --no-script` in `packages/client` | 0 | 817 files |
| Lint changed | `bun lint --no-script --changed` | 0 | 13 files, 0 problems (pre-follow-up run); rerun on follow-up files |
| Format changed | `bun fmt --no-script --check` on changed files | 0 after fix | seed helper formatting fixed; rerun pending |
| Seed applied | `bun run seed:admin-registry` | 0 | working dev DB moved both account routes to profileMenu during implementation (temporary backfill removed afterwards per owner); routes updated=2 published=2, panels unchanged=31 |
| Health | API 3300 / edge 8787 / tenant resolve via 5173 | 200/200/200 | `{"orgId":"404294781938761764","slug":"yogastore","servable":true}` |
| Live walk | DSH sidebar browser, `http://yogastore.localhost:5173/admin`, `admin@zitadel.localhost` | PASS | mobile-width navigation list: Dashboard..Traces, no Account group; profile menu: My account + Open site + Sign out; My account click → `/admin/settings/account`; page text rendered My account; `What you can open` list has no Account entry |
| Screenshot | `internal_browser_screenshot` | saved | `docs/2026-12-28/walk-evidence/admin-account-profile-menu.png` |

## Parent-failing tests (named)

- `admin manifest navigation > keeps the personal account route resolvable but out of the sidebar and available to the profile menu` — parent has no `adminAccountLink` / `profileMenu`; sections include the account route and the profile lookup fails.
- `AdminTopBar > opens the profile menu with identity, My account, Open site and sign out` — parent finds My account only via sidebar sections; the updated fixture has no Account section, so parent profile menu lacks the link.
- `AdminShell responsive navigation > keeps the sidebar navigation-only and exposes the account route only in the profile menu` — parent profile menu loses the account link when the sidebar fixture no longer carries the Account group.
- `account routes > keeps My account out of the sidebar on both surfaces` — parent seed has no `profileMenu` placement.
- `AccountAdminForm abilities > gives a storefront-only customer no admin areas because My account is the profile-menu destination` — parent abilities fixture contains My account.
- `platform admin locks and operator-visible counting > preserves profileMenu when an editor save omits it and clears it only when explicitly false` — parent contract rejects/has no profileMenu.
- `platform admin locks and operator-visible counting > allows a system route to move to the profile menu while nav stays locked` — parent contract has no profileMenu.

## Evidence

- Root cause files: `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` (account route definitions),
  `packages/client/src/platform/admin-manifest.ts` (`isNavRoute` / `adminNavSections`),
  `packages/client/src/admin/components/shell/AdminTopBar.tsx` (old account lookup via sections).
- Live read: navigation elements `[2] Dashboard ... [9] SETTINGS ... [19] OBSERVABILITY ... [23] Traces` then `[24] Open navigation` — no Account entries; profile menu elements `[5] My account -> /admin/settings/account`, `[6] Open site`, `[7] Sign out`.
- Account URL read after click: URL `http://yogastore.localhost:5173/admin/settings/account`; text starts `Skip to content / Noname / Search / ZA / My account ... Your identity, role, admin areas, notification preferences, display language, password and two-factor authentication.`
- Full `bun run verify` and `bun run build` are still owed after review/merge.

## In flight / open

- Dual review completed: Spec PASS with docs/test follow-ups addressed; Standards FAIL then format fixed and P1/P2/P3 follow-ups handled (server tests added, stale account fixture corrected, doc re-seed wording corrected). Residual P3s: `profileMenu` is not constrained to a singleton; `AdminTopBar` still gates notification settings on the tenant account href.
- The working tree now contains concurrent unrelated edits from another session (page-chrome/page-title removals, catalog/labels, new page-chrome test). They are NOT part of this lane; do not commit them in an account-menu change.
- Full `bun run verify` / `bun run build` could not be isolated from the concurrent dirty tree; they remain owed at the next clean wave gate. Other agent commits also swept our staged files and L131 docs under `95bf417b`, so the feature's commit subject does not name the account change.
- Existing admin UX rollout state file was last written 07:35 with `mergedHead: 92385470`; HEAD advanced through `95bf417b` to `c5bc1dc3`; re-read before updating shared state.

## Resume here

**Next action:** at the next clean wave gate run `bun run verify` and `bun run build` on `c5bc1dc3` (or a later clean head), and include the account profile-menu row in the wave walk if the reset/seed requires it. Then reconcile the shared admin UX state file. **Command:** `bun run verify`; **SHA to start from:** `c5bc1dc3`.
