# Walk — admin UX wave 0 (L130 shell consolidation + L131 safety dialogs)

**Date:** 2026-12-27 (America/New_York).
**Merged commits:** L130 `3d0d34cf` (tag `l130-merged`), L131 `9cf77d16` (tag
`l131-merged`), plus CLI Bun-build unblock `4709239d` (tag `l136-merged`).
**Fresh DB reset:** Bun schema reset dropped 102 tables → 0, then `bun --filter @noname/server
db:migrate`, `bun run init:platform-accounts`, `bun run seed:demo`, `bun run seed:admin-registry`
(panels created 31 / routes created 42), `bun run seed:admin-language` (2 packs), and
`bun run seed:demo:commerce`.
**Stack:** Bun `dev:stack`, API/edge/client ready; `XDG_CONFIG_HOME` was pointed at this run's
scratch because Wrangler hit EPERM writing its AppData registry/logs from the Bun child. Remote
Postgres was used via the root `DATABASE_URL` (the package-local server `.env` has a stale localhost
URL; the process env override was required for `db:migrate`/seeding).

## Gates

- `bun run verify` on the merged L130+L131 code (plus concurrent docs head) — **exit 0**:
  **9219 pass / 159 skip / 0 fail**, **9378 tests across 1239 files**; contracts, lint, format,
  typecheck included.
- `bun run build` failed on `@noname/cli` because Bun bundled `playwright-core`'s optional
  `chromium-bidi` requires; fixed by `--packages external` in `packages/cli/package.json` (L136,
  merged `4709239d`) and re-run — **exit 0**. The CLI help smoke still works.
- Scoped lane gates and parent-failing evidence are in `docs/progress/L130.md` and
  `docs/progress/L131.md`; review findings were delta-verified by both reviewers.

## Live walk (DSH sidebar browser, viewport 600×772; new tabs on `yogastore.localhost:5173`)

| Check | Result |
|---|---|
| Dashboard | **PASS** — the old personal notifications block is gone; the page lists dashboard setup/metrics only. Top bar has Search, Notifications, profile/ZA; page title is still `Dashboard`. |
| Sidebar drawer (mobile) | **PASS** — `Open navigation` opens `Admin navigation` with navigation links only: no storefront link, no Sign out, no Sign in; Account still links to My account. |
| Profile menu | **PASS** — `ZITADEL Admin`, `admin@zitadel.localhost`, `admin`; `My account`, `Open site ↗`, `Sign out`. The sidebar no longer owns storefront/sign-out. |
| Notification bell footer | **PASS** — empty notifications state plus a single `Notification settings` link to `/admin/settings/account`; no storefront link. |
| My account | **PASS** — personal `Notification preferences` with flat channels (Email, SMS, Push, In-app), time zone and existing identity/password/language cards; no link out to `/account/communication-preferences`; no storefront chrome. |
| Integrations | **PASS** — tabs are `Email & delivery`, `Webhooks`, `External OAuth`; `In-app inbox` is absent. |
| Admin overview contract | **PASS** — `/api/admin/overview` 200 and response has neither `notifications` nor `notificationsState`; the server no longer reads the personal inbox for the dashboard. |
| Site-domain rename | **PASS** — entering `yogastore-walk` then `Save domain` shows `Confirm site address`, current `http://yogastore.localhost:5173` → new `http://yogastore-walk.localhost:5173`, the old-address-stops warning, and the confirmation heading receives focus. `Cancel` dismisses; DB slug remained `yogastore`. |
| Orders page | **PARTIAL live** — fresh demo has no orders, so the consequence dialog could not be opened in the browser; the page renders its empty state. Dialog behavior, focus/inert/Tab/Escape, zero/invalid refund, cross-order draft reset and seed-title migration are covered by the lane tests (24 pass/0 fail focused; broader review suites pass). |
| Fresh reset/seed result | **PASS** — new `admin_account` prefs card and cleaned `admin_integrations` spec appeared on a fresh DB; `admin_language` fr-CA pack and `admin_registry` routes/panels fresh at revision 2. |

Evidence screenshots: `docs/2026-12-27/walk-evidence/`:
`admin-ux-dashboard-no-notifications.png`, `admin-ux-profile-menu.png`,
`admin-ux-account-notification-prefs.png`, `admin-ux-integrations-no-inbox-tab.png`,
`admin-ux-notification-settings-link.png`, `admin-ux-site-domain-confirm.png`.

## Residuals / coordination notes

- The fresh reset requirement is a release precondition for existing DBs: seed evolution does not
  remove retired Integrations elements or synthesize the new account prefs card.
- Orders dialog live verification is owed until an order exists in the demo/commerce data; fresh
  demo seeding creates no orders. The lane's parent-failing tests cover the P1 refund/zero,
  cross-order and modal behaviors.
- `bun run build` exposed an unrelated migration build defect in `@noname/cli`; L136 fixes it with
  minimal packaged externalization, not a product behavior change.
- The Bun stack needed `XDG_CONFIG_HOME` redirected for Wrangler in this environment; the remote
  root `DATABASE_URL` must override the stale package-local server `.env` for direct DB commands.
- Top-bar proposal items not implemented by these four rows: full `/admin/notifications` inbox page,
  platform `Open site`/preferences (platform profile remains context-aware), and notification action
  URL contract. CommsInboxAdmin remains registered but unreachable after fresh seed.
- The 600 px DSH run did not capture console errors; no browser console capture was taken for this
  wave. The agent tests and scoped review gates ran under Bun.
