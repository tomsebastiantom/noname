# Live walk — locale onboarding & admin language (M1–M4)

- **Run:** `2026-12-24-locale-onboarding` · **Walked head:** local `main` `f74ef56e` (L1 walk-fix + follow-up + micro,
  L2 walk-fix, L3 walk-fix + L2 pilot adaptation + docs; see closure for the commit graph).
- **Base:** merged `origin/main @ 07748399` (L1+L2+L3 round 1) → fresh-reset walk round 1 found the defects below →
  walk-fix rounds → re-walk on `f74ef56e`.
- **Stack:** dev stack started by the owner from `C:\Workspace\noname` after the final merge; API `:3300`, edge worker
  `:8787`, client `:5173` (all healthy); fresh DB reset + seed before the walk. Browser: DSH sidebar on
  `platform.localhost:5173` and tenant hosts. Worker paths were exercised directly on `:8787` with a `Host` header —
  the browser on `:5173` hits the rspack dev server (SPA shell), not the worker, so HTTP-404 evidence for readiness is
  the worker column plus the edge-schema API.
- **Evidence:** [walk-evidence/](walk-evidence/) (`fresh-reset-seed.txt`, `db-tenant-states.json`,
  `live-matrix.txt`, `two-user-manifests.json`, `first-admin-boundary.txt`).
- **Dev boundaries that shaped the walk:** the platform org has no comms credentials, so mail is *queued* and the relay
  fails (`No comms credentials configured for org (resend)`); verification/invite links were read from the rendered
  `comms_deliveries` row in dev. The platform console host is `platform.localhost`, not `noname-platform.localhost`.
  New-tenant owners are passwordless ZITADEL `INITIAL` users (see B1); to exercise the tenant-admin surfaces on the
  new tenants the walk used a ZITADEL-admin-provisioned dev user (`walk-probe@example.com` in `walk-fr2`, set up via
  admin API with a password/ORG_OWNER, and a project `admin` role after expanding the tenant's project grant) — this
  is dev walk setup, not product behaviour.

## Round 1 (on `975e4b02`/`07748399`) — defects found and fixed

Round 1 walked the merged round-1 features on a fresh reset+seed and found 10 issues; each was fixed in the lane
that owned it, delta-reviewed, and is re-walked below.

| # | Sev | Finding (round 1) | Fix (lane / commit) | Round-2 result |
|---|---|---|---|---|
| 1 | P1 | Provisioning never wrote `tenant_settings.slug` → new tenants unresolvable by host; public site 404/400; invite/signup login URLs dead | L1 `baf797b8`, `eee573a0` (site-domain claim chain: directory match, audit, `slug:<new>` purge, directory sync) | **PASS** — see W1/W2; `settings.slug`, audit `{previousSlug:null}`, resolve 200 |
| 2 | P1 | Signup verification link (`/signup?token=`) verified server-side but UI fell back to the request form | L2 `e332e115` (persisted pending token, resumable/idempotent verify, polling; remount + StrictMode tests) | **PASS** — W2 |
| 3 | P2 | Transient identity failure on every fresh create (`attempts:2`); onboarding snapshot showed Failed. Root cause found in round 2: `ensureProjectGrant` read-back lag (`project grant … active but carries no role`), not `ensureOrg` | L1 `baf797b8` (`ensureOrg` conflict re-search) + `90ca08a3` (bounded grant read-back retry 6×250 ms) | **PASS** — `walk-fr3` created after the fix: `attempts:1`, all steps done first attempt, state ready |
| 4 | P2 | Onboarding result was a stale snapshot (Failed/in-progress never refreshed) | L2 `e332e115` — **Refresh status** registered action overlays current provisioning state/steps/default; refresh failure keeps the result | **PASS** — round-1 Failed → Ready via Refresh; copy/controls present |
| 5 | P2 | First-admin login URL landed the storefront (`/login`), not the dashboard; invited INITIAL owner login itself fails (B1) | L1 `baf797b8` (`tenantAdminLoginUrl` `/login?redirect=%2Fadmin` for signup verify/retry/status, duplicate + invite mails) + `66cde127` (session user lookup scoped to login org) | **PASS for destination/org scoping** — `Go to my site` = `…/login?redirect=%2Fadmin`; ACTIVE tenant-org user login lands `/admin`; **B1 remains** for the passwordless INITIAL invitee |
| 6 | P2 | Onboarding said “Invite email delivered.” although the relay failed (no comms creds) | L1 `baf797b8` (contract `emailQueued`: true = enqueued, false = not queued, absent = not attempted/no mailer) + L2 `e332e115` copy (“queued for delivery.” / not-queued note; never “delivered”; per-row too) | **PASS** — round-2 onboarding shows “Invite email queued for delivery.”; mail rows `queued`→`failed` (transport boundary) |
| 7 | P2 | Admin-language success notice rendered in the pre-switch language | L3 `e6648387` (render current `labels.savedMessage`, `success` only a flag; cleared on edit/submit) | **PASS** — both directions EN↔FR on tenant + platform forms; edit clears; W3 |
| 8 | P2 | Platform per-tenant Languages disclosure stayed base English (injected constants; packs couldn't translate it) | L3 `e6648387` (`adminLanguage.siteLocalesLabels` on both manifests, 53 base keys + pack overrides, per-key fallback, no leak) + L2 `e332e115` (`PlatformTenantsAdmin` reads the manifest map, constants fallback) | **PASS** — disclosure fully French under fr-CA; base caller English; W3 |
| 9 | P2 | Pilot fr-CA left existing platform-console labels English | L3 `90b083e9` (`admin_platform` 107/107, `admin_site_locales` 53/53, onboarding 53+2 paths) | **PASS** — platform console Tenants/Schedules/Languages French under fr-CA; other existing panels = owner-data boundary |
| 10 | P2 | Seed/pilot coverage + placeholders: `regression` tests pinned the pack list; `emptyLabel` dropped `{type}`; audit count overstated | L3 `03d46e46`, `3279dc8c`, `90b083e9`, `2f9ae210`/`649c71ad`; L1 `eee573a0`, `2b3db160` | **PASS** — owner drop-in tests length-agnostic; `{placeholder}` parity audit over 506 shell/route-title/panel-prop overrides (39 route sections via validator); 501→506 docs |

## W0 — Fresh reset + seed (final head)

Dropped schemas `drizzle`+`public`; `db:migrate` exit 0 → **27 migrations, 98 tables**; new tables
`admin_language_packs`, `admin_user_preferences`, `platform_admin_settings`; new columns
`tenant_signups.default_locale`, `tenant_provisioning.default_locale`. `init:platform-accounts` exit 0 (reused
platform OIDC app `405381532547547253`/client `405381532564324469`, wrote `oidc-platform.json`, platform directory row
+ settings). `seed:demo` exit 0 → `platform → demo-locale (en-US) → demo-directory (yogastore → 404294781938761764) →
demo-verify (edge schema renders, readiness + explicit default verified) → llm (2 providers/2 models/policy)`.
`seed:admin-registry` → panels created **32**/published 32, routes created **39**/published 39.
`seed:admin-language` → created **2** (en-US, fr-CA); rerun → unchanged **2**. Stack restarted from the final head;
`/health`, `/ready`, `/` all 200. Evidence: `fresh-reset-seed.txt`, `db-tenant-states.json` (migrations).

## W1 — M1 platform onboarding (`platform.localhost:5173`)

- Manifest/nav: Admin platform console, Admin panels & routes, Platform LLM, Admin language, Admin fallback
  language; Tenants list with **Onboard a tenant** (route `nav:false` → not a sidebar item). Fresh-seeded
  `/admin/platform/onboarding` reachable via the link.
- Negative guards (real clicks): empty slug → “Enter a tenant slug.”; operator's own email → “Use the first tenant
  admin's email, not your own.”; malformed email → “Enter a valid first admin email address.”; no POST in each case.
- Create with default **Français (Canada) (fr-CA)** + invitee: `walk-fr2` (org `405409404603596917`) in round 1
  (before the grant read-back fix: `attempts:2`, result showed identity Failed, Refresh status → Ready); then
  **`walk-fr3`** (org `405413841875239029`) after the fix via the platform API: create 202, identity done, all six
  steps done, final state **ready**, `attempts:1`, no `lastError`; invites `walk-admin3@example.com`.
- Onboarding result (round 2): org, confirmed default `Français (Canada) (fr-CA)`, steps, invitee
  `Invited …` + “Invite email queued for delivery.”, **Refresh status**, `Open Languages for this tenant`,
  `Back to tenants`; nav:false heading only.
- DB after create: `tenant_settings {slug, defaultLocale:"fr-CA", locales:["fr-CA"], missingLocalePolicy:"not_found"}`;
  `tenant_directory {slug, status:active, provisioning_state:ready}`;
  `tenant_provisioning {default_locale:"fr-CA", state:ready, attempts:1}`;
  `evidence_audit_events tenant.slug.changed {via:"platform", previousSlug:null, slug, directorySync:"pending", edgeInvalidation:"requested"}`;
  `tenant_signups`/provisioning carry `default_locale`. `GET /api/tenants/resolve/walk-fr3` → org + `servable:true`.
- `?tenant=<orgId>` opens the **Languages** disclosure: fr-CA default, 0 routes/content; per-tenant Languages is
  editable by the platform operator. (`walk-fr2`: added en-US → saved; default migration preview → confirm
  “Default language changed to en-US.”; policy redirect saved; round 2 under fr-CA fallback all copy/controls French,
  preview `0 route(s) …` + `Aucune URL de route ne change.`, confirm → `Langue par défaut changée pour en-US.`.)
- Invitee email/result: `{email, status:"invited", userId, emailQueued:true}`; body link
  `http://walk-fr2.localhost:5173/login?redirect=%2Fadmin` (current settings slug at invite time).
- **B1 (first-admin sign-in boundary) — see below:** the invited owner is a passwordless ZITADEL `INITIAL` user.
  Sign-in via the app fails (`400 AUTH_FAILED / Errors.User.NotFound`); Forgot password fails
  (`503 ZITADEL v2 …/password_reset → 400 User is not yet initialized`); the token exchange for an
  admin-initialized-but-`INITIAL` user returns `404 Errors.User.NotFound`. A tenant-org user created ACTIVE
  (password + verified email) signs in and, once the tenant grant included staff roles and the user held project role
  `admin`, `/login?redirect=%2Fadmin` landed on **`/admin`** with the full tenant-admin nav (French, via the
  platform fallback) and no tenant-onboarding route. `ORG_OWNER` alone yields “This admin page is not available for
  your account.”; the tenant's project grant is created with only `eval_reader`, so a passwordless invitee has no
  tenant-admin role even if initialized. Pre-existing invite-first/auth gap — see boundaries.

## W2 — M2 self-serve signup (`platform.localhost:5173/signup`)

- Public page: Work email, Site address, **Default site language** (13 supported autonyms + “Choose a language”),
  copy “The language your public site starts in. You can add more languages later.”; empty submit → inline
  “Enter a valid email address.”, no POST.
- Request `walk-signup3@example.com` / `walk-signup3` / `fr-CA` → “Check your email … Sent to
  walk-signup3@example.com”; DB `tenant_signups {status:pending_email, default_locale:"fr-CA", slug:"walk-signup3"}`;
  verification mail row body `http://platform.localhost:5173/signup?token=…` (queued; relay failed in dev, link read
  from the row).
- **Verification link UI (finding 2 fixed):** opening `/signup?token=…` (full page load, as from the email) now
  shows “Setting up your site” with steps **Registering your site / Creating your account / Preparing your workspace /
  Building your first pages / Setting your site language / Inviting you as the owner**, then **“Your site is ready”**
  with `Go to my site` → **`http://walk-signup3.localhost:5173/login?redirect=%2Fadmin`**; the URL token is stripped;
  reloading mid-flight/after resumes provisioning/ready (L2 tests: remount, StrictMode, one verify POST).
- DB after verify/ready: signup `org_id=405410791022395509`, `default_locale=fr-CA`; provisioning ready,
  `default_locale=fr-CA`; `tenant_settings {slug:"walk-signup3", defaultLocale:"fr-CA", locales:["fr-CA"], policy:"not_found"}`;
  directory active/ready; slug audit present. (Attempts=2 for this tenant created before the grant read-back fix;
  `walk-fr3` after the fix is `attempts:1`.)
- **Public readiness gate** (`live-matrix.txt`, worker `:8787` + `Host`):
  - fresh not-ready (`walk-fr3` in_progress, never resolved while ready): `/` **404** “No storefront at this
    address”; `/login` **200**; `/en-us` 404; `/fr-ca` 404; bot UA `/` **404**; resolve `servable:false`; edge schema
    404. Restored ready → `/` **200** immediately, resolve `servable:true`.
  - ready + default cleared (`walk-signup3`): resolve `servable:false`, edge schema `/` 404, bot `/` 404; worker HTML
    `/` stayed 200 from the documented positive-slug cache (≤300 s) and the SPA rendered “Page not found” — no
    tenant content/language. Restored `fr-CA` → resolve `servable:true`.
- **Unprefixed fr-CA serving** (`walk-fr2`, created with fr-CA, default migrated back to fr-CA after a real route `/`
  → `home` was created by the tenant admin): `GET /api/edge/schema/walk-fr2?url=/` → 200,
  `requestContext {pageKey:"/", locale:"fr-CA"}`, `templateName:"home"`, layout home; `/fr-ca` → 301 redirect to `/`;
  `/en-us` → 404 (no en-US route); worker `/` 200; `/login` 200. The signup tenant `walk-signup3` follows the same
  provisioning/readiness path with an explicit fr-CA default and no routes yet; its own public page could not be
  created because its invited owner hits B1 (the same page was produced on the onboarding tenant instead).
- Owner dashboard / no tenant onboarding: `/login?redirect=%2Fadmin` → `/admin` for an ACTIVE tenant admin; tenant
  nav contains no onboarding route; tenant admin `GET/PUT /api/platform/admin/language` → **403**.

## W3 — M3 admin language panels and fallback

- Tenant admin (`yogastore.localhost:5173`, `/admin/settings/account/language`): starts at “Currently showing
  English (United States) (base language).” Options: Use platform default / English (United States) / Français
  (Canada); hint “Available languages come from the seeded admin packs.”
- Platform fallback first set to **fr-CA** (`/admin/platform/language-fallback`): saved; platform labels switch to
  French immediately; effective fallback French; notice “Platform fallback language saved.” was the round-1 stale
  case — round 2 after the fix: switching to French shows **“Langue de secours de la plateforme enregistrée.”**
  (current language), English shows “Platform fallback language saved.”; editing the select clears the notice.
- Tenant preference-less → French via fallback: “Affichage actuel : Français (Canada) (langue de secours de la
  plateforme).”; nav/panel French. Explicit tenant preference **en-US** beats the French fallback: labels English,
  “Currently showing English (United States) (your preference).”, fallback note “The platform fallback language is
  Français (Canada).”, notice “Admin language saved.” in English; choosing fr-CA first showed
  “Langue d’administration enregistrée.” in French (finding 7 fixed both directions).
- Two-user manifest probe (`two-user-manifests.json`): `admin@zitadel.localhost` pref en-US, fallback fr-CA →
  effective en-US, English shell/routes, `siteLocalesLabels` 53 keys English; `editor@zitadel.localhost` no pref →
  effective fr-CA, French shell (`Se déconnecter`) and routes (`Mon compte`, `Tableau de bord`, `Langue de
  l'administration`), `siteLocalesLabels` 53 keys French; no `orgId`/`seedKey` strings in either manifest.
- Platform console under fr-CA fallback: Tenants table headers/buttons French (`Slug`, `Statut`, `Provisionnement`,
  `Purge`, `Verdict`, `Version`, `Inviter l'administrateur`, `Promouvoir`, `Revenir à la version précédente`,
  `Historique`, `Domaine`, `Langues`, `Supprimer`, `Inviter`), `Intégrer un locataire`, `ID de version`,
  `Rattraper l'existant`, `Actualiser`; Planifications French (definition, description, selects); **Languages
  disclosure fully French** (`Langues activées`, `Par défaut`, `0 route(s) publiée(s) · …`, `Retirer`,
  `Langue par défaut: …`, `Ajouter une langue`, `Choisir une langue`, `Enregistrer les langues`, policy hints) via
  `manifest.adminLanguage.siteLocalesLabels`; base caller English.
- Onboarding under fr-CA: heading **“Intégrer un locataire”** (not in sidebar), French description/labels,
  `Actualiser le statut`, queued copy `Courriel d'invitation mis en file pour livraison.`; nav:false unchanged.
- Boundaries: site Languages default/locales and public content unchanged by admin language/fallback; tenant
  Languages (`/admin/settings/languages`) stays en-US default only, supported autonym picker, 1 route/8 content
  items; tenants cannot read/write platform language routes (403); `/admin/platform/admin-routes`, LLM, etc. remain
  accessible to the platform operator. Planifications and Tenants are French; panels outside the pilot
  (`forms/agents/workflows/analytics/…` and untranslated keys of partially translated `admin_account`/`admin_home`/
  `admin_routes`/`admin_content`/`admin_forms`/`admin_users`/`admin_platform_llm`) stay base English = owner-data
  boundary.

## W4 — Languages, migration, M4 seed/owner data

- Tenant Languages default change with a real route (`walk-fr2`, as tenant admin): `preview?defaultLocale=fr-CA` →
  `current: en-US → target: fr-CA,totalRoutes:1, targetRoutesPromoted:1, conflicts:0, digest`; `migrate` → 200
  `{locales:["fr-CA","en-US"], defaultLocale:"fr-CA"}`; public `/` serves fr-CA unprefixed and `/fr-ca` redirects to
  `/`. Earlier platform-disclosure migration (0 routes) showed the same French preview/confirm copy.
- Add/remove/policy: add en-US via supported autonym picker → saved; policy radio `redirect` persisted
  (`missingLocalePolicy:"redirect"`); remove guarded for the default; no global default (tenant/platform scoped).
- Fresh seed idempotency: `seed:admin-language` created 2 → rerun unchanged 2; `seed:admin-registry` 32/39 created →
  rerun unchanged 32/39; `seed:demo` rerun skipped all completed platform steps. Existing published panels are not
  structurally rewritten by `seed:admin-language`.
- Owner drop-in: `packages/seeding/src/profiles/platform/admin-language-packs/` (base `en-US.json`, pilot
  `fr-CA.json`) + `pnpm seed:admin-language`; pack tests accept extra owner packs (`arrayContaining`, counts follow
  `packs.length`); pilot now covers shell 10, routes 39, full language panels, onboarding 53, `admin_site_locales`
  53, full `admin_platform` 107; placeholder parity over 506 shell/route-title/panel-prop overrides.

## Boundaries and residuals (recorded, not hidden)

- **B1 — first-admin initialization and tenant-admin role (pre-existing; out of this RFC's locale/admin-language
  scope; follow-up backlog item).** `ensureHumanAdmin` (platform onboarding invitee, signup owner, platform per-row
  invite) creates a passwordless ZITADEL user (`USER_STATE_INITIAL`) with `ORG_OWNER` only. With the existing custom
  login: sign-in → `400 AUTH_FAILED` (`Errors.User.NotFound`), Forgot password → `503` (`password_reset → 400 User is
  not yet initialized`), and the owner never reaches the dashboard. Even after an admin initializes the user
  (`invite_code` + password), the token exchange for the `INITIAL` user returns `404 Errors.User.NotFound`; and
  `ORG_OWNER` maps to no app permissions because tenant admin permissions come from project roles, while provisioning
  grants the tenant org only `eval_reader`. Evidence: `first-admin-boundary.txt`. Reproduced for `walk-fr2` and
  `walk-signup3` owners. Not introduced by L1–L3 (invite-first scaffolding predates the RFC; its signup RFC already
  listed the missing set-password email as follow-up) and not touched by the locale work; the walk's owner-dashboard
  and unprefixed-serving checks used a provisioned ACTIVE tenant admin with project role `admin` (dev setup). Fix
  direction: create the first admin ACTIVE (or send an initialization link), grant the tenant org the staff project
  roles, and grant the first admin the `admin` project role; tests + a re-walk of the invitee path.
- **Mail transport in dev:** no comms credentials for the platform org → enqueue accepted (`emailQueued:true`) then
  relay `failed`; verification/invite links were read from `comms_deliveries.body_text`. UI copy now says “queued”,
  never “delivered”.
- **Worker ready→not-ready lag:** positive slug resolution is cached ≤300 s; a ready tenant that becomes not-ready can
  serve the SPA shell/schema-404 (no content/language) until the cache expires; a fresh not-ready tenant (or
  not-ready→ready) reflects immediately, bot/edge/API gate immediately. Documented in `resolve-slug.ts`/storefront;
  observed on `walk-signup3` in the no-default state and avoided for `walk-fr3` fresh not-ready.
- **Dev client host:** browser on `:5173` is the rspack SPA; worker HTTP 404 evidence is on `:8787` with `Host`.
- **Bot HTML locale:** bot SSR for a fr-CA default still emits `<html lang="en">` and the layout's default title
  (`stretch`/home layout copy) — existing bot renderer does not localize its HTML attributes/SEO title; no locale
  content leak, schema/request locale is fr-CA. Out of scope; note for SEO follow-up.
- **Pilot vs owner data:** full French for the new surfaces + `admin_platform` + `admin_site_locales`; remaining
  existing panels/keys stay base English by D13 (per-key fallback). Owner JSON drop-in seeds more.
- **Demo tenant provisioning column** reads `unknown` (no provisioning record for the seeded demo tenant; pre-existing).
- **Languages repair `slug` field** is not sent by the form (server-side initial-set/claim path; fresh site-init
  writes it).
- **Platform console host:** `platform.localhost`; `noname-platform.localhost` config remains a doc legacy mismatch.
- No tenant onboarding route exists (D5); onboarding route is `nav:false` heading/title only.

## Verdict

Locale onboarding (M0/M1/M2), admin language (M3) and seed/owner-data (M4) pass the live walk on the final head with
the fixed findings verified, except the **pre-existing first-admin sign-in/role boundary B1**, which blocks a
passwordless invited/signup owner from reaching the dashboard and is recorded as a follow-up outside this RFC's
locale/admin-language scope. Full gates on the final head are in the closure doc.
