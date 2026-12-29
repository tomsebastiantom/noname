# Walk — audience binding locale selector

**Date:** 2026-12-29 (America/New_York)
**Status:** REQUESTED — live walk evidence owed
**Walk queue:** `W-20261228-007` (`AUDIENCE-BINDING-LOCALE`)
**Merged main SHA:** `70e7e8bc`
**Lane:** `lane/L66-audience-binding-locale` (worktree slot L66); progress ledger
`docs/progress/audience-binding-locale.md`; reviewed code at `da49b06d`
**Surface:** Admin → Settings → Audiences (`/admin/settings/audiences`), “Published experience bindings” card
**Stack at request time:** running generation 15 at old merged SHA `56074db4` — the walk must run from
the merged main SHA after the stack picks up the merge.

## Why this needs a live walk

Unit/component tests cover the selector, the server allowlist, and the activation recheck, but they
fake both sides. They do not prove the published admin panel loads with the newly **required**
labels, that the browser receives the tenant's registered locales from the real API, or that a
real create/activate round-trip behaves as seen by an operator. Pre-production has no label
fallback, so the existing seeded AudiencesAdmin panel must be re-seeded before the walk.

## Preconditions

1. `main` contains the audience-binding-locale change.
2. Re-run the published admin panel seed so `audiencesAdminLabels` includes
   `localeAllOptionLabel`, `localeOptionsLoadingLabel`, `localeOptionsErrorLabel`, and
   `localeOptionsEmptyLabel`:
   `bun run seed:admin-registry`.
3. Restart/ensure the dev stack from the merged main SHA (API :3300, edge :8787, client :5173).
4. Sign in as a seeded tenant admin with `tenant:manage` (and `analytics:view` if the aggregate
   section is shown).
5. Tenant Settings → Languages has at least two enabled locales (for example `en-US`, `fr-CA`);
   a different locale (for example `de-DE`) is **not** enabled.

## Acceptance checks

| # | Check | Expected |
|---|---|---|
| 1 | Open `/admin/settings/audiences`, select an audience, look at “Add binding draft”. | Panel loads (required labels resolved); “Locale (optional)” is a native `<select>`, not a text input; its options are exactly `All locales` plus the tenant's enabled site locales in registry order (e.g. `en-US`, `fr-CA`); disabled/unconfigured locales are absent. |
| 2 | Choose `null` / “All locales”, leave page `/` (or a valid page), pick a published layout, approved goal event, 30 days; click **Add binding draft**. | A draft appears in the binding list marked as all locales; no client/server validation error. |
| 3 | Choose an enabled locale (e.g. `fr-CA`), same valid layout/goal/window; click **Add binding draft**. | A draft appears in the list scoped to that locale; no error. |
| 4 | With browser devtools or curl, POST `/api/audiences/definitions/<key>/experience-bindings` with the same valid body but `locale: "de-DE"` (a locale the tenant has not enabled). | HTTP 400 with `locale` validation (`locale 'de-DE' is not enabled for this tenant`); no new binding row for it. |
| 5 | Create a draft scoped to an enabled locale, then disable that locale in Settings → Languages, return to Audiences, and click **Activate** on that draft. | Activation is refused (locale no longer enabled) and the binding stays `draft`; no active binding for the disabled locale. Re-enable the locale for the tenant afterwards if this was not a disposable test tenant. |
| 6 | Regression: load the panel with existing bindings; verify the list still renders `binding.locale` or “all locales”, and the Add binding draft fields still submit for an all-locales binding after activating a valid locale-scoped one. | No console errors, no 4xx/5xx except the intentional check 4 rejection; existing binding presentation unchanged. |

## Evidence to record

- Merged main SHA and stack generation/SHA, plus `freshReset` true/false.
- URL at each check, screenshot(s) of the selector with options and of the created drafts, and the
  network/response status for the rejected `de-DE` create and the refused activation.
- What was actually seen (not inferred from tests); attach to this file and save screenshots under
  `docs/2026-12-29/walk-evidence/`.
- Walk queue id from `.dsh/control/walks.json`; complete with `--result passed|failed|blocked` and
  this file as evidence only after the checks above run on the merged stack.

## Already covered by scoped tests (not a substitute for this walk)

- Client component: native select options, loading state, failed load disables the selector and
  leaves all-locales valid, empty-locale list message, chosen enabled locale submitted —
  `packages/client/src/admin/components/audiences/AudiencesAdmin.binding.test.tsx` (5 tests).
- Server domain: tenant-scoped allowlist on creation, no write on rejection, activation recheck
  after the allowlist changes, null locale never reads the registry —
  `packages/server/src/domains/audiences/service.test.ts`.
- Tenant registry canonicalization: `loadSiteLocales()` is the same registry the server reads.

## Known residuals (not blocking this walk)

- `docs.service.siteLocales.read` computes locale usage for every create/activation guard; a cheap
  enabled-locales read is a P2 optimization, not a correctness issue.
- The new selector still reads its registry directly in the panel (matching the existing layout
  picker in this file) rather than through a catalog action — Standards P2, recorded for follow-up.
- Non-canonical locale tags from non-UI callers are rejected rather than normalized (the UI
  canonicalizes); strict by design.
