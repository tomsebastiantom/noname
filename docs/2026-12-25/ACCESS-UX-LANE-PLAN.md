# Access UX lane plan

**Owner request:** implement the recommendation in
[`docs/2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md`](../2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md),
using the coordinator skills and a spec-driven-ui review if the UI changes.

**Run:** `2026-12-25-access-ux` · **Lane:** `L93` · **Base:** `0dca5b82` (origin/main at dispatch).
**Worktree:** `C:\Workspace\noname-lane-L61`, branch `lane/L93`.

## Work item

Replace the two separate Settings entries with one Access workspace:

1. **People** — the staff table, invite as a button/drawer, row detail and lifecycle actions.
2. **Teams** — content teams and team membership, including editor/publisher slots.
3. **Folder access** — folders, folder↔team edit/publish rules and agent folder access.

The panel remains spec-driven (`layout-defaults` spec + admin catalogue component), all routes resolve through
the admin manifest, and the existing write authority and guards stay server-owned. Old URLs
`/admin/settings/users` and `/admin/settings/scope` remain resolvable and open the relevant tab.

## Files and boundaries

- `packages/client/src/admin/components/shared/AdminPage.tsx` — shared full-width admin page container.
- `packages/client/src/admin/components/shell/AdminShell.tsx`, `AdminNav.tsx`, `AdminPageHeader.tsx` — responsive
  sidebar/header/padding.
- New `AccessAdmin` + `AccessTab` admin catalogue components; `AccessAdmin` owns the tab strip and route-aware
  active tab, `AccessTab` gates which spec child mounts.
- `packages/layout-defaults/src/specs.ts` + `labels.ts` — one `adminAccessSpec`, tab labels, invite copy,
  tab-specific help and renamed membership section.
- `packages/catalog/src/admin-components.ts`, `packages/client/src/admin/registry.ts`,
  `packages/auth/src/capabilities.ts` — component registration and capability classification.
- `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` — one `admin_access` panel plus the
  access routes; old `users`/`scope` paths become non-nav aliases.
- `UsersAdminForm.tsx` + new `InviteMemberDrawer.tsx` — invite is a drawer action; table full width.
- `ScopeAdminForm.tsx` + scoped section components — `section: "teams" | "folder-access"` renders one tab's job.
- Tests in the touched client/seeding/auth packages; French admin pack if a seeded panel key changes.

## Non-goals

- No backend authority changes, no new routes handlers, no schema/migrations.
- No merge of ZITADEL role management with content-scope write paths.
- No "max width removed everywhere" sweep; other pages keep their current measure unless they consume the
  shared Access container.

## Gates

Lane: scoped Vitest files for the touched surfaces, client/catalog/layout-defaults/seeding typecheck, biome check,
contracts. Coordinator after merge: `pnpm verify`, `pnpm -r build`, `pnpm check:surface`, **fresh reset + seed**
(the seeded admin panel/route cutover does not retire published rows by re-seeding alone), live browser walk at
wide and narrow viewports. Reviews: Standards, Spec/DDD (server authority untouched), and spec-driven-ui.

## Evidence targets

- 1440px: People and Folder access cards use the admin content width (no 672/768px right gutter).
- 375px: sidebar becomes a drawer, page content has usable width, no page-level horizontal scroll; tables scroll
  inside their card.
- Invite is reachable from a button, has dialog semantics/Escape/focus return, and does not occupy the table width.
- Old URLs resolve; admin/access-manager nav shows one Access item; editor loses it.
