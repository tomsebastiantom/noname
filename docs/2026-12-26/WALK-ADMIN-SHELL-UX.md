# Live walk — admin shell top bar and sidebar chrome (UX-GEN-01 + UX-GEN-02)

**Run:** `2026-12-26-admin-shell-chrome` (generation 4).
**Merged code:** `main` at `ebcf0332` (L118 lane `5defc00f`, rebased from `ff9bdc92` onto
`cc66c87a`); tag `l118-merged`.
**Identity:** tenant admin `admin@zitadel.localhost` on `http://yogastore.localhost:5173`
(org `404294781938761764`, user `404321864576401444`).
**Evidence:** DSH sidebar browser at 1035/1151 px; headless Playwright at 375 px; screenshots in
`docs/2026-12-26/walk-evidence/`; DB probes on the disposable dev `app` database.

## Gates on the merged revision

- `pnpm verify` — **exit 0**: contracts 446 routes / 423 responders / 352 validated (wire 0);
  biome clean; `pnpm -r typecheck` all done; deploy 93 tests; Vitest **1195 files passed / 39
  skipped, 9029 tests passed / 156 skipped**.
- `pnpm -r build` — **exit 0**; Rspack emitted two pre-existing size warnings (vendor/admin/main/editor
  large assets). Browser SDK `import.meta` warning is pre-existing.
- Reviews: round 1 Standards + Spec/UX found no P1; all P2/P3 except the accepted badge-refresh
  residual were closed and rechecked. Standards signed off on `6fb1f649`; Spec/UX signed off on the
  UI at `0333029a` and confirmed the delta after it was only the icon-backfill safety change.
- Stack restart from the merged head: `pnpm dev:stack` (final run ready in 36.6 s; API `:3300`,
  edge `:8787`, client `:5173` all `/ready` 200). Two earlier takeovers failed because a stale edge
  listener owned `:8787`; after it was freed, the stack came up cleanly. This was stack lifecycle,
  not a product failure.

## Install / data preparation (disposable dev DB)

- `pnpm seed:admin-registry` — **exit 0**: backfilled **25** route icons (only `icon: null` routes),
  published them at revision 4, and left all other presentation edits intact. DB check after:
  **25/25** nav routes on the platform registry have a non-null icon. `seed:admin-registry`
  summary: panels updated 0, routes updated 25, published 25, unchanged 17.
- The demo org initially had **0** inbox items, **0** failed deliveries, and **0** open review
  requests, so the positive-count paths would have been indistinguishable from a broken empty read.
  Temporary fixtures were inserted, walked, and then removed:
  - inbox `6f4f4b7e-2e1d-4a5e-9d0e-000000000101` ("Admin shell walk: draft ready") and `...102`
    ("Admin shell walk: run finished");
  - failed delivery `6f4f4b7e-2e1d-4a5e-9d0e-000000000201`;
  - completed review task `6f4f4b7e-2e1d-4a5e-9d0e-000000000301` plus open review request
    `...302` in the same org.
  Post-walk DB check: all four fixture groups are absent (inbox 0, delivery 0, request 0, task 0).
- The fixture review queue was confirmed by `/api/agents/reviews` returning one entry
  (`canReview: true`, `drafts: []`). It proved the badge count; the Agents review detail screen is
  outside these two rows.

## Result

### UX-GEN-01 — shell top bar, search, notifications, profile

| Check | Result |
|---|---|
| Top bar on desktop | **PASS** — `/admin/settings/ai` at 1035 px: top `<header>` text was `Search / 2 / ZA`; the page title/description were in `AdminPageHeader` below, `h2` count 1, and the top bar did not contain `AI & LLM`. Dashboard and account pages used the same shell. Platform `/admin/platform/llm` also rendered `Search`, notifications and profile. |
| Page title | **PASS** — title remains in the page header; no title was duplicated by the top bar. The page's own pre-existing duplicate card title (where a panel renders it again) was not introduced by this change. |
| Search trigger / palette | **PASS** — clicking `Search` opens a dialog labelled `Search pages and actions`; placeholder `Search pages and actions…`; groups `Go to` / `Actions`; route options and `Open notifications` / `Toggle navigation` / `Sign out` actions present. |
| Search route navigation | **PASS** — typing `Integrations` filtered the palette to that route; activating it navigated to `/admin/settings/integrations` and closed the dialog. Playwright at 375 px: `Control+k` opened the palette, typed `Integrations`, `Enter` navigated to the same URL. |
| Escape / focus | **PASS** — Playwright: focus starts on the palette input; `Escape` closes it and focus returns to the `Search` button. DSH: Escape on the notification popover returned focus to the `Notifications` button. |
| `Open notifications` action | **PASS** — DSH real click: palette closed, notification popover opened, focus landed on the `Notifications` bell button. |
| `Toggle navigation` action | **PASS** — activating it collapsed the desktop rail (aside 224 → 64 px, localStorage true) and returned focus to the Search trigger on a desktop width. On 375 px the same action is designed to open the navigation drawer; the drawer path itself was walked via `Open navigation`. |
| Notifications: unread/list | **PASS** — with two unread fixture rows, the bell's accessible name was `Notifications, 2 unread`; the panel listed both titles and bodies and exposed per-row `Mark as read` actions. |
| Notifications: mark one / mark all | **PASS** — marking "draft ready" changed the bell to `1 unread`, left the read row non-interactive, and kept the other row actionable. `Mark all read` then changed the bell to `Notifications`, removed all row buttons, and DB `read_at` was non-null for both rows after the walk. No optimistic claim: success was followed by an authoritative unread/list refresh. |
| Notification failure paths | **Not induced live** — unit tests cover load failure vs write failure, mutation retry, duplicate activation guard, and server reconciliation (`useAdminShellNotifications.test.tsx`, `AdminTopBar.test.tsx`). |
| Open inbox | **PASS** — the panel's `Open inbox` link navigated in-SPA to `/account/notifications` (no full reload path), which rendered the account inbox. |
| Profile | **PASS** — the avatar menu shows `ZITADEL Admin`, `admin@zitadel.localhost`, `admin`, `My account`, and `Sign out`; `My account` navigated in-SPA to `/admin/settings/account`. Sign-out was not clicked (unit tests cover the logout action) to keep the shared browser session. |
| 375 px top bar | **PASS (Playwright)** — viewport 375; document/body scroll widths 375 (no horizontal page scroll); Search, bell, profile, and `Open navigation` all had non-zero rendered boxes. Header text was `Noname` + initials (compact); page title remained `Dashboard`. |

### UX-GEN-02 — icons, rail, persisted sections, work-queue badges

| Check | Result |
|---|---|
| Route icons | **PASS** — 20 sidebar links rendered SVG icons; 20 distinct route-icon paths were observed (including the storefront link). Seed/backfill DB check: 25/25 nav routes on the platform registry have non-null icon metadata. |
| Desktop collapse rail | **PASS** — `Collapse navigation` changed the aside from 224 to 64 px, swapped to `Expand navigation`, wrote `noname:admin-shell:sidebar-collapsed=true`, and icon-only links kept accessible names/tooltips. Reload and a freshly opened/login tab kept the collapsed rail (localStorage persists per origin). |
| Section collapse + persistence | **PASS** — `Settings` collapsed (`aria-expanded=false`), hid its links (Integrations/Access/etc.), and persisted across reload. The persisted value contains route UUIDs, not the localized section label. Reopening restored the links. |
| Shared section state | **PASS** — unit tests prove desktop/mobile share the shell-owned closed-section state; 375 px Playwright found `Settings` expanded in the mobile drawer. |
| Failed-delivery badge | **PASS** — with the real overview read returning `deliveries_failed: 1`, the Integrations link's accessible name was `Integrations, 1 needing attention` and visible text included `1`. After the fixture was removed, no synthetic zero was left. |
| Review badge | **PASS** — with the temporary open review request, the Agents link's accessible name was `Agents, 1 needing attention` and visible text included `1`. With the real empty review queue before/after, the badge was absent (no invented zero). |
| Zero/absent badge | **PASS** — `AdminNav` test covers a zero count (no aria-label, no badge element); queue tests cover empty/denied/absent-manifest reads. |
| 375 px drawer | **PASS (Playwright)** — `Open navigation` opens `Admin navigation` dialog; 20 links, 20 SVG icons, both fixture badge aria labels (`Agents, 1 needing attention`, `Integrations, 1 needing attention`) were present; `Settings` was expanded. |
| Badge refresh limitation | **Accepted residual** — counts refresh on mount, active-route change and window focus, not immediately after a review/retry mutation on the same page. Not part of these two rows' acceptance; recorded in the ledger. |

## Evidence files

- `docs/2026-12-26/walk-evidence/admin-shell-topbar-desktop.png`
- `docs/2026-12-26/walk-evidence/admin-shell-notifications-unread.png`
- `docs/2026-12-26/walk-evidence/admin-shell-rail-collapsed.png`
- `docs/2026-12-26/walk-evidence/admin-shell-section-collapsed.png`
- `docs/2026-12-26/walk-evidence/admin-shell-both-badges.png`
- `docs/2026-12-26/walk-evidence/admin-shell-375-desktop.png`
- `docs/2026-12-26/walk-evidence/admin-shell-375-drawer.png`

The in-page screenshots are DOM-rendered captures (the built-in browser reported "rendered in-page
from the DOM, not a pixel capture" for the desktop captures); the DOM, accessible names, localStorage
and API/DB observations above are the primary assertions.

## Honest residuals / environment notes

- Console had two **403** responses for the pre-existing dashboard capability probe
  `/api/capabilities/commerce.orders.search`; no other console errors and no page errors were
  captured. This capability probe is unrelated to the shell change and was not changed by L118.
- The positive inbox, failed-delivery and review counts were induced with temporary dev-DB fixtures
  because the demo tenant had no such data. All fixtures were removed and verified absent after the
  walk; the badge/list logic itself is exercised by the real endpoints and the merged tests.
- Notification write-failure/retry UI was not reproduced with a forced network failure live; unit
  tests cover the split load/write errors, mutation retry and duplicate guard.
- The desktop session closed the sidebar browser tabs after the walk; the final stack is healthy and
  no fixture data remains.
- Real page-title duplication observed on some panels is pre-existing panel chrome, not caused by
  the shell top bar; the top bar itself contains no page title.
