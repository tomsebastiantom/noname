# Live walk — Access workspace UX (L93)

**Run:** 2026-12-25-access-ux, merged `main` at `c846f251` (L93 merge `0554ab47`, review commits
`73322fbc`/`c93e8773`, sign-off `c846f251`).
**Stack:** fresh reset + seed on `c846f251`; `pnpm dev:stack` ready in 56.0 s (API `:3300`, edge `:8787`,
client `:5173`). Remote Postgres is the disposable dev `app` database.
**Identity:** tenant admin `admin@zitadel.localhost` on `http://yogastore.localhost:5173`; editor
`editor@zitadel.localhost`; access manager `access@zitadel.localhost` (all seeded demo users).
**Evidence:** `docs/2026-12-25/walk-evidence/access-ux-metrics.json`, the six `access-*.png` screenshots,
`fresh-reset-seed-access.txt`, and `.dsh/scratch/2026-12-25-access-ux/final-gates.log` (the full gate log).

## Gates on `c846f251` (run, not copied)

- `pnpm verify` → **exit 0**: `check:contracts` 436 routes / 413 responders / 342 validated / 71
  unvalidated (wire 0); biome clean; `-r typecheck` all Done; deploy checks pass; Vitest **1133 files
  passed / 31 skipped, 8372 tests passed / 133 skipped**.
- `pnpm -r build` → **exit 0**.
- `pnpm check:surface` → **exit 0 (1783 files)**.

## W0 — fresh reset + seed

- `node .dsh/scratch/2026-12-25-access-ux/reset-db.mjs`: `schema reset: tables before=99 after=0`.
- `pnpm --filter @noname/server db:migrate` → exit 0; **28 migrations, 99 tables** (query on the fresh DB).
- `pnpm init:platform-accounts` → exit 0.
- `pnpm seed:demo` → first attempt **exit 1** while the dev stack was down (`API server not reachable at
  http://127.0.0.1:3300`); rerun once the stack was ready → **exit 0** (org `404294781938761764`,
  slug `yogastore`, demo users/roles, LLM providers existing=2 / models existing=2).
- `pnpm seed:admin-registry` → **exit 0**: panels created=30 published=30; routes created=41
  published=41; rerun unchanged=30/41.
- `pnpm seed:admin-language` → **exit 0**: 2 packs created (en-US, fr-CA); rerun unchanged=2.
- **Boundary:** the walk ran on the dev stack that another session had restarted at 11:40; its working
  tree also carried that session's uncommitted agent-review changes (contracts/agent.ts, the server review
  route and the agent workspace client). Those files are disjoint from Access and the Access walk does not
  execute them. The full gates above ran on clean `c846f251` before those edits. The stack's `dev:stack`
  process is not owned by this run; only the browser walk below and the seed evidence are.

## Walk results (Playwright, real DOM, real session, real API through the edge)

| Check | Result |
|---|---|
| 1440 px `/admin/settings/access` | page title **Access**; tab **People** active; document scroll width 1440 = viewport; `main` width **1216** (full content width, no 672/768 px right gutter); screenshot `access-1440-people.png` |
| Invite dialog | `Invite member` opens a dialog labelled **Invite team member**; focus lands on `invite-email`; Escape closes it and focus returns to **Invite member**; screenshot `access-1440-invite.png` |
| Teams tab | `/admin/settings/access/teams`; active tab **Teams**; **Team membership** card present; **Folders** card absent; screenshot `access-1440-teams.png` |
| Folder access tab | `/admin/settings/access/folder-access`; active tab **Folder access**; Team membership card absent; screenshot `access-1440-folder.png` |
| Old URLs | `/admin/settings/users` resolves to active tab **People**; `/admin/settings/scope` resolves to active tab **Folder access** |
| 375 px | page title **Access**; tab **People**; document/body scroll width **375** (no page-level horizontal scroll); `main` width 375; card width **343**; mobile **Open navigation** button is visible; it opens a dialog labelled **Admin navigation** containing one Access link; screenshot `access-375-people.png`, `access-375-nav.png` |
| Nav membership | admin sidebar shows one **Access** item; old **Team members**/**Content access** entries absent; access manager's nav has **Access**; editor's nav does **not** show Access |
| Console | no console errors and no page errors captured during the walk |
| Invite write path | The seeded Access manager's session opened the Access workspace; the invite drawer is the only write entry point. Creating an invite is covered by the lane/component tests; no invite was sent in this walk (keeps the shared demo roster unchanged). |

## Residuals (recorded, not hidden)

- **Fresh reset + seed is a release precondition** for the panel/route cutover: published admin panel/route
  rows are not retired by re-seeding alone. This walk used a fresh reset; an existing DB would keep
  `admin_users`/`admin_scope` beside the new Access route until the rows are retired/archived explicitly.
- **Invite/team role options still render raw auth role tokens** (`admin`, `editor`, `publisher`, …) in the
  legacy team controls; this predates L93 and is still not a flat spec label record.
- **Legacy direct pager fetch helpers** remain inside `ScopeAdminForm`/`TeamMemberDrawer`; not introduced by
  L93 and not in scope of the Access frame change.
- **Direct URL for a role without the route** was sampled while the SPA was loading (`Loading…`) for the
  editor; nav membership already excludes Access, and the manifest/permission gate is the authority. No
  Access content was exposed.
- The width probe measured the primary card at 1152 px at 1440 px viewport and 343 px at 375 px; the
  1440 px `mainWidth` is 1216. `access-ux-metrics.json` is the raw evidence.

## Verdict

L93's frame, tabs, legacy aliases, mobile drawer and permission-aware nav are **live-verified on the seeded
merged tree at 1440 and 375 px**. Full gates, production build and surface check are green on `c846f251`.
The run is closed; start any follow-up from the closure commit on `main`.

## Post-close follow-up — content-access writes

After this visual walk, a write check on Folder access found that the scoped Keto tuple shape was not
used consistently on the authorization **check** path (plus a slug-colon tenancy issue). This is
pre-existing auth-layer debt, not an L93 layout regression; the L93 frame/tabs/nav evidence above
stands. Folder-access writes and the resulting editor access are **not** live-proven on the current
`main`. See [`ACCESS-SCOPE-AUTHORIZATION-P0-P1.md`](ACCESS-SCOPE-AUTHORIZATION-P0-P1.md).
