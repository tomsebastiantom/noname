# Gap audit — admin access spec vs current code (2026-12-12)

Spec of record: `docs/2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md` (§8 implementation plan, §9 decisions).
Base: `origin/main` `f5846b43`. Verdict: **the §8 work is already in the tree** — L58/L59/L60 were built before this run
started (the contracts tests name them). No duplicate build lanes are needed; this run becomes verification + a tiny
copy gap.

## A — correctness (§8 A1–A5)

| # | Spec item | State | Evidence |
|---|---|---|---|
| A1 | classify `forms` + dashboard shortcuts in the route-permission table | STALE — already built; no action | `packages/auth/src/capabilities.ts:155` (`ADMIN_ROUTE_PERMISSIONS`); `capabilities.test.ts:77-92` asserts `forms` = content-draft-write, customer **false**, `account_security` classified |
| A2 | derived nav test + "customer receives no admin nav" | STALE — already built; no action | `layout-defaults/src/admin-nav.test.ts` derives from `adminShellNavConfig`; `server/src/domains/edge/filter-spec.test.ts:79` filters for `CUSTOMER` |
| A3 | account link through filtered props | STALE — already built; no action | `account` id is projected per role (live table below) and classified in the same table |
| A4 | split "page is in the document" vs "write affordance"; failed session → retry, not role copy | STALE — already built; no action | `client/src/auth/admin-access.ts` `useAdminRouteState`; `AccountAdminForm.tsx:162-166` renders `AdminWriteStateNotice`; `account-admin.test.tsx:328` “shows the honest retry state, not a role message, when the session cannot be read” |
| A5 | shell-cache invalidation on identity change / 401-403 | STALE — already built; no action | `client/src/platform/use-app-page-loader.ts` — `adminShellCacheRef` nulled on identity change (`:257`), on 401/403 (`:504`), on explicit invalidation (`:544`); `use-app-page-loader.test.ts:44` documents the role-change intent |

## B/C — account surface and team lifecycle (§8 B6–B8, C9–C11)

| # | Spec item | State | Evidence |
|---|---|---|---|
| B6 | `/admin/settings/account` page | STALE — already built; no action | `layout-defaults/src/index.ts:304`, `labels.ts:53`, `specs.ts:504` (`adminAccountSpec` → `AccountAdminForm`) |
| B7 | `/session` carries identity fields | STALE — already built; no action | `contracts/src/team.ts:48-56` (`email`, `displayName` required, nullable), avatar via `teamAvatarStatusSchema`; `team.test.ts` asserts presence and types |
| B8 | “Manage people” link when `users` permitted | STALE — already built; no action | no “Manage people” literal in client; the `Team members` nav item is the entry and is permission-filtered (live table: only admin + access manager receive `users`) |
| C9 | user-detail drawer from Team members | STALE — already built; no action | `client/src/admin/components/team/TeamMemberDrawer.tsx`, `UsersAdminForm.tsx` |
| C10 | deactivate / reactivate / resetMfa / updateProfile + guards | STALE — already built; no action | `contracts/src/team.ts` route table; `server/src/domains/auth/http/routes/team.ts` (deactivate `:336`, reactivate `:385`, remove-role `:479`); `scope/last-admin.ts` guard |
| C11 | password reset / reset MFA-sessions / remove from store actions | STALE — already built; no action | same route table + drawer actions; last-admin refusal covers demotion/deactivation |
| C12 | avatar upload | STALE — already built; no action | `server/src/domains/auth/avatar-pointers.ts`, `r2-avatars.ts`, client `AccountAvatar.tsx` (spec had this as phase 2) |


## Reclassification after the live projection (2026-12-12)

The per-role live projection below shows the reported bug no longer exists in this tree. Per owner direction,
**all findings A1–A5, B6–B8, C9–C12 and D are marked STALE — already built, no action.** The remaining work is only:

- **GAP-1** — “Request access” copy is absent from the account panel (decide: add it or record "permission-filtered nav is
  enough");
- **GAP-2** — account page → Team members deep link (label/link only);
- **Verification walk (live)** — account page, Team members drawer (deactivate/reactivate/reset MFA), last-admin
  refusal, and the session-failure retry state.

The audit's evidence table remains as proof of "already built" so no one re-implements it.

## D — the reported symptom, per role (live projection, 2026-12-12)

`GET /api/edge/schema/yogastore?template=admin_pages` with each seeded account's token; ids = nav ids in the projected shell.

| Account | permissions | nav ids received |
|---|---|---|
| admin | 26 | account, account_security, agents, analytics, audiences, auth, content, domain, flags, forms, home, integrations, layout, login, orders, pages, replay, scope, traces, users, workflows |
| editor | 4 | account, account_security, agents, content, forms, home, layout, pages |
| marketing | 4 | account, account_security, agents, content, forms, home, layout, pages |
| access_manager | 2 | account, account_security, home, scope, users |
| analyst | 5 | account, account_security, analytics, home, orders |
| replay_viewer | 2 | account, account_security, home, replay |
| trace_viewer | 2 | account, account_security, home, traces |

No role receives a nav id it cannot open: `scope` appears only for admin + access manager; `auth`/`users`/`agents`/`audiences`
only for those permitted; a low-privilege role never sees the full admin nav. **The reported “menu shows an item the page
refuses” symptom does not reproduce on this tree.**

## Open items (only these remain)

1. **GAP-1 (P3, copy):** spec §9.1 wanted a single “Request access” entry in the account panel; no such copy exists
   (`Request access` appears nowhere in `packages/client`). Either add it to the account page or record the decision that
   the permission-filtered nav is enough.
2. **GAP-2 (P3, wording):** B8 “Manage people” — the `Team members` nav item is the entry; decide whether the account page
   should deep-link to it (label/link only).
3. **Verification owed (not build):** a live browser walk of the account page, the team drawer (deactivate/reactivate/reset
   MFA, last-admin refusal) and the retry state — the pieces exist and are unit-tested, but no recorded walk covers them.

Conclusion: cancel the planned **L57/L58/L59 build lanes** (duplicate of the tree); keep a small verification lane for
GAP-1/GAP-2 + the walk.
