# Admin shell UX closure — UX-GEN-01 + UX-GEN-02

Run `2026-12-26-admin-shell-chrome` (generation 4). Owner selected exactly two rows:
- **UX-GEN-01** — shell-owned top bar with search/commands, notifications and profile; page title
  stays in the page header.
- **UX-GEN-02** — sidebar icons, persisted collapse rail, persisted section collapse, and
  actionable-only counts for reviews and failed deliveries.

No grouping/label research implementation, no notification action-URL/category contract, no new
route, permission or DB schema change, and no other UX-GEN row was touched.

## Merged lane

| Lane | Rows | Merge commit / tag | Branch commits |
|---|---|---|---|
| L118 | UX-GEN-01, UX-GEN-02 | `ebcf0332` / `l118-merged` | `9bf5c26f`, `e3227b5a`, `5defc00f` |

Base before merge was `ff9bdc92`; main had advanced to `cc66c87a` (L116). The lane was rebased onto
that main before a clean `--no-ff` merge. A concurrent L119 merge landed afterward as `5006a4ba`;
the L118 closure docs landed as `aad81311`; the docs-only note about that concurrent merge follows.

## Reviews

Both mandatory reviewers ran targeted gates and returned findings; findings were fixed and
re-reviewed:

- **Standards:** verified `6fb1f649`; all P2s and the requested P3s closed. The final delta added
  icon backfill restricted to null icons, operator-icon preservation, and `REVISION_CONFLICT`
  recovery for concurrent seeds, with tests. No P1/P2 remained.
- **Spec/UX:** verified `0333029a` and the merged `ebcf0332`; all spec/UX findings closed. No new
  blocker. The only accepted residual is the P3 stale-queue-badge refresh behavior below.
- **Spec-driven plumbing:** flat shell labels in layout defaults + catalog schema + fr-CA pack +
  fixtures; no hardcoded TSX copy (guard green); no `fetch` in catalog components (reads are in
  shell hooks); no new admin nav list/static route; icons come from route `icon` metadata with a
  safe legacy fallback. The accepted hook-boundary exception is documented in the lane ledger.

## Gates on the merged revision

- `pnpm verify` — **exit 0**: contracts 446 routes / 423 responders / 352 validated / 71
  unvalidated (wire 0); biome clean; `pnpm -r typecheck` all Done; deploy checks 93 tests passed;
  Vitest **1195 files passed / 39 skipped, 9029 tests passed / 156 skipped**.
- `pnpm -r build` — **exit 0** (browser-sdk + server + client).
- Focused suites for the lane were green in the lane, including the shell/top-bar/hook/icon/storage
  tests, parent-failing proof on the base tree, and the seeding icon backfill/concurrency tests.

## Live walk

Full evidence and residuals: [WALK-ADMIN-SHELL-UX.md](WALK-ADMIN-SHELL-UX.md).
Screenshots: [walk-evidence](walk-evidence/).

- Stack restarted from the merged head with `pnpm dev:stack` (final readiness 36.6 s; API `:3300`,
  edge `:8787`, client `:5173` healthy). The final stack remains running.
- **UX-GEN-01 PASS:** top bar (Search, unread bell, profile) on tenant and platform admin pages;
  page title still in `AdminPageHeader`; command palette route search + actions + Enter navigation;
  real `Ctrl+K`; Escape returns focus to Search; Open notifications focus lands on the bell;
  unread 2 → mark one → 1 → mark all → 0, with DB `read_at` updates and read rows made
  non-interactive; profile identity/My account; SPA Open inbox.
- **UX-GEN-02 PASS:** 20 distinct sidebar SVG icons; 25/25 nav routes carry seeded icon metadata
  after `pnpm seed:admin-registry` (clean published routes backfilled, revision 4); rail 224 → 64 px
  and persisted across reload/new tab; Settings section collapse persisted by route-id key and
  restored; positive Agents and Integrations badges with accessible
  `"{label}, {count} needing attention"` names; zero review count produced no Agents badge.
- **375 px PASS (Playwright supplement):** viewport 375, no horizontal scroll, compact top bar with
  Search/bell/profile, `Open navigation` drawer with 20 links/icons and both badge names, `Ctrl+K`
  search, and Enter route navigation.
- Walk data setup: the demo tenant had no inbox, failed-delivery, or open-review records; temporary
  DB fixtures were used to exercise the positive paths and then removed. Post-walk checks confirmed
  all fixture rows (2 inbox items, 1 failed delivery, 1 task, 1 review request) were gone. The
  registry seed change itself is persisted (25 icons backfilled at revision 4) and was intended.
- Console: two 403s for the unrelated pre-existing `/api/capabilities/commerce.orders.search`
  dashboard probe; no page errors and no other console errors.

## Accepted residuals / not proved live

1. **Queue badges refresh timing:** `useAdminWorkQueueCounts` refreshes on mount, active-route
   change and window focus, not immediately after an own-page review/retry mutation. P3 accepted;
   no false-positive counts are shown (failed refresh retains the last known value; errors are not
   turned into zeros).
2. **No aria-live region** for asynchronously arriving badge counts; counts are in each link's
   accessible name and in the visible badge. P3 accepted.
3. **Notification load/write failure UI** was verified by unit tests, not by forcing a network
   failure in the live browser.
4. **Sign-out** was present in the profile menu and covered by unit tests; not clicked live so the
   shared browser session was preserved.
5. A few existing account/admin route literals remain in the shell component (the notification
   inbox path and account-route detection). No new admin route was introduced.
6. The browser sidebar tabs were closed by the desktop session after the walk; the final stack is
   healthy and no synthetic walk data remains in the dev DB.

## State

- Run `2026-12-26-admin-shell-chrome` complete.
- Live state archived to
  `docs/progress/run-state-snapshots/2026-12-26-admin-shell-chrome-close.json`; the stale-before-run
  snapshot is `2026-12-26-stale-before-admin-shell-chrome.json`.
- `.dsh/runs/2026-12-26-admin-shell-chrome` and the run scratch directory are removed after the
  snapshot commit; `.dsh/current-run` records the closed run.
- Lane L118 worktree `C:\Workspace\noname-lane-L64` is merged and tagged; main is pushed to origin.
