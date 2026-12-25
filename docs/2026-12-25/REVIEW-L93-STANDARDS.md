# L93 — Standards review

**Reviewer:** review-l93-standards (signed) · **Date:** 2026-12-25
**Lane:** L93 · **Branch:** `lane/L93` · **Pinned commit:** `295d19c5e4e82b2cbf60ed65bd2754dd19eb352e`
**Documents read:** [`docs/AGENT-OPERATING-CONTRACT.md`](../AGENT-OPERATING-CONTRACT.md) (binding rules),
[`ACCESS-UX-LANE-PLAN.md`](./ACCESS-UX-LANE-PLAN.md), [`docs/progress/L93.md`](../progress/L93.md).
**Scope:** Standards review of the pinned commit only. No source or test file was modified; this review file is the only file written.

## Verdict

**PASS WITH FIXES** — no P0/P1/P2 findings. Seven P3 clean-ups (dead code, source-of-truth duplication, localization drift, focus-trap/alias test gaps) are listed below; they are small and local.

## Findings

### P3-1 — Dead ref and stale comment left in `UsersAdminForm`
- `packages/client/src/admin/components/team/UsersAdminForm.tsx:51` declares `inviteButtonRef`; it is only passed to the Invite button ref at `:110` and never read. Focus return is already handled by `InviteMemberDrawer` (captured opener) and is covered by `users-admin.test.tsx`.
- `packages/client/src/admin/components/team/UsersAdminForm.tsx:25` still documents the old `useAdminRouteState("users")` and "Team members"; the code at `:30` now uses `"access"`.
- **Fix:** delete `inviteButtonRef` (and the `useRef` import if unused) and refresh the block comment.

### P3-2 — `listTeamUsers` is now a dead product action
- `packages/client/src/core/actions/team.ts:123` implements `listTeamUsers`. After `adminUsersSpec` / `loadTeam` was removed, no spec, component or action runs it; the only remaining callers are `packages/client/src/core/actions/team-pager.test.ts:84` and stale skill docs.
- The catalogue still declares it at `packages/catalog/src/admin-actions.ts:528`.
- **Consequence:** dead write-path surface kept alive only by its test, contrary to the contract's "move code, delete the old path, update every caller".
- **Fix:** remove the action from `teamActions` and the catalogue action table, and replace the test's direct call with the path the Access panel actually uses (`loadScopeAdmin` → roster load) or delete it.

### P3-3 — Tab route strings have three owners
- `packages/client/src/admin/components/team/AccessAdmin.tsx:19-25` hardcodes `/admin/settings/access`, `/admin/settings/access/teams`, `/admin/settings/access/folder-access`, `/admin/settings/users` and `/admin/settings/scope` to decide the active tab.
- The same paths are hardcoded in `packages/layout-defaults/src/specs.ts:501-503` and in the seeded routes at `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:475-526`.
- **Consequence:** the active tab is not derived from the hrefs the component itself renders; a route rename can leave the tab strip/active state silently on "people".
- **Fix:** at minimum resolve the active tab by comparing `pathname` with `props.peopleHref` / `teamsHref` / `folderAccessHref`; ideally put the three canonical paths (and the two aliases) in one shared layout-defaults export used by both the spec and route seeds.

### P3-4 — Duplicate "People / Teams / Folder access" labels
- Child spec titles at `packages/layout-defaults/src/specs.ts:518-543` are inline strings that duplicate the tab labels owned by `accessAdminLabels` at `packages/layout-defaults/src/labels.ts:1289-1291`.
- The language pack translates the same names under two prop paths (`admin_route*`/tab labels and child `people/teams/folderAccess.title`).
- **Fix:** pass `accessAdminLabels.peopleTabLabel` / `teamsTabLabel` / `folderAccessTabLabel` into the child `panelProps` titles so the label table is the single owner.

### P3-5 — fr-CA copy drift on the two new tabs
- `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json:708`: `teamsHelpText` renders "comme éditrices ou éditrices de publication" for the base "editors or publishers" (`labels.ts` `teamsHelpText`); the "or publishers" term is lost/repeated.
- `fr-CA.json:709`: `membershipSectionTitle` is still "Membres de l'équipe" (old "Team members") after the base label was deliberately renamed to "Team membership" (`packages/layout-defaults/src/labels.ts:2183`).
- **Fix:** correct the French copy to match the new base meaning ("… éditrices ou … autorisées à publier"; "Appartenance à l'équipe" or equivalent).

### P3-6 — Dialog focus-trap and alias/nav coverage gaps
- `packages/client/src/admin/components/shell/AdminShell.tsx:38-72` implements Tab containment (lines 49-65) but `AdminShell.test.tsx` only covers Escape, focus return and link-close — not Tab/Shift+Tab wrapping (the part most likely to regress).
- `packages/client/src/admin/components/team/InviteMemberDrawer.tsx:54-89` implements the same trap (lines 70-82); `users-admin.test.tsx` covers open, submit/refusal, Escape and focus return, but not Tab containment.
- No unit test pins that the seeded Access routes exist as one nav item with `users`/`scope` as non-nav aliases (`admin-registry-seed-data.ts:474-527`); that acceptance target is currently only a live-walk item.
- **Fix:** add Tab-wrap assertions for both dialogs and one seeding test over `ADMIN_ROUTE_SEEDS` asserting one nav route on `admin_access` plus the two non-nav aliases.

### P3-7 — Server rule reference still names the retired `users` surface
- `packages/server/src/composition/admin-overview.ts:141` gates team data with `ADMIN_ROUTE_PERMISSIONS.users` while the overview links now point at `/admin/settings/access` (`:368`, `:415`). `packages/server/src/domains/agent/http/routes/registry.ts:110` also reads `.users`.
- Behavior is identical today because `ADMIN_ROUTE_PERMISSIONS.access === .users === .scope` and `packages/auth/src/capabilities.test.ts:117-123` pins that equality.
- **Fix (optional, non-blocking):** reference `ADMIN_ROUTE_PERMISSIONS.access` for the live people surface so the rule's name matches the route that now owns it.

## What was verified (repro)

All commands ran in `C:\Workspace\noname-lane-L61` at `HEAD = 295d19c5e4e82b2cbf60ed65bd2754dd19eb352e`.

1. `pnpm vitest run` on 12 touched/adjacent files — **12 files, 135 tests passed**:
   - `packages/client/src/admin/components/team/AccessAdmin.test.tsx`
   - `packages/client/src/admin/components/team/users-admin.test.tsx`
   - `packages/client/src/admin/components/team/scope-admin.test.tsx`
   - `packages/client/src/admin/components/shell/AdminShell.test.tsx`
   - `packages/client/src/admin/components/shell/AdminNav.test.tsx`
   - `packages/client/src/admin/account-catalogue.test.ts`
   - `packages/client/src/admin/components/account/account-admin.test.tsx`
   - `packages/client/src/platform/admin-shell-parsed-props.test.ts`
   - `packages/auth/src/capabilities.test.ts`
   - `packages/catalog/src/capabilities.completeness.test.ts`
   - `packages/seeding/src/profiles/platform/admin-language-pack-seed.test.ts`
   - `packages/server/src/composition/admin-overview.test.ts`
2. `pnpm vitest run` on the seed/nav neighbours (`admin-registry-seed.test.ts`, `locale-admin-specs.test.ts`, `nav-rules.test.ts`) — **3 files, 22 tests passed**.
3. Biome on the **38 changed TS/TSX/JSON files** via `node_modules/.bin/biome.cmd check` — **Checked 38 files, no fixes applied**.
4. `git status --short` before writing this file: no modified tracked files; only an untracked peer review (`docs/2026-12-25/REVIEW-L93-SPEC.md`, not mine).
5. Code inspection of the full commit against the contract checklist: product-code casts are unchanged/benign (`:target.value as StaffRole` moved from the old form); no new silent `catch`; write authority remains server-owned and the old/new route rules are equal; no action/backend authority changed; `AccessAdmin`/`AccessTab` are structural-only public components; responsive shell, Escape/focus return/aria labels implemented as the plan asks.

## Trusted, not reproduced here

- The lane's broader evidence in `docs/progress/L93.md:51-57` — `pnpm -r typecheck` (exit 0), `pnpm check` (2968 files), `pnpm check:contracts`, `pnpm check:surface` — was **not** rerun by me.
- `pnpm verify`, `pnpm -r build`, fresh DB reset + seed, and the live browser walk at 1440/375 are coordinator-owned and were **not run** at this commit; `docs/progress/L93.md:58-63` says they are still pending. The acceptance targets for wide/narrow layout, old-URL resolution in a live manifest, and the single Access nav item therefore remain **unproven live** (the old/alias routes are also only covered on a clean seed; existing published `admin_users`/`admin_scope` rows require the documented fresh reset).
- No shared stack, seed, or reset was touched.

## Contract checklist

| Area | Result |
|---|---|
| Types / casts | Pass — no new unsafe product cast; schema props added consistently; test-only `as never` remains in the new tests. |
| Dead code | Needs fix — P3-1, P3-2. |
| Silent catches | Pass — none added. |
| Source of truth | Needs fix — P3-3, P3-4, P3-7. |
| Test adequacy | Mostly pass; P3-6 gaps. 157 scoped assertions/tests ran green. |
| Accessibility / responsive / keyboard | Implementation pass (aria-label on nav/dialog/tabs, Escape + focus trap + focus return, mobile drawer, `min-w-0` and internal table scroll); focus-trap tests missing (P3-6). |
| Label ownership | Mostly pass — tab/access labels in `labels.ts`; P3-4 duplication and P3-5 fr-CA drift. |
| No operator-data / authority change | Pass — server overview only changes two hrefs; `ADMIN_ROUTE_PERMISSIONS.access` equals the two former rules; no new route handlers/schema/migrations; no write scope removed or widened. |
| No scope creep | Pass — `AccountPage` now reuses `AdminPage` with the same `max-w-3xl`, `AdminShell`/nav responsive work and overview links are within the plan's stated UX/route intent. |
