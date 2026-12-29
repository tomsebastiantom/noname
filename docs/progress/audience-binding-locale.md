# audience-binding-locale — audience binding locale selector

**State:** implemented, reviewed, final gates green; merge pending. Live walk requested (evidence owed).
**Branch / SHA:** `lane/L66-audience-binding-locale`, worktree slot L66 in `C:/Workspace/noname-lane-L67`; reviewed code at `da49b06d` on base `7f6d5fcd` (docs follow on the branch: walk request and ledger rename).
**Wave:** owner-requested follow-up (admin UX run `2026-12-26-admin-ux-rollout`)
**Owns:** audience binding authoring (client), audience locale policy (server)
**Updated:** 2026-12-29T04:45:00Z (America/New_York 23:45)

## Done

- `AudienceBindingForm` locale field is a native select populated from the tenant's canonical
  site locale registry (`loadSiteLocales()`, the same authority the server validates against);
  `All locales` remains the locale-agnostic option and maps to `null`. Loading, load-error, and
  zero-enabled-locale states are explicit; no free-text locale input remains.
- Server: `createAudienceService` owns one `requireEnabledLocale` policy used by binding
  **creation** and **activation**. A locale-scoped binding must be in the tenant's currently
  enabled site locales; a locale-agnostic binding never reads the registry. Activation loads the
  draft via the new `AudienceExperienceStorage.getBinding` port lookup before checking its locale.
- No compatibility layer per owner directive: the four new audience labels are required props
  supplied by `audiencesAdminLabels`; the dead `localePlaceholder` audience prop/label was
  removed. No optional-label fallbacks. Published panels must be re-seeded (`seed:admin-registry`).
- Reviews: Spec PASS after delta; DDD `/ddd-code-reviewer` 86/100 🟢 A after delta (P1 activation
  bypass and P2 duplicate read model closed); Standards reviewed with no P0/P1. Remaining
  Standards P2s are recorded below.
- Live walk requested in the host queue: `W-20261228-007` (`AUDIENCE-BINDING-LOCALE`), with the
  full checklist in [WALK-AUDIENCE-BINDING-LOCALES.md](../2026-12-29/WALK-AUDIENCE-BINDING-LOCALES.md).

## In flight

- Merge `lane/L66-audience-binding-locale` into `main` once the shared main worktree stops
  carrying uncommitted edits to `packages/catalog/src/admin-components.ts` /
  `packages/layout-defaults/src/labels.ts` (another active lane owns those edits right now).
- Then: re-run `bun run seed:admin-registry`, claim/complete walk `W-20261228-007` from merged
  `main` at a clean stack SHA, and attach evidence.

## Next

1. Merge after checking `git -C C:\Workspace\noname status --short` shows no dirty overlap with
   the branch paths; use `git merge --ff-only lane/L66-audience-binding-locale` from main.
2. `bun run seed:admin-registry`, then walk `/admin/settings/audiences` per the walk doc.
3. Record the merged SHA, stack generation, seed result and walk outcome in this ledger.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | Tenant locale source in the form | Raw tenant settings (`listEnabledContentLocales`); canonical site-locale registry (`loadSiteLocales`); new endpoint | `loadSiteLocales()` | Spec review showed raw settings can differ from the canonical registry the server checks (casing/duplicates/repair); one authority on both sides. | Revert form source |
| 2026-12-29 | Where to enforce the locale invariant | Client-only; HTTP route; injected port in `createAudienceService` | Port `AudienceEnabledLocalesReader` in audiences `ports.ts`, injected by bootstrap from `docs.service.siteLocales.read` | Keeps locale registry ownership in documents (hexagonal port, like routes' `readSettings`), applies to every caller, no cross-domain storage read. | Revert server hunks |
| 2026-12-29 | Binding lifecycle coverage | Creation only; creation + activation | Shared `requireEnabledLocale` guard on both; `getBinding` storage read before activation | DDD P1: a draft created under allowlist A could activate after allowlist B removes its locale. Pre-prod no legacy rule; invariant must hold at the effective transition. | Remove activation guard |
| 2026-12-29 | Labels / legacy | Optional labels with fallbacks; required labels | Required labels, seed supplies copy; remove unused `localePlaceholder` | Owner directive: pre-production, no legacy/backwards compatibility; optional fallback is a compatibility layer. | None; reseed panels |
| 2026-12-29 | Default binding locale | Tenant default locale; locale-agnostic | Locale-agnostic (`All locales`) | Field was optional and empty string already normalized to `null`; changing the default would silently narrow new bindings. | Set default to loaded default locale |
| 2026-12-29 | Locale load failure | Free text fallback; hide field; disable selector and keep all-locales submission | Disable selector, show error, keep `All locales` valid | Never offers a locale the tenant cannot be verified to allow; a null locale still has a defined contract and does not need the list. | Revert catch hunk |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Scoped tests after rebase onto `7f6d5fcd` | `bun test packages/server/src/domains/audiences packages/client/src/admin/components/audiences packages/client/src/admin/audience-admin.test.ts packages/catalog packages/layout-defaults` | 0 | 104 pass / 0 fail (21 files) |
| Server audience + agent draft tests | as above plus `packages/server/src/domains/agent/audience-draft-apply.integration.test.ts` | 0 | 50 pass / 4 skip / 0 fail (9 files) |
| Typecheck after rebase | `bun run typecheck` | 0 | server 1236 files, client 841, seeding 437; all packages clean |
| Lint | `bun run lint` | 0 | 3120 files, no problems |
| Format | `bun run format:check` | 0 | 3190 files formatted |
| Contracts | `bun run check:contracts` | 0 | 448 routes, 425 responders, 354 validated |
| Production build (review-fix commit) | `bun run build` | 0 | server, client, browser-sdk, CLI built |
| Full suite (pre-review-fix commit) | `bun run test` | 1 | 9522 pass / 159 skip / 3 fail; two timeouts passed in isolation; `scripts/dev-cli.test.mjs` failure is a pre-existing assuming-primary-checkout test (environment/tooling) |

## Review evidence

- Spec review: normal path satisfied; P2 client raw-settings vs server canonical-registry drift.
  Fixed with `loadSiteLocales()`; tenant-scoping, null-locale/no-registry-read, and loading-state
  tests added. Delta verdict: PASS.
- DDD review (`/ddd-code-reviewer`, three-step workflow): initial **84/100 🟡 B**, no P0, one
  P1 (activation bypass). Fixed with the shared guard + `getBinding` lookup. Delta verdict:
  **86/100 🟢 A**, both prior findings closed, no new P0/P1, no new P2 beyond residual
  pre-existing service size / no domain events / non-draft activation not explicitly tested.
- Standards review: no P0/P1. Remaining non-blocking P2s:
  1. `siteLocales.read` includes locale usage scanning/counts on each guard; expose a cheap
     enabled-locales read (optimization, not correctness).
  2. New locale read is a direct domain-helper call inside the catalog component, matching the
     existing layout picker and `PageEntryAdmin` precedent, against the literal spec-driven-ui
     guidance ("domain helpers only in actions"); candidate for a shared catalog action.
  3. Server requires exact canonical locale strings from non-UI callers; UI canonicalizes.
     Strict by design.
  4. Required labels mean previously published panels must be reseeded (this ledger and walk
     preconditions record it).
- Client tests: `AudiencesAdmin.binding.test.tsx` (5) cover select options `["", "en-US", "fr-CA"]`,
  loading state, submit `fr-CA`, failed load leaves disabled select + `All locales` + valid
  `locale: null` submit, and zero-enabled-locales message; no free-text locale input.
- Server tests: tenant-a rejects `de-DE`/`fr-CA` per its allowlist with no row written; tenant-b
  accepts `de-DE`; activation recheck rejects a `fr-CA` draft after allowlist switches to
  `["en-US"]` and leaves it `draft`; null-locale create + activate never read the registry.
- Full-suite failure classification: `scripts/dev-cli.test.mjs` expects
  `/primary|linked git worktree/` but from this linked worktree on the lane branch receives "is
  on branch …, not main"; a pre-existing test assumption tied to the primary checkout. The two
  timeouts (ZITADEL stub, provider transport) passed in isolation and appear load-related.
- Walk status: **REQUESTED, evidence owed**. Stack at request time is generation 15 / old SHA
  `56074db4`; walk must run from merged main after reseed and stack update.

## Blockers

- Merge waits on the shared main worktree's active uncommitted edits overlapping
  `packages/catalog/src/admin-components.ts` and `packages/layout-defaults/src/labels.ts`
  (another lane's flags work). No code blocker.

## Resume here

> Branch from `main` `7f6d5fcd` + this branch. Read
> [WALK-AUDIENCE-BINDING-LOCALES.md](../2026-12-29/WALK-AUDIENCE-BINDING-LOCALES.md). First check
> `git -C C:\Workspace\noname status --short` for overlap, then
> `git -C C:\Workspace\noname merge --ff-only lane/L66-audience-binding-locale`; run
> `bun run seed:admin-registry`; claim walk `W-20261228-007` from the merged stack and record
> evidence. Tests: `bun test packages/server/src/domains/audiences` and
> `bun test packages/client/src/admin/components/audiences` in the lane worktree.
