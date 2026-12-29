# Walk — UX-GEN-06 shared full-width admin page frame

**Row:** `UX-GEN-06` (L145 page-frame work).
**Walks:** `W-20261228-005` / `WS-20261228-005` **passed** at `9fa4d2de`; final rerun
`W-20261228-006` / `WS-20261228-006` **passed** at `56074db4`.
**Commits:** `9fa4d2de` frame/slots, `56074db4` Layouts/Content action migration
(coordinator direct implementation; no worker agent).
**Stack:** final `56074db4` · generation 15 · fresh reset actually run
(`bun run env reset --yes`) at `56074db4` — 31 panels / 42 routes, both navigation menus, 2
admin language packs, stack healthy.
**Browser:** Playwright headless Chrome fallback (DSH sidebar browser tools not exposed in this
session).

## Owner decision

The owner decided the admin page-width policy after the OSS research: **one width for every admin
page — the full available canvas** — with no reading mode, no page-kind classification and no
1600px cap for now. The earlier research recommendation (wide/reading split) was superseded by
this decision.

## What shipped

- `AdminShell` owns one `data-admin-page-frame="full"` frame, wrapping the page header and content
  together for every tenant and platform admin route.
- `AdminPage` no longer chooses a width (`wide`/`reading` removed); it is a full-width content stack.
- Page-level `max-w-*` caps were removed from the admin page roots/cards. Deliberately local
  widths remain for prose paragraphs, dialogs, small inputs and nested scope sub-sections.
- New `AdminPageActions` and `AdminPageToolbar` portals put page-owned controls in shell slots:
  - header actions: `New route` on Routes; `Refresh` on dashboard, review queue, traces and
    analytics (with Previous/Next page); `New workflow`/`Refresh` on Workflows; `New route`/`New
    panel` on the platform admin-panel manager; onboarding/maintenance/refresh controls on platform
    tenants; `New layout` on Layouts; `New entry` on Content entries.
  - toolbar: the Routes search/filter form and the Content entries search/type/folder filters are
    rendered in the shell toolbar slot under the header.
- Pages rendered outside the shell keep their action content inline; the shell is the only width
  owner. Page components still own their handlers/local state and the server still authorizes
  actions.

**Evidence (tests):**
- Full client suite: **1,685 pass / 0 fail** across 234 files; client typecheck exit 0.
- New shell tests cover the full-width frame, header/toolbar portal placement, and the same frame
  for the platform console; page-chrome guards prevent page components from reintroducing a
  page-level width.
- Batched wave gate at `9fa4d2de`: `bun run verify` — **9,514 pass / 159 skip / 0 fail**, lint
  `No problems in 3117 files`, all 3187 files formatted, all typechecks exit 0; `bun run build` all
  builds exit 0. Logs: `verify-l145-frame-main.log`, `build-l145-frame-main.log`.
- Final wave gate at `56074db4`: `bun run verify` — **9,514 pass / 159 skip / 0 fail**, lint/format
  clean, all typechecks exit 0; `bun run build` all exit 0. Logs: `verify-l145-frame-final.log`,
  `build-l145-frame-final.log`. A client parallel shard hit the known 15s encoding-guard timeout
  once; that file passed isolated in 4.87s and the final full verify passed it.

## Live results

All inspected tenant pages at 1440px rendered a **1216px** frame (available content area = 1440
minus the 224px sidebar); header and content scroll region were both exactly 1216px. No horizontal
overflow (`document.scrollWidth === innerWidth`).

| Page | Frame/header/content | Header actions | Toolbar | Result |
|---|---|---|---|---|
| `/admin` Dashboard | 1216 / 1216 / 1216 | `Refresh` | none | PASS |
| `/admin/routes` Routes | 1216 / 1216 / 1216 | `New route` | search/status/layout/locale filters | PASS |
| `/admin/settings/auth` Auth settings | 1216 / 1216 / 1216 | none (save is local form action) | none | PASS |
| `/admin/settings/agents/review` Review queue | 1216 / 1216 / 1216 | `Refresh` | none | PASS |
| `/admin/workflows` Workflows | 1216 / 1216 / 1216 | `New workflow`, `Refresh` | none | PASS |
| `/admin/settings/traces` Traces | 1216 / 1216 / 1216 | `Refresh` | none | PASS |
| `/admin/settings/analytics` Analytics | 1216 / 1216 / 1216 | `Previous page`, `Next page`, `Refresh` | none | PASS |
| `/admin/settings/account` My account | 1216 / 1216 / 1216 | none (save is local form action) | none | PASS |
| `/admin/content` Content entries | 1216 / 1216 / 1216 | `New entry` | search/type/folder filters | PASS |
| `/admin/layout` Layouts | 1216 / 1216 / 1216 | `New layout` | none | PASS |
| `/admin/orders` Orders (extension) | 1216 / 1216 / 1216 | none | none | PASS |

- **Mobile:** `/admin/routes` at 375px had frame/header/content all **375px** with no horizontal
  overflow; the frame and actions are present in the narrow shell.
- **Platform:** `/admin/platform`, `/admin/platform/admin-routes`, `/admin/platform/onboarding`
  and `/admin/platform/account` all rendered the same 1216px frame with header/content aligned.
  Header actions: tenants (`Onboard a tenant`, release controls, `Backfill existing`,
  `Repair notification templates`, `Refresh`); admin routes (`New route`). Onboarding/account have
  no header actions (their save/submit stays local).
- No page errors and no tenant console errors. One pre-existing platform background fetch
  (`/api/platform/tenants/…/provisioning`) returned 404 on the tenant console; it is not caused by
  the page-frame change and did not affect rendering.

Screenshots: `l145-frame-admin-routes.png`, `l145-frame-admin-auth.png`,
`l145-frame-admin-review.png`, `l145-frame-mobile-routes.png`,
`l145-frame-platform-tenants.png`, `l145-frame-platform-admin-routes.png`.
Session output: `.dsh/scratch/2026-12-26-admin-ux-rollout/l145-frame-walk.out` (`9fa4d2de`) and
`l145-frame-walk-final.out` (`56074db4`).

## Final rerun at `56074db4`

After the first walk, two more standalone page-level primary actions were routed through the
shared slots without changing the frame width: Layouts `New layout`, and Content entries `New
entry` with its `ContentEntryToolbar` filters. `W-20261228-006` / `WS-20261228-006` passed on a
fresh-reset `56074db4` generation-15 stack: all inspected tenant/platform frames stayed
frame/header/content 1216px at 1440, mobile Routes 375px with no horizontal overflow, Layouts
header action `New layout`, Content header action `New entry` + toolbar filters present, platform
pages unchanged, and no page errors (the pre-existing provisioning 404 remained).

## What remains

- `UX-GEN-04` (Routes/Layouts/Content mental-model headers and cross-links) is still open and is
  the only remaining L145 row.
- UX-GEN-06’s page frame, full-width policy, header-action slot and toolbar slot are implemented
  and verified. Pages whose create/edit actions are embedded forms or local save footers keep them
  in content (the shared slot is available; Polaris allows the primary action in content when that
  flow is better). No reading-width mode or page-kind map exists by owner decision.
