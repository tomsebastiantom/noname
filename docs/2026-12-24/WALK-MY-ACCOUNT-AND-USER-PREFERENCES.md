# Live walk — My account and account-level user preferences (L92)

**Run:** 2026-12-24/25 (America/New_York)
**Code HEAD:** `9c9bc09e` (plus docs commit `e4836ad3`; no product change after `9c9bc09e`)
**RFC:** [RFC-MY-ACCOUNT-AND-USER-PREFERENCES.md](./RFC-MY-ACCOUNT-AND-USER-PREFERENCES.md)
**Lane ledger:** [L92.md](../progress/L92.md)
**Reviews:** `.dsh/scratch/2026-12-24-my-account-preferences/REVIEW-L92-{STANDARDS,SPEC,UI}*.md`

## Environment and fresh cutover

- API `:3300`, edge `:8787`, client `:5173`; stack restarted from main at `9c9bc09e`/`e4836ad3` with `pnpm dev:stack`.
- Remote Postgres was reset (`drop schema public cascade; drop schema drizzle cascade; create schema public`), then migrated on the stripped tree:
  - `schema reset: tables before=99 after=0`.
  - `pnpm --filter @noname/server db:migrate` exit 0 → **28 migrations**. `db-check.mjs` reports **98 public tables**, `user_preferences` present, `admin_user_preferences` absent.
  - `0027_user_preferences.sql` creates `user_preferences` and drops `admin_user_preferences CASCADE`; no backfill.
- `pnpm init:platform-accounts` exit 0 — platform org/project/human operator reused, platform directory row `noname-platform → 404317833112059940` and platform settings document created. The credential-audit mirror reported `service-account token exchange failed: 400 invalid assertion`; platform identities and grants were already reported ready/reused. This is an audit-mirror residual, not a preference/migration failure.
- `pnpm seed:demo` exit 0 — demo org `404294781938761764` (`yogastore`), demo locale `en-US`, demo layout/auth/workflow/roles/LLM seeds completed.
- `pnpm seed:admin-registry` exit 0 — **panels created=31 updated=0 published=31 unchanged=0; routes created=38 updated=0 published=38 unchanged=0**. PostgreSQL check found exactly `admin_panel.admin_account`, `admin_panel.admin_platform_account`, and `admin_route.platform.account` among the affected keys; the old `admin_account_language`, `admin_platform_language`, `admin_route.account.language`, `admin_route.platform.language` keys are absent.
- `pnpm seed:admin-language` observed `created=0 updated=0 unchanged=2` and reran unchanged=2 (concurrent pre-seeding on the shared DB; pack contents are the new-fr-CA keys and validation passed). Platform fallback was `null`; the three personal preference rows written by the walk all ended `null` after clearing.

## Browser walk (Playwright-core, installed Chrome; DSH sidebar browser unavailable)

Script: `.dsh/scratch/2026-12-24-my-account-preferences/walk.mjs`. Mode: headless Chrome against the live stack; logins and token-aware API checks on the same origin.

| Step | What was done | Observed |
|---|---|---|
| T1 tenant admin | Login `admin@zitadel.localhost`; open `http://yogastore.localhost:5173/admin/settings/account` | URL account page; h2 page headings `["My account","YOU"]` (one page heading); nav has `ACCOUNT → My account` and **no** `Admin language` line; card title `Display language`, effective `English (United States) (base language)`, options en-US + fr-CA. |
| T2 tenant save | Choose `fr-CA`; click `Save language` | Labels switched live to French: `ADMINISTRATION`, `Tableau de bord`, `PARAMÈTRES`, `COMPTE`, `Mon compte`, `Langue d'affichage`; `GET /api/me/preferences` returned `{preferences:{displayLocale:"fr-CA"}, displayLanguage:{effectiveLocale:"fr-CA",fallbackLocale:null,baseLocale:"en-US",options:[en-US,fr-CA]}}`. |
| T3 tenant clear | Choose `Use platform default`; click `Enregistrer la langue` | Labels returned to English; `GET /api/me/preferences` returned `preferences.displayLocale:null`, `effectiveLocale:"en-US"`. |
| T4 tenant manifest | Token-aware `GET /api/admin/manifest` | `/admin/settings/account/language` absent. |
| E1/E2 editor | Login `editor@zitadel.localhost`; `/admin/settings/account`; save fr-CA, then clear | **Non-admin staff** sees the Display language card, saves their own preference (French labels), clears; no `Admin language` nav line. |
| P1 platform | Login `operator@noname.localhost`; open `http://platform.localhost:5173/admin/platform/account` | h2 page headings exactly `["My account"]` (one heading); nav has `COMPTE → Mon compte`, **no** standalone `Admin language`; card `Display language`. |
| P2 platform save | Choose `fr-CA`; save | Platform labels switched to French; `Affichage actuel : Français (Canada) (votre préférence)`. |
| P3 platform clear | Choose default; save | Cleared to base; logged `platform display language saved/cleared`. |
| P4 platform manifest | Token-aware manifest read | `/admin/platform/account` present; old `/admin/platform/language` absent. |
| P5 fallback | Open `/admin/platform/language-fallback` | `Admin fallback language` page still reachable (operator-only route unchanged); no fallback was written by the walk. |

Walk result: **WALK PASS**. One transient `platform.localhost` console 404 was logged during the first platform page load; a focused login + account-page follow-up logged **no 4xx responses**, so it was not reproducible and was not treated as a product defect.

Screenshots captured after the walk (English/base state, at 2560×1440 viewport):

- Tenant My account: [walk-evidence/l92-tenant-account.png](./walk-evidence/l92-tenant-account.png)
- Platform My account: [walk-evidence/l92-platform-account.png](./walk-evidence/l92-platform-account.png)

## What is proved / not proved

Proved on the live stack: clean migration/tables, registry seed keys, tenant and platform My account placement, removal of the old nav/route items, non-admin staff self-service, save/clear in French/English, self-only `/api/me/preferences` read-back, manifest route set, platform fallback reachability. The server/client focused tests and full gates cover the self-only/IDOR boundary and stale stored locale behavior.

Not proved in the browser: a storefront-only customer with no admin panel (no seeded customer login in this walk; server/seed tests cover the manifest projection); the zero-pack single-pack UI state (pre-existing; recorded residual); a platform operator without `platform:operator` permission (unit tests cover 403/read-only gating). The audit-mirror 400 was not investigated further (platform identities were reported ready/reused).

## Residuals

- Pre-existing single-pack state hides the selector, so a stale stored tag there is neither shown nor clearable. Normal seeded path has base + pilot packs.
- Seed-retirement compatibility helpers were intentionally not kept (RFC D6 fresh reset); existing pre-production installs need a reset, not a plain re-seed.
- Shared DB/stack was contended with the concurrent B1 run during this work; the final stack was started from main after a fresh reset and the walk above is on that stack.
