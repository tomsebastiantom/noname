# L103 — LLM catalogue + console decisions (D-039–D-042)

**Date:** 2026-12-26
**Lane:** `lane/L103-llm-console` (worktree `C:\Workspace\noname-lane-L62`)
**Base:** `3cb2e824` (includes L104/L106)
**Scope:** `packages/contracts/src/llm.ts`, `domains/llm/**`, `catalog` admin schema/actions, tenant and
platform LLM consoles, `layout-defaults` labels/specs, `seeding` admin packs, `auth` capability entry.

**Current-only correction (L112, 2026-12-26 owner instruction).** Pre-prod has no legacy/backward-
compatibility requirement. The flattened LLM enum labels, `noticeModelsImported` and
`modelFilterAllProvidersLabel` are required non-empty catalog props (`z.string().trim().min(1)`);
the composer's `fundingLabels` (`platform`/`tenant`) is required and non-empty with no wire-value
fallback. Pre-flatten and pre-D-039 stored specs are not kept parseable, the client has no
missing-label or notice fallback, and unknown future enum values still return the raw token. A
deploy must run `pnpm seed:admin-language` and `pnpm seed:admin-registry` to republish current
panels before the client is used.

## D-039 — fetched-source batch model import

**Decision.** Add an org-owned
`POST /api/integrations/:orgId/llm/providers/:providerId/models:import` (route-table key
`importProviderModels`, input `llmProviderModelImportInputSchema`) that accepts a bounded
(`LLM_MODEL_IMPORT_MAX = 500`), unique, non-empty `{modelId, displayName}` list and writes the rows
as `source: "fetched"` in **one** data-modifying CTE statement. The client `createLlmCredential`
handler calls it once before the single credential create; it no longer loops `addLlmModel`.

**Merge rules.** New rows are inserted `fetched` and `available=true`. An existing **fetched** row
only refreshes `display_name` (non-null incoming), `last_seen_at`, merged metadata and `updated_at`;
`available` is untouched, so an admin-disabled fetched row stays disabled. The conflict update is
filtered with `where llm_models.source = 'fetched'`, so a manual row is never renamed,
source-flipped or re-enabled. The refresh path (`applyModelFetch`) is unchanged and continues to
retire vanished `source='fetched'` rows; manual rows persist.

**Ordering / failure.** Import runs before credential creation; an import failure aborts create
(no credential). A credential failure leaves only the imported `fetched` rows, which refresh can
retire. The wire contract, catalog action (`importLlmProviderModels`), capability entry (same
`integrations:manage` permission) and route parity are additive.

**Precedent.** Open WebUI's source-tagged model catalogue and bulk model actions (models imported
from a provider keep their provenance), LiteLLM's provider catalogue sync (provider-scoped catalogue
refresh/import). Our selected-preview flow is the narrow slice of that pattern this console needs.

**Alternatives rejected.**
- *Keep N sequential manual adds before create* (previous L94 shape): rows stay `manual`, so
  refresh never retires them; N round trips; a later refresh silently leaves stale rows. Rejected
  as the defect D-039 names.
- *Import the whole provider list first, then restrict the key*: creates a fail-open window where a
  failed create leaves unrestricted fetched rows; rejected because every remaining row is not
  retirable as manual.
- *Create the credential first and refresh/PATCH afterwards*: leaves an unrestricted active key
  between calls; rejected by the existing fail-safe ordering.
- *Add a platform import route too*: the platform console has no draft-key preview flow and the
  platform catalogue is operator-managed; keeping the route org-owned preserves ownership. The
  platform action surface stays as-is.

**Rollback.** Remove the route/client call and revert the client loop to manual adds; imported rows
are ordinary `fetched` rows (refresh retires them), no schema migration is involved.

## D-040 — flat enum copy + full tenant `admin_ai` fr-CA pack

**Decision.** Flatten the eight nested value maps in `llmSettingsLabels` into 20 scalar string props
(`providerKindOpenaiCompatibleLabel`, `providerScope*`, `providerStatus*`,
`funding*`, `credentialStatus*`, `modelSource*`, `overrideState*`, `usageScope*`). The platform
label set's six maps are flattened the same way, and the platform Models filter adds
`modelFilterAllProvidersLabel`. `panelProps` spreads the flat table into the seeded spec; catalog
schemas declare the 20 tenant enum labels, the 16 platform enum labels, `modelFilterAllProvidersLabel`
and `noticeModelsImported` as **required non-empty strings** (`z.string().trim().min(1)`; L112
current-only correction). A pre-flatten or pre-D-039 stored spec is not a valid current spec:
`validateCatalogElement` rejects it, and the client has no missing-label or notice fallback. Client
reads go through `enumLabel`/`*Text` helpers in `llm-admin-model.ts`. A known enum value maps only
to **its own** member label; an unknown future value returns the raw enum value (forward tolerance,
never another member's label). `enumLabel` has no empty-label fallback: a validated current spec
always carries non-empty copy, so a missing label on an unvalidated raw spec fails fast.

The shipped fr-CA pack gains a complete `admin_panel.admin_ai.llmSettings` block covering every
translatable label (260 keys after flatten plus `noticeModelsImported`) and the new platform enum
scalars. The pack test now requires `admin_ai` and asserts exact key parity with
`llmSettingsLabels`, non-empty French values, no nested value maps, and all 20 scalar enum labels.
Existing pack placeholder/UTF-8 audits remain green.

**fr-CA scope and named residual.** D-040's full-pack closure is the tenant `admin_ai` panel
(`admin_panel.admin_ai.llmSettings`). The platform console `admin_platform_llm` remains partial:
50/245 base label keys translated, 195 missing (pre-existing; this lane added the 17 new flattened
enum/filter keys). The remaining platform translation is a named residual for a later
admin-language pack pass; this lane does not claim the whole AI console is translated.

**Precedent.** L94's `IntegrationsTabs` flat-string props (language-pack vocabulary sees top-level
string props only) and AccessAdmin's flat label precedent; OCR/Open WebUI style enum options are
rendered from label tables rather than nested config.

**Alternatives rejected.**
- *Extend the pack contract/validator to nested records*: makes every future pack able to override
  arbitrary record shapes, raises validation/merge complexity, and departs from the flat-props
  contract. Rejected (the brief's explicit alternative).
- *Keep the old map props in the schema as compatibility shims*: two sources of truth for enum copy
  and unflattened props remain in the spec vocabulary; AGENTS §3 forbids compatibility shims. The
  required scalar schema + seed/republish replaces the maps outright.
- *Keep the new scalar labels optional with fallbacks until the reseed*: leaves a second permissive
  schema and lets a published spec render without its enum copy. The owner's pre-prod current-only
  correction (L112) rejects that compatibility; old specs intentionally fail validation until
  `seed:admin-language` + `seed:admin-registry` republish the panels.

**Deploy / republish.** The pack and panel specs are seed data: after merge the coordinator runs
`pnpm seed:admin-language` (packs) and `pnpm seed:admin-registry` (panel spec migration) on the
merged SHA; `pnpm seed:demo` / `seed:demo:full` (depending on the target environment) for a fresh
demo. The registry seed's `mergeMissingPanelStringProps` adds the flat labels to already-published
`admin_ai` / `admin_platform_llm` panels without touching operator edits.
Pre-prod current-only: **run both seeds/republish before using the console**; until the registry
seed adds the required flat labels, an old stored spec does not validate and there is no fallback.
`AgentCreateComposer.fundingLabels` is a required object (`platform`/`tenant`, non-empty) with the
component reading it directly; a published composer panel that predates it must be republished from
the current seed spec (or recreated by a fresh seed) because the registry seed's missing-string
merge only adds string props, not the `fundingLabels` object.

**Deploy-order failure mode (mandatory reseed).** Deploy the panel seed/republish **before** the
client with required props is served. An old or unpublished panel that never received the required
flat labels fails `validateCatalogElement`; `withParsedProps` intentionally renders invalid props as
raw stored props, and a missing enum label then reaches `enumLabel(undefined)` and throws
`TypeError: Cannot read properties of undefined (reading 'trim')` (a missing
`noticeModelsImported` / `modelFilterAllProvidersLabel` renders empty). This is the no-fallback
failure the owner accepted in exchange for removing compatibility. Mandatory order after merge:
(1) `pnpm seed:admin-language`; (2) publish any pending draft that blocks label migration, then
`pnpm seed:admin-registry` (it skips a panel with an unpublished draft until that draft is published
and the seed is re-run); (3) for `admin_agents_create` panels that predate `fundingLabels`, republish
from the current seed spec (or fresh recreate); (4) verify the tenant/platform consoles live.

**Rollback.** Revert labels/schema/pack/seed changes and re-run both seeds; current-only required
specs apply in both directions, so old pre-flatten specs are not kept parseable.

## D-041 — one available-only model selector

**Decision.** `availableModelChoices` in `llm-admin-model.ts` is the single available-only catalogue
list used by every model picker/default in both consoles: Add-key (already filtered), edit-key,
org policy, member policy, platform key create/edit, platform policy and per-org override. The
widgets keep appending refs that are stored but not in the offered list — visible and selected,
never silently dropped — and `ModelPicker` keeps the uncheck path; `ModelRefSelect` renders an
unknown stored ref with its `modelId · provider` label. The server validation is unchanged: save
routes still reject an unavailable catalogue ref with `LLM_MODEL_NOT_ALLOWED`.

**Precedent.** Open WebUI/LiteLLM model pickers show only enabled/available catalogue rows while
existing selections remain visible; server-side validation remains the authority.

**Alternatives rejected.** Filtering only in the Add-key form (D-041's old state: edit/policy/member
still listed unavailable rows), filtering on the server reads (would hide admin-disabled rows from
the Models table/toggle, or create a second catalogue view), and silently pruning stored refs on
save (data loss and hides why a key/policy changed). Client-side offering + stored-ref retention +
unchanged server validation is the least surprising shape.

**Rollback.** Remove the helper calls; the widgets still accept the unfiltered list (behavior
returns to the old oversupply), no wire change.

## D-042 — shared searchable/filterable/paged Models catalogue

**Decision.** Extract `modelCatalogueView(models, providers, {search, providerFilter, page})` in
`llm-admin-model.ts` and use it in both the tenant and platform Models sections. It computes the
providers that currently have models, resets a provider filter whose option vanished to `""`,
searches over `modelId`, `displayName` and the resolved provider name, and returns the filtered
list plus a 25-rows/page window (`MODEL_TABLE_PAGE_SIZE`). Both consoles render the same
`ModelPager` from the shared widgets and keep search/page/filter state locally; the effective
filter is written back into state via an effect so a vanished option does not reappear as a stale
filter after a reload.

**Precedent.** LiteLLM/Open WebUI/OpenRouter admin model tables are searchable, provider-filtered
and paged (25/page is the tenant console's existing contract); the platform console now matches the
tenant table instead of a documented exemption.

**Alternatives rejected.** A platform-only copy (two divergent pager/search implementations, the
drift D-042 describes) and server-side pagination (the LLM catalogues are bounded org/provider
read models; a keyset/page wire change would add surface without a need). Shared pure helper is
the smallest shape that makes tenant/platform parity testable.

**Rollback.** Return the platform section to `models.map` and drop the helper; no schema or wire
change.

## Gate evidence (lane)

| Gate | Result |
|---|---|
| `vitest run packages/server/src/domains/llm` | 24 files passed / 1 skipped (real-DB `postgres-apply.integration.test.ts`), 359 tests passed / 3 skipped |
| `vitest run` client LLM files (`llm-admin-model.test.ts`, `llm-admin-components.test.tsx`, `core/actions/llm.test.ts`, `llm-admin-specs.test.ts`) | 4 files, 85 tests passed |
| contracts `llm.test.ts` | 10 passed |
| catalog tests | 5 files, 18 passed |
| layout-defaults tests | 4 files, 17 passed |
| seeding (`admin-language-pack-seed`, `admin-registry-seed`, `llm-seed`) | 3 files, 35 passed |
| auth `capabilities.test.ts` | 17 passed |
| client related actions (`admin-action-schemas`, `llm-refresh`, `platform-admin`) | 3 files, 18 passed |
| typecheck: contracts, server, client, catalog, layout-defaults, seeding, auth | all exit 0 |
| `pnpm check:contracts` | exit 0 |
| `pnpm check:surface` | exit 0 — 1821 files scanned, large-port budget not exceeded (LLM ports at 120 lines) |
| biome check on all changed files | exit 0 |

Not run in this lane (coordinator only): full `pnpm verify`, production build, live browser walk,
real-DB integration (`verify:db`, skipped here without `DATABASE_URL`), seed/republish.
