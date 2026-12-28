# Walk — admin navigation RFC Phase 1 final cutover (L142)

**Row:** `RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT` / L142.
**Walk session:** `W-20261228-001` → `WS-20261228-001` (queued with `--fresh-reset`, claimed by
environment lease holder `lead/2026-12-26-admin-ux-rollout`, DSH sidebar browser).
**Date:** 2026-12-28 (America/New_York).
**Stack:** `d44dea80` · generation 7 · fresh reset actually run (`bun run env reset --yes` via the
environment lease) — 31 panels / 42 routes, `navigation_menu` content type, `admin.sidebar` and
`admin.profile` created and published, 2 language packs. Stack stayed healthy through the walk.
**Browser:** the DSH sidebar browser (540×741), signed in as tenant admin `admin@zitadel.localhost`,
then as the no-commerce `flags@zitadel.localhost` staff user and platform operator
`operator@noname.localhost`.
**Pre-walk gates:** `bun run verify` on `d44dea80` from main — **9,477 pass / 159 skip / 0 fail**,
lint/format clean, all typecheck packages exit 0; `bun run build` — all builds exit 0
(`.dsh/scratch/2026-12-26-admin-ux-rollout/verify-l142-main.log`, `build-l142-main.log`).

## Results

| Check | Result | Evidence |
|---|---|---|
| Fresh reset+seed recreates navigation | **PASS** — `seed:admin-registry` logs `navigation content type navigation_menu: created` and `admin.sidebar`/`admin.profile` created and published. DB query found exactly two live published `navigation_menu` documents (one per menu id). | reset log; DB query |
| Manifest-driven tenant menu | **PASS** — tenant admin `/api/admin/manifest` returned 200 `orgType: tenant`, `navigation.menus` = `admin.sidebar` + `admin.profile`; the sidebar tree has unlabelled primary group (home/routes/content/forms/workflows/layout/orders) plus Settings/AI/Observability; no account node anywhere in `admin.sidebar`; profile has `account` → My account. | manifest JSON in session; rfc-nav-sidebar.png |
| Manifest-driven platform menu | **PASS** — platform `/api/admin/manifest` returned 200 `orgType: platform`; only `platform` group with console/admin-panels/llm/fallback links and profile `platform.account`. | manifest JSON; rfc-nav-platform-console.png |
| Sidebar/profile UI | **PASS** — tenant sidebar shows no Account group and all expected links; profile menu contains My account once, Open site, Sign out; tenant has Orders. Platform sidebar/profile show platform only (My account + Sign out; no tenant actions). | rfc-nav-sidebar.png, rfc-nav-profile-menu.png, rfc-nav-platform-console.png |
| Both account URLs | **PASS** — `/admin/settings/account` opened from the profile menu; `/admin/platform/account` opened for the platform operator. | rfc-nav-tenant-account.png, rfc-nav-platform-account.png |
| Orders by permission | **PASS** — tenant admin sees Orders; `flags@zitadel.localhost` (no `commerce:orders_view`) sees Dashboard + Observability/Feature flags only, with no Orders link. Commerce extension-uninstalled case is covered by L140/L142 manifest/seed tests (not toggled live). | rfc-nav-flags-user-no-orders.png |
| Label packs by node id / no resurrection | **PASS** — switching the tenant admin's display language to fr-CA produced French sidebar group/link labels (Tableau de bord, Contenu, Commandes, PARAMÈTRES, OBSERVABILITÉ, etc.). A `flags` user in fr-CA still had no Orders (`Commandes`) link although the pack has a label for it — a pruned route cannot be resurrected by a pack. Display language restored to platform default. | rfc-nav-fr-ca.png, rfc-nav-flags-fr-ca.png |
| Route manager has no nav fields | **PASS** — `/admin/routes` → route editor exposes Path, Locale, Layout, Content entry (searchable picker), Save; no Section/Order/Icon/Nav/Profile-menu fields or columns. | rfc-nav-route-manager.png |
| Malformed tree fails closed | **PASS (live)** — temporarily corrupted one published shared `admin.profile` menu node via DB (backup saved in scratch); `/api/admin/manifest` returned **400 `INVALID_NAVIGATION`** with `menus[1].nodes[0].kind: menu node kind must be 'group' or 'link'`; restored the publication backup and the manifest again returned 200 with both menus. | session transcript; live 400 response |
| Anti-lockout seed assertion | **PASS** — L142's seed test asserts the platform operator `admin.sidebar` → Platform group → `platform.admin-routes` link and seeded route id; live platform sidebar shows Admin panels & routes. | tests + rfc-nav-platform-console.png |
| Phase 2/3 | **Not claimed** — no navigation editor, guarded menu write validation, or tenant/site menu targets exist in this phase. | lane ledger |

## Coverage notes / residuals

- The commerce extension **uninstalled** state was not toggled in the live environment; the
  permission-pruned path was walked and the extension-absent path is covered by the L140/L142
  manifest/seed tests. `orders` route/panel behavior is unchanged.
- Route sort title/id tie-breakers and cross-menu duplicate validation are unit-tested; the live
  manifest exercise proved canonical menu ordering (`admin.sidebar`, `admin.profile`) and fail-closed
  malformed parsing.
- The temporary malformed publication was restored exactly; the walk left the seeded state clean.
  DSH tab's temporary flags-user fr-CA preference was restored to platform default.
- The earlier RFC lane plan's Phase 2 navigation editor/anti-lockout write guard and Phase 3
  tenant/content menus remain owed by design.

## Evidence files (`docs/2026-12-28/walk-evidence/`)

`rfc-nav-sidebar.png`, `rfc-nav-profile-menu.png`, `rfc-nav-tenant-account.png`, `rfc-nav-fr-ca.png`,
`rfc-nav-route-manager.png`, `rfc-nav-flags-user-no-orders.png`, `rfc-nav-flags-fr-ca.png`,
`rfc-nav-platform-console.png`, `rfc-nav-platform-account.png`.
