# Locale onboarding & admin-UI language — unified recon, decisions and lane plan (run `2026-12-24-locale-onboarding`)

**Backlog (approved):** [RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](../2026-12-23/RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md)
(M0–M4) · **UI design:** [UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md](../2026-12-23/UI-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md)
· **Contract:** [AGENT-OPERATING-CONTRACT.md](../AGENT-OPERATING-CONTRACT.md) · **Base:** `main @ 1e30c650`.
**Recon inputs:** `.dsh/scratch/2026-12-24-locale-onboarding/RECON-SIGNUP.md`, `RECON-ADMIN.md` (unified below).
**State:** `.dsh/runs/2026-12-24-locale-onboarding/state.json` (untracked). **Ledger:** `docs/progress/coordinator.md`.
**Gate:** `pnpm verify` + `pnpm -r build` + `pnpm check:surface` (final) · **UI gate:** real DSH-sidebar browser walks on
the merged head + fresh reset/seed. **Walk dir:** `docs/2026-12-24/`.

## 0. Unified recon (existing similar work to reuse — do not duplicate)

| Area | Existing work | What this RFC adds |
|---|---|---|
| Locale vocabulary/routing | L85 `@noname/documents`: `canonicalLocaleTag`, `parseLocaleList`, `locale-routing` (`resolveSiteLocaleConfig`, 301/302/404, default migration) + `SiteLocaleSettingsService` + `Languages` panel `admin_site_locales` | Finite supported-site-locale registry with autonyms; explicit default at creation; initial-set for unset tenants; nullable-default honesty; readiness gate in public serving |
| Signup | `tenant_signups` state machine + `SignupForm` custom catalog component + `/signup` layout + provisioning (`POST /api/signup` 202, verify, status, retry, slug) | Required `defaultLocale` captured in public signup; carry through signup + provisioning; move `SignupForm` direct `signup-api` calls into catalog actions |
| Platform tenant creation | `POST /api/platform/tenants` provisioning (`provisioning.start`, async steps, separate `invite`), `PlatformTenantsAdmin` inline slug form + Languages disclosure | Required `defaultLocale`, optional `inviteeEmail`, typed create/provisioning result; new seeded onboarding panel/route; inline slug-create replaced by a link; invite result surfaced |
| Site settings/defaults | `tenant-defaults.ts` synthesizes `en-US`; `toTenantSettings`/`mergeTenantSettingsData`/`resolveSiteLocaleConfig` also fall back; auth/integrations/site-domain writers echo locale fields | Stop all live synthesis; `defaultLocale: string \| null`; configured-vs-total read; init-only path; writers stop echoing |
| Public serving | Edge `getSchema` + routes resolve; worker storefront (bots fetch schema, humans get shell); `/api/storefront/content`; `tenant_directory.provisioningState` only used by release/LLM selectability | Readiness authority (active + ready + not excluded + explicit default) gating edge schema, storefront content and worker HTML for public paths; exempt platform org, login/signup templates, admin/account/API/auth/assets |
| Admin labels/manifest | Server `PlatformAdminService.manifest()` computed per request (no cache); routes/panels from published seed records; base shell labels are client-side inline in `adminShellSpec`; client caches manifest/shell/panels | Platform-owned seeded label packs (`{locale, shell, routes, panels}`), preference → platform fallback → base resolution incl. per-key fallback, server-side merge into manifest route/panel/shell labels, base-shell labels extracted to a typed label table; client overlay + cache invalidation |
| User preference | Local per-user precedents: `auth_avatar_pointers` (H1: no ZITADEL metadata on read path) and `notification_preferences`; self routes `/:orgId/me/*` | Local `admin_user_preferences` projection (user id key), self endpoints `GET/PUT /api/admin/language`; no target id; no ZITADEL read on manifest path |
| Platform settings/permissions | Only LLM `platform_policy` singleton; `platform_operator` service-role permissions list, `PERMISSIONS`/`ADMIN_ROUTE_PERMISSIONS`/`COMPONENT_PERMISSIONS`/capability guards; `PlatformLlmAdmin` is the current platform-panel pattern (L4) | `admin_language_packs` + `platform_admin_settings` tables; `platform:admin_language_manage` (platform-only, added to `platform_operator`); seeded language panels + fallback setting; packs CLI |
| Seeds | `seed:demo` platform profile (`platform`, `demo-directory`, `llm`; `commerce` in full), separate `seed:admin-registry` with deterministic IDs + missing-string-prop merge; demo directory step done (Q11) | `demo-locale` step (explicit `{locales:["en-US"], defaultLocale:"en-US", missingLocalePolicy:"not_found"}`) ordered before `demo-directory`/`commerce`; new admin panels/routes/labels seeded; `seed:admin-language` pack seed; fresh reset+seed gate |

**Non-overlap with the LLM RFC:** the only shared files are aggregators (`admin-registry-seed-data.ts`,
`layout-defaults`, `catalog`, `client/src/admin/registry.ts`, `admin-state`, `capabilities`, `bootstrap.ts`); the LLM
lanes' code is not modified except additive wiring where required.

## 1. Decisions (implementation choices; owner Q1–Q11 remain authoritative)

| # | Decision | Rationale |
|---|---|---|
| P1 | **Supported site locales** = curated registry in `@noname/contracts` (`site-locales.ts`), ordered `{tag, autonym}`: `en-US`, `en-GB`, `fr-CA`, `fr-FR`, `de-DE`, `es-ES`, `es-MX`, `it-IT`, `pt-BR`, `pt-PT`, `nl-NL`, `ja-JP`, `zh-Hans-CN`. Autonyms are explicit strings (not runtime `Intl`, which is inconsistent for e.g. `fr-CA`). `@noname/documents` re-exports. | One shared vocabulary for signup, onboarding, Languages and tests; existing code/tests use these tags. |
| P2 | **Validation rule:** *new* choices (signup default, platform create default, initial-set, newly added site locale, migration target) must be supported; existing stored tags outside the registry remain readable and may be kept in an update (no backfill/reset requirement for old rows). | Honours "all supported site locales" without breaking existing tenants or fixtures. |
| P3 | **No live `en-US` synthesis.** `tenantSettingsDtoSchema.defaultLocale` becomes `string \| null`; `locales` may be `[]`; `defaultTenantSettings`, `toTenantSettings`, `mergeTenantSettingsData` never invent locales; public paths use a configured check and refuse when absent; `resolveSiteLocaleConfig` remains total only for admin/authoring internals. Unrelated writers stop echoing locale fields. | D3/D6/D14; the current four synthesis sites + echo writers are the root cause. |
| P4 | **Initial-set path:** `SiteLocaleSettingsService.initialize(orgId, {defaultLocale, ...})` writes only when no explicit default exists (idempotent, never overwrites a configured default). The tenant/platform `PUT …/locales` accepts optional `defaultLocale` **only** for initial set; otherwise the existing guided-migration refusal applies. Provisioning calls the same service via a port; `seed:demo` and platform repair use the same path. | Migration cannot bootstrap an unset tenant; repair must be real. |
| P5 | **Readiness authority** = directory row exists + `status === "active"` + `provisioningState === "ready"` + not excluded + explicit canonical default present in stored `locales`. Platform org, login/signup templates, admin/account pages, slug resolve and bootstrap are exempt. Gate edge schema, storefront content API and worker public HTML (resolve exposes `servable`; worker returns real 404 for non-servable public paths; no stale negative cache for servable). | D3/D14, RFC §7.1/§9; keeps admin/login working. |
| P6 | **Invitee:** platform create accepts optional `inviteeEmail`; onboarding runs the existing `provisioning.invite` (ORG_OWNER human) and sends a best-effort invite email through the existing notifications transport (platform org sender) with the tenant login URL + "set your password" guidance; response includes `invite {email, userId?, emailDelivered}`; invite failure is reported without losing the tenant. Dev link logging follows `SIGNUP_VERIFICATION_LINK_LOG`-style flag `ONBOARDING_INVITE_LINK_LOG=1` (never in production). | D18/Q9; existing invite creates the account but sends no mail; reuse the proven notifications path instead of a new mailer. |
| P7 | **Admin language storage:** new tables in `domains/platform-admin/schema.ts` + migration `0026`: `admin_language_packs(locale PK, pack jsonb, updated_at, updated_by)`, `platform_admin_settings(id PK default 'default' check, fallback_locale, updated_at, updated_by)`, `admin_user_preferences(user_id PK, preferred_admin_locale, updated_at)` (user-id key = account-level, per D6/Q2; no org argument on self routes, no IDOR). | Local projection per H1; smaller blast radius than reserved documents. |
| P8 | **Pack shape & keys:** `{locale, shell?: Record<string,string>, routes?: Record<routeSeedKey,{title?,section?}>, panels?: Record<panelSeedKey, Record<elementId, Record<propName,string>>>}` keyed by stored seed keys (`admin_route.<key>`, `admin_panel.<key>`); validation rejects unknown shell/route/panel/element/prop keys, non-string/dynamic props, translated path/surface/permissions, and inconsistent section mapping; base pack `en-US` has empty overrides; pilot pack `fr-CA` translates base shell + key routes + translated panels incl. all new surfaces; owner JSON drops into the same directory and re-runs `pnpm seed:admin-language` (idempotent upsert; never rewrites panel/route docs). | D8/D13; keeps operator-edited base values and base-source fallback. |
| P9 | **Resolution & merge:** effective = user preference pack → platform fallback pack → base (`en-US` source); per missing key: preference → fallback → base source. Manifest resolves server-side: carry internal seed identity on live rows (never serialized; existing no-`seedKey` test stays), apply pack overrides after surface/permission/extension projection, skip absent elements/panels, return optional `effectiveAdminLocale`, `adminLanguage {preference, fallbackLocale, baseLocale}`, and resolved `shell` labels. Client overlays `manifest.shell` over `adminShellPropsFromSpec`. Manifest has no server cache today; resolution stays per request (no cross-user locale caching); client manifest/shell/panel/session caches are invalidated after a preference/fallback save and the current page reloads with fresh labels. | D6/D8; avoids stale-locale caches; no TSX label lookups. |
| P10 | **Permissions:** new platform-only `platform:admin_language_manage` (in `PERMISSIONS`, `platform_operator` service role; not tenant-grantable). Onboarding create uses existing `releases:platform_write`. Self language routes require an authenticated human only (no target id); tenant `admin_account_language` panel/route is staff-only; platform self panel is platform-surface; platform fallback panel/route requires `platform:admin_language_manage`. | RFC §9; fail-closed tenant roles. |
| P11 | **New panels/routes:** `admin_platform_onboarding` (`/admin/platform/onboarding`, platform, `nav:false`, `releases:platform_write`); `admin_account_language` (`/admin/settings/account/language`, tenant, Account, staff-only); `admin_platform_language` (`/admin/platform/language`, platform, self preference); `admin_platform_language_settings` (`/admin/platform/language-fallback`, platform, `platform:admin_language_manage`). Existing `admin_account`, `admin_platform`, `admin_site_locales` structures are not rewritten; the inline slug-create in `PlatformTenantsAdmin` becomes a link to onboarding while releaseId/promote/backfill/refresh and per-row invite/Languages stay. Onboarding result links to `/admin/platform?tenant=<orgId>` (Languages disclosure auto-opened) and `/admin/platform`. | D5/D9; no tenant onboarding; no hand-written route. |
| P12 | **No tenant onboarding**; first-admin login lands on the dashboard (`loginUrl` already tenant `/login`). No global tenant/site default; admin language never reads tenant `defaultLocale`/`locales`; site 404/redirect remains tenant `missingLocalePolicy`. | D1/D5/D15/D17. |

## 2. Frozen contracts (all lanes code against these)

- **`@noname/contracts` `site-locales.ts`**: `SITE_LOCALES: readonly {tag, autonym}[]`; `SUPPORTED_SITE_LOCALE_TAGS`; `isSupportedSiteLocale(tag)`; `canonicalSiteLocale(value): string | null` (canonical BCP 47 + supported); `siteLocaleAutonym(tag)` (registry name, else `Intl.DisplayNames` fallback). Re-exported by `@noname/documents`.
- **Signup** (`contracts/tenant.ts`): `signupRequestSchema = z.object({email, slug, defaultLocale}).strict()` where `defaultLocale` is canonical + supported; steps enum `["directory","identity","eval_account","layouts","site_locale","invite"]`; failure code `SIGNUP_INVALID_LOCALE` (400, field `defaultLocale`); `tenant_signups.default_locale text` (migration 0025).
- **Platform create** (`contracts/platform.ts` + provisioning HTTP): `POST /api/platform/tenants` body `{slug, defaultLocale, idempotencyKey, orgId?, inviteeEmail?}` (`defaultLocale` required canonical+supported, `inviteeEmail` optional email; dead `seed?` removed); `tenant_provisioning.default_locale text`; `provisioningRecordSchema.steps = Record<string, {status, at?, error?, detail?}>`; response `{orgId, state, steps, invite?: {email, status: "invited"|"failed", userId?, emailDelivered?}}` (202 new / 200 replay). Provisioning steps add `site_locale` (after `layouts`, before ready); `invite` stays separate.
- **Locale settings** (`contracts/documents.ts`): `tenantSettingsDtoSchema.defaultLocale: z.string().nullable()`; `siteLocaleSettingsUpdateSchema` gains optional `defaultLocale` (initial-set only, server enforces); new `resolveConfiguredSiteLocales` helper; `initialize` on the port/service. `tenant_settings` row absent ⇒ `defaultLocale: null`, `locales: []`.
- **Admin language** (`contracts/admin-language.ts`, exported from index): `adminLanguagePackSchema` (strict, keys per P8); `adminLanguageOptionSchema {locale,label,isBase?}`; `adminLanguageStateSchema {preference, effectiveLocale, fallbackLocale, baseLocale, options}`; `platformAdminLanguageSchema {fallbackLocale, baseLocale, options}`; `adminManifestSchema` optional `effectiveAdminLocale`, `adminLanguage`, `shell`; route tables `adminLanguageRouteTable` (`GET/PUT /api/admin/language`, body `{locale: string|null}`) and `platformAdminLanguageRouteTable` (`GET/PUT /api/platform/admin/language`, body `{fallbackLocale: string|null}`).
- **Permissions** (`@noname/auth`): `PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE = "platform:admin_language_manage"`, included in `platform_operator` service role.
- **New panels/routes** per P11, paths above, component types: `PlatformTenantOnboarding`, `AdminLanguageForm`, `PlatformAdminLanguageForm`, `PlatformAdminFallbackForm` (new components; `AdminLanguageForm` may be reused by the platform self panel with flat labels/props).
- **Seed packs**: `packages/seeding/src/profiles/platform/admin-language-packs/en-US.json` (empty overrides) and `fr-CA.json` (pilot: shell + core routes + panels incl. onboarding/language/fallback panels; missing keys fall back). CLI `pnpm seed:admin-language` (`admin-language-cli.ts`).

## 3. Lanes, write scopes and order

Three build lanes start together against the frozen contracts; L2/L3 may write against these shapes before L1's code lands and must rebase onto merged `main` before final gates. **Merge order: L1 → L2 → L3.** Each lane: Standards + Spec/DDD review, fix round, delta recheck, coordinator per-merge regression + targeted integration.

| Lane | Scope | Owns (write) | Must not touch | Deliverable |
|---|---|---|---|---|
| **L1 — M0 core** | Supported registry + explicit default contracts; no `en-US` synthesis; `initialize`; signup + provisioning carry (migration 0025 columns); platform create required `defaultLocale` + optional `inviteeEmail` + typed response/invite; provisioning `site_locale` step; readiness authority + edge/storefront-content/worker gate; stop echo writers; `seed:demo` `demo-locale` step + ordering; focused tests + fresh reset/seed test | `packages/contracts/src/{site-locales.ts,tenant.ts,documents.ts,platform.ts,index.ts}`; `packages/documents/src/**`; `packages/server/src/domains/{documents,tenant-registry,edge,tenant}/**` + `composition/signup.ts` + `routes/tenant-provisioning.ts` + `bootstrap.ts`; echo writers (`auth/identity-service.ts`, `auth/providers/publish.ts`, `integrations/service.ts`); `packages/workers/src/routes/storefront.ts` (+ resolve schemas); `packages/server/migrations/0025_*`, `drizzle.ts`/`drizzle.config.ts` (0025 only); `packages/seeding/src/{cli.ts,demo-locale.ts,demo-directory.ts,profiles/platform/index.ts,profiles/commerce/index.ts}`; focused tests; `docs/progress/LOC1.md` | Admin language/packs, admin panels/routes/labels, client UI (`packages/client/**`), catalog/layout-defaults, `admin-registry-seed*` | Merged M0 backend; server tests + integration; seed `demo-locale` |
| **L2 — M1/M2 UI** | Public signup default field + move `SignupForm` calls to catalog actions; platform onboarding panel/route/component/action; replace inline slug-create with link; onboarding result (progress/invite/Languages link); `SiteLocalesForm` supported picker + unconfigured initial-set + client types; client/admin registry/catalog/layout labels/seeds for M1/M2; tests | `packages/client/src/signup/**`, `packages/client/src/core/actions/{signup,platform,site-locales,index}.ts`, `client/src/core/admin-state.ts`, `client/src/documents/site-locales.ts`, `client/src/admin/components/platform/PlatformTenantsAdmin.tsx` + new onboarding, `client/src/admin/components/settings/SiteLocalesForm.tsx`, `client/src/admin/registry.ts`, `packages/catalog/src/{admin-components,admin-actions,core}.ts`, `packages/layout-defaults/src/{specs,labels}.ts` (signup + onboarding + admin platform labels only), `packages/auth/src/capabilities.ts` (onboarding/signup component/route rules only), `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` + `admin-registry-seed.test.ts` (onboarding panel/route + admin_platform change), client/seed tests; `docs/progress/LOC2.md` | Server/contracts/documents/workers (`L1`); admin-language files, label-pack files, language components/packs (`L3`); migration | Signup UI + onboarding UI + Languages picker + seeds; focused client/seed tests |
| **L3 — M3 admin language** | Label-pack schema/table/seed CLI/resolver; manifest merge (routes/panels/shell + effective locale) + default fallback chain; user preference table/self endpoints; platform fallback table/endpoints/permission; admin language panels (tenant + platform self + platform fallback) + actions/labels/seeds; client manifest/shell overlay + cache invalidation/reload; base+pilot packs; tests | `packages/contracts/src/{admin-language.ts,index.ts}` + `platform-admin.ts` manifest optional fields; `packages/server/src/domains/platform-admin/**` (schema, admin-language service/store/resolver/routes, manifest hook) + `routes/platform-admin.ts`/`bootstrap.ts` wiring; migration `0026_*` (after L1's 0025 is on main); `packages/auth/src/{permissions.ts,capabilities.ts}` (language permission/component/route rules only); `packages/catalog/src/{admin-components,admin-actions}.ts` (language schemas/actions); `client/src/{admin/components/account,admin/components/platform}/*Language*`, `client/src/core/actions/admin-language.ts` + index, `client/src/core/admin-state.ts`, `client/src/admin/registry.ts`, `client/src/platform/{use-app-page-loader,admin-layout,admin-manifest}.ts`, `packages/layout-defaults/src/{specs,labels}.ts` (language panels + shell label extraction only), `packages/seeding/src/{admin-language-cli.ts,profiles/platform/admin-language-packs/*,admin-registry-seed-data.ts (language panels/routes),admin-registry-seed.test.ts}`, root `package.json` script; focused tests; `docs/progress/LOC3.md` | Tenant creation/signup/default/readiness (`L1`); signup/onboarding UI (`L2`); migration 0025; tenant site-default code | Admin-language mechanism + panels + packs; focused server/client/seed tests |

**Aggregator conflicts (expected, resolve as unions):** `packages/contracts/src/index.ts`, `packages/auth/src/capabilities.ts`,
`packages/catalog/src/{admin-components,admin-actions}.ts`, `client/src/admin/registry.ts`, `client/src/core/admin-state.ts`,
`client/src/core/actions/index.ts`, `packages/layout-defaults/src/{specs,labels}.ts`,
`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` (+ its test), `packages/server/src/bootstrap.ts`.
Rules: each lane adds only its own entries; never reorder/rename the other lane's entries; second merger rebases and
keeps both. L3 generates migration `0026` only after L1's `0025` is merged; L2 and L3 run final gates after rebasing on
the merged chain.

**Lane worktrees:** `L1` → `C:\Workspace\noname-lane-L62` (`lane/LOC1`), `L2` → `C:\Workspace\noname-lane-L65` (`lane/LOC2`,
new), `L3` → `C:\Workspace\noname-lane-L64` (`lane/LOC3`), all based on `origin/main @ 1e30c650`. L61/L63 belong to the
other writer (unmerged `lane/L85`/`lane/L87-p2`) — do not touch. Dev stack is running from main; lanes never start/
stop/restart it, never run full gates or live browsers.

## 4. Phase acceptance and walk matrix

- **M0 (L1):** fresh reset + seed shows `yogastore` with explicit default (`en-US` seed) and ready; no public serving
  without explicit default/ready; signup and platform create require a supported default; locale initial-set works;
  focused service/contract/seed/readiness tests.
- **M1 (L2 + L1):** operator onboarding creates a tenant only with a default; optional invitee gets invite result/email
  (best-effort); no tenant onboarding; new panels/routes/labels seeded; label/seed tests.
- **M2 (L1 + L2):** signup with non-English default (`fr-CA`) → verify → provisioning → ready → unprefixed default URL
  serves `fr-CA`; not-ready/no-default returns 404/no language (edge API + bot + human worker path); owner first login
  lands dashboard; focused client/service tests.
- **M3 (L3):** alternating packs change admin labels only; preference → platform fallback → base; per-key fallback;
  manifest returns resolved labels/locale; no TSX lookups; no tenant default influence; all seeded packs listed on both
  surfaces; client refresh after save; manifest/session caches invalidated; focused tests.
- **M4 (coordinator + owner data):** `seed:admin-language` idempotent; existing panels preserved; pilot pack covers new
  surfaces; owner JSON drop-in documented; **live walks** (DSH browser + API on fresh reset+seed from merged main):
  1. Platform onboarding with non-English default (`fr-CA`) + optional invitee → tenant ready, list/Languages shows
     explicit default, invite result, no inline bypass.
  2. Self-serve signup with non-English default → verify link (dev log) → provisioning progress/readiness → unprefixed
     public URL serves the chosen default; before ready public URL 404/no language; owner lands dashboard; no tenant
     onboarding route.
  3. Tenant admin: admin language preference switch (`fr-CA` pilot) changes shell/nav/panel labels; "Use platform
     default" falls back; site default/public content/missing-locale policy unchanged; site 404/redirect still works.
  4. Platform console: platform self preference (all packs); platform fallback language affects both surfaces; tenant
     default/site languages unaffected; platform operator can still edit a selected tenant's Languages/policy.
  5. Tenant Languages: add a later language; default change via preview/confirm migration; 404/redirect policy;
     supported picker; platform operator per-tenant edit; no global default.
  6. Fresh reset+seed: `init:zitadel` (as needed) + `seed:demo` + `seed:admin-registry` + `seed:admin-language`; demo
     tenant ready with explicit default; idempotent re-run; existing published panels preserved.

## 5. Gates per lane and final

Lane self-gates (report commands/exit codes in `docs/progress/LOC*.md`): `pnpm -r typecheck` (or scoped + full before
handoff), `pnpm check` (biome), `pnpm check:contracts` (if contracts/routes touched), `pnpm check:surface`, guards batch
(`bootstrap-size` ≤985, `encoding-guard`, `label-encoding`, `test-imports-resolve`, `silent-catch`, `mount-uniqueness`,
`acting-org-coverage`, `route-contracts`, `kernel-boundary`, `error-taxonomy`, `no-permission-literals`, `nav-rules`,
`catalog-renderer-parity`, `catalog-vocabulary`, `capabilities.completeness`, `schema-lists`, `validate-spec`), and
targeted suites for touched areas. No lane runs `pnpm verify`/full build or live stack/browser.

Coordinator: per-merge quick regression; final `pnpm verify` + `pnpm -r build` + `pnpm check:surface` + DB/Redis
integration tests on the final merged revision; fresh reset/seed; live walks with writers stopped; closure doc
`docs/2026-12-24/LOCALE-ONBOARDING-CLOSURE.md`; snapshot `docs/progress/run-state-snapshots/2026-12-24-locale-onboarding-close.json`;
state cleanup; goal complete; final report.

## 6. Known traps to carry into lane briefs

1. `provisioningRecordSchema.steps` is `z.record(z.string(), z.string())` while the server returns step objects — fix in
   L1 (contracts) and consume in L2; console provisioning currently parses to `unknown`.
2. `provisioning.invite` sends no mail; `auth.inviteTeamUser` is a second mechanism — L1 adds best-effort invite email
   via notifications + result; do not claim existing invite sends mail.
3. `start` creates the ZITADEL org in the request thread — validate `defaultLocale` before `ensureOrg`.
4. `mergeTenantSettingsData`/`toTenantSettings`/`resolveSiteLocaleConfig` also synthesize `en-US`; unrelated writers
   echo locale fields — root fixes, not only `defaultTenantSettings`.
5. Resolve/bootstrap must stay usable when not ready; worker `resolveSite` negative cache must not hide readiness
   changes; bot KV schema cache may serve stale ready ≤5 min (document/invalidate if needed).
6. `admin_platform` published panel is not structurally rewritten by seed — inline create removal appears on fresh
   reset/seed; on existing DBs it remains (create now 400s without default, so no bypass) until republish/reset.
7. Manifest merge must run after projection; pack keys for projected-away elements are skipped; seed keys stay
   internal (existing no-`seedKey` test).
8. Client caches `admin-manifest`, `adminShellCacheRef`, `adminPanelCache`, session snapshot (2 s TTL) must be dropped
   after preference/fallback save; loader only reloads on route change or refresh event.
9. Section grouping is by translated section string — pack validation enforces consistent base-section mapping.
10. `bootstrap.ts` is 931 lines (guard ≤985) and is touched by L1 (readiness wiring) and L3 (manifest/admin-language
    wiring); keep additions minimal; L3 rebases after L1.
11. New tables need `drizzle.ts` + `drizzle.config.ts` + migration + `schema-lists.test.ts` agreement; migration 0025
    (L1) then 0026 (L3) after L1 merge.
12. Locale validation applies to new choices; existing stored tags outside the registry stay readable.
13. Test fixtures across documents/agent/edge/auth/signup assume synthesized `en-US`; update deliberately (see
    `RECON-SIGNUP.md` §5 and `RECON-ADMIN.md` §5) without weakening the no-synthesis invariant.
