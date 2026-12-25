# L94 spec-driven-ui review — AI settings IA, Integrations tabs, paged model chooser, fetch-before-save

**Reviewer:** review-l94-ui (spec-driven-ui lane review)
**Date:** 2026-12-25
**Worktree:** `C:\Workspace\noname-lane-L61`, branch `lane/L94`, HEAD `e16e5874` (clean tree)
**Diff reviewed:** `e1ad3e9d..e16e5874` — 31 files, +1873 / −394
**Skill loaded:** `spec-driven-ui` (`C:\Workspace\noname\.dsh\skills\spec-driven-ui`) with `props-contract.md`

## Verdict

**PASS WITH FIXES**

No P0 or P1 defects found. The change follows the spec pipeline (layout spec + catalog, flat props, copy in
seed, actions through catalog handlers, no fetch in catalog components, typed registry composition, permission
and seed entries in sync), and all 237 scoped tests plus the full workspace typecheck pass. Two P2 items should
be fixed before merge: one i18n/spec-contract issue in the new `AdminTabs` props shape, and the missing ARIA
tab keyboard interaction model in both new tab strips. P3 items are cleanups/test-gap hardening.

## P0

None.

## P1

None.

## P2

### P2-1 — `AdminTabs.tabs` embeds copy inside a structural array, so no admin language pack can translate the new Integrations tab labels/descriptions

- `packages/layout-defaults/src/specs.ts:256-278` — `tabs: [{ id, label, description }, …]` inside
  `AdminTabs.props`.
- `packages/catalog/src/admin-components.ts:200-216` — schema repeats the same nested shape.
- `packages/client/src/admin/components/shared/AdminTabs.tsx:36-53` — renders `tab.label` and
  `tab.description`.

Why it matters: the repo's admin locale path (`packages/seeding/src/profiles/platform/admin-language-pack-seed.ts`)
builds its translatable vocabulary from **string** panel props only (`:138-150`; non-string props are recorded
as `"non-string"` and rejected by `validateAdminLanguagePack`, `:98-100`). `tabs` is an array of objects, so
the seed's new tab copy cannot be overridden by any pack — a pack naming `admin_panel.admin_integrations` →
`integrationsTabs.tabs` is rejected as "unknown or non-translatable panel prop". Before this change the same
copy lived in flat string props (`title`/`description` on `AdminCollapsibleSection`), which were translatable.
This also departs from `props-contract.md` § "Keyed structure + display names (nav, links)": structure array
and display-name record are sibling top-level props (`navItems` + `nav`), not labels nested inside the
structure.

Remedy: keep the structure in `tabs: [{ id }]` (or IDs only) and add sibling copy records/templates at the top
level, e.g. `tabLabels: z.record(z.string(), z.string())` and
`tabDescriptions: z.record(z.string(), z.string().nullable())` (all flat string/scalar values, all
translatable), then update `AdminTabs` to read `props.tabLabels[tab.id]` /
`props.tabDescriptions[tab.id]`, and update `adminIntegrationsSpec` and the label-pack vocabulary test with a
pack override for one Integrations tab to prove translatability. If product deliberately wants tab copy
non-translatable, record that exception in the decision doc and add a test asserting `tabs` is intentionally
excluded from the pack vocabulary.

### P2-2 — `role="tab"` interaction model is incomplete in both new tab strips (no arrow-key navigation / roving tabindex)

- `packages/client/src/admin/components/shared/AdminTabs.tsx:31-50` — every tab is a `role="tab"` button
  activated on click, all tabs stay in the Tab order, no `ArrowLeft`/`ArrowRight`/`Home`/`End` handler, no
  `tabIndex={current === tab.id ? 0 : -1}`.
- `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:2287-2310` — same hand-written
  tablist pattern duplicated inside the AI console (five tabs), also click-only.
- `packages/client/src/admin/components/shared/AdminTabs.test.tsx:66-77` — the only switching test clicks
  tabs; no keyboard test.

Why it matters: keyboard **reachability** is satisfied (buttons are in the Tab order; `hidden` on inactive
`role="tabpanel"` removes hidden content from focus, and Enter/Space activates a focused button), and the
tablist/tab/tabpanel + `aria-selected`/`aria-controls`/`aria-labelledby`/`hidden` wiring is correct. But
`role="tab"` carries the WAI-ARIA tabs interaction contract (one tab stop in the tablist, arrow keys move
selection, Home/End jump). Screen readers announce "tab 1 of 4" and users will expect arrow keys; currently
Tab walks every tab button before reaching the panel, and a future "converge on AdminTabs" change has to fix
two implementations.

Remedy: add roving tabindex and `onKeyDown` (ArrowLeft/ArrowRight wrap, Home/End) to `AdminTabs`, and either
use the same hook/component in `LlmSettingsAdmin` or extract the tablist into a shared primitive; add tests
that focus the first tab, press ArrowRight/End, and assert `aria-selected`, `tabIndex`, focus and visible panel;
also add a Tab+Enter test. Optionally associate the active description with the panel (`aria-describedby`).

## P3

1. **Decision/implementation drift on platform provider badges.** `docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md:65-68`
   says platform cards say **exactly one** of `Platform default route` / `Platform-funded models available` /
   `No platform-funded models`. `LlmSettingsAdmin.tsx:366-383` independently adds the default-route badge and
   the funded/no-funding badge, so the default provider renders **two** of the three (the test
   `llm-admin-components.test.tsx:1061-1084` asserts all three strings exist but does not pin exclusivity).
   Behaviour is truthful and matches the progress note; align the decision wording (or the badge logic) and
   pin the per-card exclusivity in the test.
2. **Platform LLM Models table remains an unbounded table.** The decision
   (`…DECISION…:71-74`) says "Use the same controls for the Models table (search + provider filter + 25 per
   page)" and the root cause cites the tenant table; the tenant table now pages/searches/filters
   (`LlmSettingsAdmin.tsx:1141-1293`), but `PlatformLlmAdmin.tsx:1058-1110` still renders every platform
   model. `platformLlmAdminLabels`/`PlatformLlmAdmin` schema gained the picker labels (so shared
   `ModelPicker` is covered in both consoles) but have no `modelFilterAllProvidersLabel`
   (`labels.ts:1054-1062`, `admin-components.ts:734-742`). If the platform table is intentionally exempt,
   record that in the decision; otherwise apply the same search/filter/pager and add the labels to the
   platform schema + labels seed. (`modelsNoMatchesLabel` already exists on both.)
3. **Stale route ownership comments.** `packages/catalog/src/admin-actions.ts:746` still says
   `/admin/settings/integrations` for the tenant AI console; `LlmSettingsAdmin.tsx:71` says
   `Admin → Settings → AI → AI & LLM`, while AI is now a top-level sidebar section. Update both to
   `/admin/settings/ai` and `Admin → AI → AI & LLM`.
4. **New type-erasure cast in orchestration handler.** `packages/client/src/core/actions/llm.ts:457`
   (`updateLlmCredential(created.id, patch as never)`) is new code. The catalog schema already types
   `modelAllowlist`/`defaultModel`; build a typed `LlmCredentialUpdateInput` from the validated fields
   instead of `as never`. (Existing casts at `llm.ts:416,474` and in `platform/registry.ts`/`handlers.ts` are
   pre-existing and out of L94 scope.)
5. **Pre-existing duplicate DOM ids when editing an org provider.** `LlmSettingsAdmin.tsx:234-236` uses fixed
   ids (`llm-provider-name`, `llm-provider-kind`, `llm-provider-baseurl`), and the always-rendered create form
   (`:456-461`) plus an opened edit form (`:411-419`) share them. The id-uniqueness test
   (`llm-admin-components.test.tsx`, "keeps every DOM id unique…") does not open a provider edit form. Pass an
   `idPrefix` (like `LimitsFields`) or scope the create form while editing, and extend that test.
6. **Schema/test hardening for `AdminTabs`.**
   - `admin-components.ts:204-213` does not refine `tabs` ids to be unique; duplicate ids would produce
     duplicate `aria-controls`/DOM ids and two selected tabs. Add a `.refine` for unique ids.
   - `llm-admin-specs.test.ts:202-204` checks there are four `AdminTab`s but not that their `tab` props equal
     the ids declared in `AdminTabs.tabs` (`email`/`inbox`/`webhooks`/`oauth`); a mismatch would render an
     empty tab and still pass. Pin the list.
   - `AdminTabs` is not in the `PARITY` table of `llm-admin-specs.test.ts`; seed↔schema extra-key drift for
     `AdminTabs` would not be caught (required-key omissions are caught by validation).
7. **Failed re-fetch does not invalidate a previously valid preview.** `LlmSettingsAdmin.tsx:481-517`: after a
   successful preview, `previewKey` stays equal to the key; if the user clicks Fetch again and the request
   fails, the old preview remains "valid" (old count + old selectable models) alongside the error alert.
   Clear the preview (or its key) at the start of `fetchModels`.
8. **`ModelPicker` local search/page survive a provider switch.** In the Add-key form the picker stays mounted
   while `restrict` is checked (`LlmSettingsAdmin.tsx:577-582, 685-691`), so changing provider keeps the prior
   search text/page (clamped to the last page) on the new provider's list. Reset via `key={providerId}` or
   lift/clear state on provider change.
9. **Minor a11y/status polish.** The preview result block and picker selected-count/page indicator are not
   live regions; new table columns use `<th>` without `scope="col"`; the active tab description is not linked
   to the panel. Low priority, consistent with existing admin styling.
10. **Test-gap notes (non-blocking).** No explicit assertion that
    `ACTION_PERMISSIONS.previewLlmProviderModels` equals `{ all: [INTEGRATIONS_MANAGE] }` — the spec test only
    checks presence (`llm-admin-specs.test.ts:228-236`) and `previewLlmProviderModels` is not in
    `WRITE_LLM_ACTIONS`; the route-level editor-403 matrix does cover the guard. No manifest test asserting a
    non-admin gets no `/admin/settings/ai` route, though `requiredPermissions` is pinned in
    `admin-registry-seed.test.ts:226-234`. No direct client test for `previewLlmProviderModels` in
    `auth/llm-settings.ts` (covered indirectly via action + component + server tests).

## Rule-check summary (spec-driven-ui)

| Rule | Result |
|---|---|
| Org-facing pages load from layout spec + catalog; no new hand-written React route | PASS — `adminAiSpec` seeded as `admin_ai` at `/admin/settings/ai`; Integrations uses catalog `AdminTabs`/`AdminTab`; no new route page |
| Flat props, no `config`/`labels` split | PASS — all new labels are flat schema props; `tabs` copy-in-structure is the P2-1 contract/i18n issue |
| Copy in layout props/seed, not TSX | PASS — new UI copy is read from flat props; no new user-visible TSX literals in changed components (existing `·` separators unchanged) |
| Actions through catalog handlers | PASS — Fetch uses `useCatalogSubmit` → `previewLlmProviderModels`; create/update via catalog actions; modal `window.confirm` is pre-existing pattern |
| No fetch in registered catalog components | PASS — no `fetch(` in `LlmSettingsAdmin`, `llm-admin-widgets`, `AdminTabs`, `PlatformLlmAdmin`; data calls live in `auth/llm-settings.ts` and action handlers |
| MountAction / useMountAction pattern | PASS — `loadLlmSettings` is a seeded `MountAction`; no `[execute]` mount effects; member/usage loads are user-triggered actions |
| Registry composition typed, no type-erasure | PASS for the diff — only new mapped entries in `adminComponents`; no new `as never`/`as any` at `defineRegistry` / composition boundaries (the new P3-4 cast is inside an action handler, not registry composition) |
| Server/domain helpers only in action handlers/server | PASS — preview service/route are server-side; client helper `previewLlmProviderModels` is called from the action handler |
| UI accessibility / keyboard / aria | FAIL-PARTIAL (P2-2) — correct tablist/tab/tabpanel + hidden + aria wiring and Tab reachability; missing arrow-key/roving-tabindex model in both strips |
| Label parity: schema ↔ seed ↔ source, both consoles | PASS — `llm-admin-specs.test.ts` parity (seed keys == schema keys; every schema key referenced in source) and `validateCatalogElement` pass for tenant, platform and integrations specs; all new tenant labels used; all new platform picker labels used by shared `ModelPicker`; no hardcoded copy found |
| No type-erasure / completeness of registry/capability/auth/seed entries | PASS — `AdminTabs`/`AdminTab` in catalog schemas, `COMPONENT_PERMISSIONS` `{}`, public-structural allowlist, `adminComponents`, `catalog-renderer-parity`; `ADMIN_ROUTE_PERMISSIONS.ai`, `ACTION_PERMISSIONS.previewLlmProviderModels`, `admin_ai` panel/spec/route seed, `AdminRouteId` union, `fr-CA` `admin_route.ai` + Agents section `IA`; `admin_ai` added to panel keys |
| Title/chrome ownership | PASS — `AdminTabs` (`title: "Integrations"`) is the first titled element in `adminIntegrationsSpec`; seed's `panelChrome` and client `panelChromeFromSpec` resolve "Integrations"; `adminAiSpec` first titled element is `LlmSettingsAdmin` ("AI & LLM"); Agents moved to section `AI` (orders 180-184) with AI route order 170 |
| No leftover AI sections in Integrations | PASS — AI elements removed from `adminIntegrationsSpec`; only email/inbox/webhooks/OAuth tabs remain |
| Preview route/action/schema/permission/wire | PASS — `POST /api/integrations/:orgId/llm/providers/:providerId/models:preview` in contracts route table + server router + client helper/action/state path; body `{apiKey}` strict, permission `integrations:manage`, audited `llm.provider.models_previewed` with no key, platform `baseUrl` projected to `null`; `importModels` is catalog-only and stripped before the strict create wire body; server tests cover 200/draft key/no rows/no secret/redaction/400 missing body/editor 403 |
| Tests pin spec/catalog/seed parity and new UI behavior | PASS with gaps — see P3-6 and P3-10; the main parity and new-behaviour tests are present and parent-failing in intent |

## Commands / counts run (in `C:\Workspace\noname-lane-L61`)

- `git status --short` before writing this file: clean; `git branch --show-current` → `lane/L94`; `git rev-parse HEAD` → `e16e587449a0bec7cbba131bd29a1d5227c928ad`; `git diff --stat e1ad3e9d..e16e5874` → 31 files, 1873 insertions, 394 deletions.
- `pnpm exec vitest run AdminTabs.test.tsx llm-admin-components.test.tsx llm-admin-specs.test.ts llm.test.ts capabilities.completeness.test.ts contracts/llm.test.ts server/llm/routes.test.ts server/llm/route-parity.test.ts admin-registry-seed.test.ts admin-language-pack-seed.test.ts` → **10 files / 140 tests passed** (exit 0, 34.83s). Notably: AdminTabs 3, llm-admin-components 26, llm-admin-specs 7, actions llm 24, routes 38, route-parity 4, seeding 10, language 15, capabilities 4, contracts 9.
- `pnpm exec vitest run catalog-renderer-parity.test.ts platform/registry.test.ts admin-manifest.test.ts AdminNav.test.tsx agent-review-surface.test.ts locale-admin-specs.test.ts locale-onboarding-specs.test.ts account-catalogue.test.ts auth/capabilities.test.ts composition/admin-overview.test.ts` → **10 files / 97 tests passed** (exit 0, 23.18s). (`admin-overview` logs `[swallowed] … Error: down` from its own failure-path fixtures; all assertions passed.)
- `pnpm -r typecheck` → **all 20 workspace projects Done** (exit 0).
- Not run / not valid: `biome check` on the changed file list — invocation passed the paths as one string and Biome processed **0 files** (exit 1, "No files were processed"); this is not a lint result, re-run with proper argument splitting before merge.
- Not run per brief: no DB reset, no seed run, no stack restart, no live browser walk. The lane still owes the live walk (AI nav item at 1440/375, Agents under AI, Integrations tabs, provider badges, fetch-and-select, paged pickers, fr-CA route/section rendering) after merge.

## Evidence notes

- Parent-failing style checks observed: provider role/key badge test, fetch-then-import-before-allowlist test, model picker paging/search/selection persistence, Models table search/paging/no-matches, AdminTabs hidden-panel switching, preview route draft-key/no-rows/no-secret/platform-redaction/400, action import orchestration, seed route/panel assertions, fr-CA route section coverage.
- Server SSRF check confirmed: preview goes through `endpoint.listModels` → `assertProviderBaseUrlAllowed` + `redirect: "manual"` (`packages/server/src/domains/llm/adapters/provider-client.ts:112-124`).
- Hidden-panel state preservation and `MountAction` survival are intentional per decision and tested in `AdminTabs.test.tsx`; note that all four Integrations tab groups' mount actions fire on initial panel load (same as the previous `details`-based collapsible sections).
