# Locale onboarding & admin-UI language — closure

Run `2026-12-24-locale-onboarding` · RFC
[RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE](../2026-12-23/RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md) (approved) ·
Plan [LOCALE-ONBOARDING-LANE-PLAN](LOCALE-ONBOARDING-LANE-PLAN.md) · Walk
[WALK-LOCALE-ONBOARDING](WALK-LOCALE-ONBOARDING.md) · Evidence [walk-evidence/](walk-evidence/).

## Outcome

M0–M4 are implemented, reviewed, merged and live-walked on a fresh reset+seed:

- **M0 core (L1):** supported site-locale registry (13 tags + autonyms), nullable `defaultLocale` with no live `en-US`
  synthesis, `SiteLocaleSettingsService.initialize` (unset-only, explicit slug claim via the site-domain chain,
  preserves stored policy), signup `{email, slug, defaultLocale}` carry + `site_locale` provisioning step, platform
  create requiring `defaultLocale` + optional `inviteeEmail`, `PublicSiteReadiness` as the single readiness authority
  on edge schema / storefront content / redirects / worker HTML + `resolve`, proven-only exemptions (`/f` gated),
  seed steps (`platform → demo-locale → demo-directory → demo-verify → llm`), echo writers stopped.
- **M1/M2 UI (L2):** SignupForm required default select with 13 autonyms + all wire calls in
  `core/actions/signup.ts`; resumable one-shot verification (persisted pending token, idempotent/remount-safe,
  polling → ready, `loginUrl` `/login?redirect=%2Fadmin`); platform **Onboard a tenant** panel/route
  (`admin_platform_onboarding`, platform, `nav:false`, `releases:platform_write`) with slug/default/invitee,
  provisioning-read result (steps, confirmed default, invite `emailQueued`), **Refresh status**, Languages deep link,
  Back to tenants; inline slug create replaced by the onboarding link; `?tenant=` opens Languages;
  `SiteLocalesForm` autonym picker + unconfigured initial-set + guided default migration + 404/redirect policy;
  platform disclosure localized from `manifest.adminLanguage.siteLocalesLabels`.
- **M3 admin language (L3):** strict pack schema keyed `admin_route.<key>` / `admin_panel.<key>` (behaviour/scope/
  value-default props excluded), state/platform DTOs and GET/PUT routes (`/api/admin/language`,
  `/api/platform/admin/language`), optional manifest `effectiveAdminLocale`/`adminLanguage`/`shell`, pure resolver
  (preference → platform fallback → base; per-key fallback; explicit en-US preference does not inherit fallback;
  stale preference ignored; merge-aware section consistency), semantic pack validator, manifest merge after
  projection (seed keys internal, never serialized), `platform:admin_language_manage` (platform-only), tables +
  migration `0026_admin_language.sql` (on `0025`), `admin_account_language`,
  `admin_platform_language`, `admin_platform_language_settings` panels/routes, client
  `AdminLanguageForm`/`PlatformAdminFallbackForm`, refresh event + cache invalidation + shell overlay,
  `seed:admin-language` CLI, `admin-language-packs/{en-US.json (base), fr-CA.json (pilot)}`.
- **M4 data:** pilot `fr-CA` covers shell 10, routes 39, full language panels, onboarding 53+2 behaviour paths,
  `admin_site_locales` 53/53, full `admin_platform` 107/107 (Tenants 55 + Schedules 52), placeholder parity across
  506 shell/route-title/panel-prop override strings; owner drop-in directory
  `packages/seeding/src/profiles/platform/admin-language-packs/` + `pnpm seed:admin-language` (idempotent; extra
  owner packs accepted); partially translated other panels/untranslated keys = owner-data boundary (D13).

Contract snapshot: **436 routes / 413 responders / 342 validated / 71 unvalidated**, 0 wire-named declarations
outside `@noname/contracts`. Migration `0026` only (+ `drizzle/meta/0026_snapshot.json`, `_journal.json`); fresh
migrate = 27 migrations, 98 tables, new tables `admin_language_packs`, `admin_user_preferences`,
`platform_admin_settings`, new columns `tenant_signups.default_locale`, `tenant_provisioning.default_locale`.

## Commit graph (local main; pushed at close)

- Round 1 merged & pushed earlier: `852425f7` L1, `994e3f72`/`71df0478` L2, `16e3b342` ops OIDC app,
  `b62fe553`/`6fd777e2` docs, `975e4b02` L3 merge, `07748399` platform-accounts no-change tolerance,
  `5715dc4a` walk-round-1 ledger.
- Walk-fix rounds (on `07748399` bases):
  - L1 `92459212` (code `baf797b8`: slug site-init, `ensureOrg` re-search, admin login URL, `emailQueued`) →
    `a4252dfa` (code `eee573a0`: site-domain `claim` chain, invite host from current slug, `emailQueued:false` no
    mailer, create slug normalization) → `2b3db160` (code `5912a5cd`: caller-aware `/domain` endpoint, stale-record
    reconvergence, invite fallback log) → `e4ea69d5` (code `90ca08a3` grant read-back retry + `66cde127` org-scoped
    session lookup). Merged `ea180ebb`, `2e32b219`, `011ae893`, `f74ef56e`.
  - L2 `7e51566f` (code `e332e115`: signup verify resume, Refresh status, `emailQueued` copy, localized
    disclosure; docs `fd6d11bd`). Merged `43902f02`.
  - L3 `83593235` (code `90b083e9`: current-language notices, manifest `siteLocalesLabels`, rogue-key filter,
    placeholder parity, pilot expansion + L2 adaptation; docs `2f9ae210`/`649c71ad`). Merged `07d99678`/`e03c5220`.
- **Final code head:** `f74ef56e` + closure docs commit (this file, WALK, WALKS, evidence, snapshot, ledger).
- Fresh DB reset + seed and the final walk were performed on `f74ef56e` (stack restarted by the owner from the final
  main; worker hot-reload limitation noted below).

## Reviews

| Round | Reviewer | Verdict | Notes |
|---|---|---|---|
| L1 round 1 | Spec/DDD + Standards | PASS / PASS (P1s fixed round 1) | residual exempt-URL fallback bypass fixed in `31c47749` |
| L2 round 1 | Spec/DDD + Standards | PASS WITH FIXES → delta PASS WITH FIXES → micro | fixes: self-invite/operator, copy, labels, wire moves |
| L3 round 1 | Spec/DDD + Standards | PASS WITH FIXES → delta PASS | `segment`/`richTextLinkDefault`/`eventTypesDefault` excluded; merge-aware sections; drop-in pack tests; doc counts |
| Walk-fix round 1 | L1 Standards + Spec | PASS WITH FIXES (2 P2 + 1 P3; 2 P1 + 3 P2) | fixed in `eee573a0`/`2b3db160`; re-reviewed PASS WITH FIXES → micro `5912a5cd`/`2b3db160` fixed 2 P2 + 3 P2 (caller-aware `/domain`, stale-record reconvergence, fallback test, doc cleanup) |
| Walk-fix round 1 | L3 Standards + Spec | PASS WITH FIXES (2 P2; 1 P2 + 2 P2) | fixed in `2f9ae210`/`649c71ad` (rogue-key test, `{placeholder}` parity, `emptyLabel` `{type}`, 501→506, section G counts) |
| L2 walk-fix | lane tests + L2 self-check | gates green except expected L3-pack red until adaptation | adaptation by L3 (`90b083e9`); L2 verified 53 onboarding / 55 Tenants / 53 siteLocales match |
| L1 round 2 (walk round 2) | walk evidence + focused tests | `attempts:1` verified live on `walk-fr3`; first-admin boundary recorded | see below |

All review P1/P2 findings were fixed and re-checked before merge. The remaining **B1** below is an out-of-scope
pre-existing auth gap, not a review finding on this RFC's deliverables.

## Gates

| Gate | Head | Result |
|---|---|---|
| `pnpm verify` (`check:contracts` + `check` + `-r typecheck` + `check:deploy` + `test:deploy` + `vitest run`) | `e03c5220` | **exit 0** — 1115 test files passed / 31 skipped, **8168 tests passed / 133 skipped**, 788 s |
| `pnpm -r build` | `e03c5220` | exit 0 |
| `pnpm check:surface` | `e03c5220` | exit 0 (1766 files) |
| `pnpm verify` first attempt | `07d99678` | exit 1 on one 15 s timeout flake (`server/src/catalogue-reachability.test.ts`, passes alone in 1.6 s under load; 8160 passed / 133 skipped); not a regression — green on `e03c5220` quiet rerun |
| Final-head part-level gates (`f74ef56e`, after L1 round-2 `90ca08a3` + `66cde127`): `check:contracts`, `check`, `check:surface`, `pnpm -r build`, focused 6 files | `f74ef56e` | exit 0 — contracts 436/413/342/71 & wire 0; biome **2940** files no fixes; surface **1767** files; build all Done; focused **76/76** (zitadel adapter 15, client-login 4, provisioning api 25, site-locale 4, auth session 12, identity-session 16) + L1's earlier 59/59; typecheck server exit 0 |
| Full `pnpm verify` rerun on `f74ef56e` | `f74ef56e` | **not completed** — started as defense-in-depth after the two focused server fixes; stopped at the owner's request after ~15 min (part-level gates + the green full verify on `e03c5220` cover the delta). Honest status: no final full-suite number on `f74ef56e`. |
| DB-gated integration (L1 scratch DB `noname_loc1`) | `eee573a0`/`a4252dfa` | 10/10 (signup flow 6 incl. real claim chain/slug/resolve/retry; provisioning G3 2; demo-seed 2); scratch DB dropped; shared `app` untouched |
| Lane gates | L1/L2/L3 | L1: 97 files/889 tests + DB-gated 10/10, guards 59; L2: client 190 files/1293 tests, targeted 419, guards 61; L3: 109 files/814 tests, guards 20/76, pack 15, registry 10 |
| Fresh reset + seed + walk | `f74ef56e` | PASS — see walk; live `walk-fr3` `attempts:1`; DB 27 migrations/98 tables; seeds idempotent |

## Live walk

[WALK-LOCALE-ONBOARDING](WALK-LOCALE-ONBOARDING.md) + [walk-evidence/](walk-evidence/) — round 1 on `07748399`
found 10 defects; all fixed and re-walked on `f74ef56e`:

- **W0** fresh reset/seed (27 migrations, 98 tables; `seed:demo`, registry 32/39, packs created 2 → unchanged 2).
- **W1** onboarding: negative guards; fr-CA + invitee; result/Refresh/queued copy; settings `{slug, fr-CA, policy}`,
  audit, directory, resolve; `walk-fr2`/`walk-fr3`; Languages deep link + migration; `attempts:1` after grant fix.
- **W2** signup: default select; request; verification link → provisioning steps → ready → `Go to my site`
  (`/login?redirect=%2Fadmin`); settings/slug/ready; fresh not-ready `/` 404 (login 200, `/f/contact` 404, bot 404,
  schema 404) and immediate ready recovery; ready+no-default 404; unprefixed `/` serves `fr-CA` (`walk-fr2`),
  `/fr-ca` 301→`/`, `/en-us` 404.
- **W3** admin language: EN↔FR notices in the new language + edit clears; fallback French; explicit en-US wins;
  two-user manifests (`admin` en-US vs `editor` fr-CA; 53 localized `siteLocalesLabels`, no leaks); platform console
  Tenants/Schedules/Languages French; onboarding French; tenant 403 on platform language routes; site default/content
  unchanged.
- **W4** Languages default migration with a real route (preview `totalRoutes:1/targetRoutesPromoted:1/conflicts:0`
  → default fr-CA); seeds idempotent; owner drop-in + pilot boundary.

## Boundaries and follow-ups (recorded, not hidden)

1. **B1 — first-admin initialization + tenant-admin role (pre-existing auth gap; follow-up).** Invite-first
   (`ensureHumanAdmin`, used by platform onboarding invitee, signup owner, platform per-row invite) creates a
   passwordless ZITADEL `INITIAL` user with `ORG_OWNER` only. In the live stack: app login → `400 AUTH_FAILED`
   (`Errors.User.NotFound`); Forgot password → `503` (`password_reset → 400 User is not yet initialized`); an
   admin-initialized-but-`INITIAL` user's token exchange → `404 Errors.User.NotFound`; `ORG_OWNER` alone → `/admin`
   “not available for your account”; the tenant project grant carries only `eval_reader`, so no staff roles are
   assignable. The invited/signup owner therefore cannot reach the dashboard, and the RFC's “first admin lands on
   the dashboard” holds only for a provisioned ACTIVE tenant admin (walk used `walk-probe@example.com` in `walk-fr2`,
   set up via ZITADEL admin with password/ORG_OWNER, staff roles added to the grant, project role `admin`; dev setup).
   Evidence: `walk-evidence/first-admin-boundary.txt`. Not introduced by this RFC (invite-first scaffolding predates
   it; signup RFC §6 already noted the missing set-password email). Fix direction: create first admin ACTIVE (or
   send an initialization link), grant the tenant org the staff project roles, grant the first admin project role
   `admin`; tests + invitee re-walk. Our RFC's login destination/`emailQueued`/slug/invite-host/locale behaviour is
   verified independently of B1.
2. **Mail transport in dev:** no comms credentials for the platform org → enqueue accepted, relay fails; links were
   read from `comms_deliveries.body_text`; UI says “queued”, never “delivered”.
3. **Worker ready→not-ready lag:** positive slug resolution cached ≤300 s (documented); fresh not-ready / restore
   ready are immediate; bot/edge/API gates immediate. Observed on `walk-signup3` no-default state; avoided on fresh
   `walk-fr3`.
4. **Bot HTML locale:** bot SSR emits `<html lang="en">` and default layout SEO title even for a fr-CA default
   (schema/request locale is fr-CA); existing renderer gap, out of scope.
5. **Pilot vs owner data:** new surfaces + `admin_platform` + `admin_site_locales` are fully French; other existing
   panels/keys fall back to base English (D13). Owner JSON drop-in seeds more.
6. **Dev client host:** `:5173` is the rspack SPA (shell 200 + SPA not-found); worker 404 evidence is on `:8787`
   with a `Host` header.
7. **Demo tenant provisioning column** = `unknown` (no provisioning record for seeded demo tenant; pre-existing).
8. **Languages repair `slug`** is server-side (initial-set/claim path); the form does not send it; fresh site-init
   writes it.
9. **Platform console host** = `platform.localhost` (`noname-platform.localhost` legacy doc mismatch).
10. **Existing walk tenants** from round 1 (`walk-fr`, `walk-signup`, `walk-signup2`) were removed by the fresh
    reset; no backfill script; platform repair for a slugless tenant = `PUT /api/platform/tenants/:orgId/domain`
    (site-domain, audited) or locale initial-set with the directory slug.

## Process notes

- Dev stack was stale (worker started 08:41, no reload across merges) → restarted once from merged main; after the
  owner-start requirement, the final stack was started by the owner from `f74ef56e`. API `tsx watch` reloaded the
  final server fixes; worker code unchanged since the restart.
- Fresh reset was run on the final code: drop schemas → migrate → `init:platform-accounts` → `seed:demo` →
  `seed:admin-registry` → `seed:admin-language` (twice) → stack restart → walk.
- Round 1's full-verify timeout flake (`catalogue-reachability`) was load-induced; rerun quiet on `e03c5220` passed.
- Final full verify on `f74ef56e` was intentionally not completed (owner question); part-level gates + earlier green
  full verify stand as the evidence.
- No `.env` secrets were printed or committed; transient login helper files were removed. Concurrent-writer files
  (`docs/progress/lead.md`, untracked `docs/2026-12-23/AI-NATIVE-EVALUATION.md`) were never staged.
- Temp scratch DB helpers lived in `packages/server/_rw_*.mjs|mts` during the walk and were deleted before closure.

## B1 follow-up (2026-12-25)

The first-admin invitation and tenant project-role grants RFC (B1, same date 2026-12-24) landed on top of this
closure without changing locale behaviour: L89 (catalog + ACTIVE first admin + ORG_OWNER/project roles), L90
(eturnCode set-password/reset links + branded Noname mail for platform invite/resend, signup owner, Team invite,
Forgot), L91 (platform:repair-first-admins). Live W0–W7 and the closure are in
[WALK-FIRST-ADMIN-INVITATION.md](WALK-FIRST-ADMIN-INVITATION.md) and
[FIRST-ADMIN-CLOSURE.md](FIRST-ADMIN-CLOSURE.md).

Two follow-ups touching this closure's area: (1) the tenant-admin admin-language nav/card was moved into “My account”
by the concurrent L92 run (cb22631c), not by B1; (2) fresh platform-provisioned tenants still have no published
welcome 
otification_email template (seed:demo seeds templates only for the demo tenant) — recorded as D-034 in
the B1 walk/closure, pre-existing. The concurrent-writer isolation and shared-index incident are recorded in the B1
closure; this closure's admin-language artefacts are unchanged.
