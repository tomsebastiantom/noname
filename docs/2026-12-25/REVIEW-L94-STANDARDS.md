# Standards review — L94 AI settings IA and model chooser

**Reviewer:** Standards reviewer (lane L94)
**Commit reviewed:** `e16e5874` on `lane/L94` (`feat(ai): split AI settings from integrations and add paged model chooser`)
**Base:** `e1ad3e9d` (`docs(ai): record OSS AI settings IA and model-picker research`)
**Worktree:** `C:\Workspace\noname-lane-L61` (tree clean at `e16e5874`)
**Scope:** 31 changed files / +1873 −394, engineering standards and correctness only (independent of the spec).
**Read:** `docs/AGENT-OPERATING-CONTRACT.md`, `docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md`, full diff
`e1ad3e9d..e16e5874`, the touched sources/tests, `docs/progress/L94.md`, and the seed/language-pack/props-contract context.

## Verdict

**PASS WITH FIXES.** No P0. Two **P1** findings (same client orchestration path, both in the
`importModels` create→refresh→apply flow) must be fixed before merge per contract §6b; the P2 items should be
scheduled/fixed in the same round where cheap. Everything else inspected — route auth/tenancy, preview SSRF
reuse, audit secrecy, no-storage preview, strict wire bodies, picker paging/selection, Models paging/filter reset,
AdminTabs mounted-hidden panels, typed registries and locale route coverage — holds up.

`pnpm -r build`, full `pnpm test`, a fresh reset + seed and the live walk were **not** run here (out of scope for a
read-only scoped review; the lead/coordinator owns them). The dev DB/stack was not touched.

**Worktree note (concurrency).** The tree was clean at the start of this review. By the end of the review, three
untracked files had appeared that this reviewer did **not** create: `docs/2026-12-25/REVIEW-L94-SPEC-DRIVEN-UI.md`,
`packages/client/src/admin/components/shared/IntegrationsTabs.tsx` and
`packages/client/src/admin/components/shared/TabList.tsx`. They are not part of `e16e5874`; all findings and line
numbers here are against the committed blobs of `e16e5874` (read before those files appeared), and nothing was
reset or edited in them by this reviewer. Whoever integrates should check whether another agent is concurrently
working in this worktree before committing P2 fixes.

---

## P1 — fix before merge

### P1-1 · `importModels` partial failure leaves an **active, unrestricted** credential (fail-open allowlist)

**Where:** `packages/client/src/core/actions/llm.ts:422-465` (create body 425-440, apply block 450-463);
`packages/server/src/domains/llm/service.ts:624-626,649-650`; `packages/server/src/domains/llm/entity.ts:230-238`.

**Mechanism:** with `importModels=true` and a restricting `modelAllowlist`, the action deliberately **omits**
`modelAllowlist` and `defaultModel` from the create body (lines 433-438) so the catalogue can be imported first.
`createCredential` stores `modelAllowlist: input.body.modelAllowlist ?? null` (service line 624) and activates the
key (`status: "active"`, line 646). `null` means *allow every catalogue model* (`credentialAllowlistAllows` returns
`true` when `modelAllowlist === null`, entity line 234). The chosen allowlist is only applied by the later
`models:refresh` + `PATCH` (action lines 452-458). If **either** call fails — provider `/models` 5xx/timeout on
refresh, a refresh that no longer returns a selected model, or a PATCH validation/network failure — the error is
caught (line 459-460), the console is refreshed (line 462), and the error is re-thrown (line 463). The row created
at line 441 has already committed: it stays **active** with `modelAllowlist: null`, so members can use every model
of that provider instead of the admin's chosen subset. There is no rollback, disable or fail-closed interim state.

**Why the shape is wrong:** the contract is "no partial state that silently enrols a wider policy". The credential
is the authorization boundary for the allowlist; create-before-validate is required because the model rows do not
exist yet, but that means the intermediate row must be *deny-all* (or non-servable), not *allow-all*.

**Remedy (root cause):** make the intermediate state fail-closed and atomic enough to be safe:
- When the user chose an allowlist (`input.modelAllowlist !== undefined` and non-null), create the credential with
  `modelAllowlist: []` (deny-all) instead of omitting it — `validateCredentialModelPolicy` accepts `[]` and
  `credentialAllowlistAllows` is false for every model — then refresh and PATCH the real allowlist/default. If the
  refresh or PATCH fails, the key remains unusable until the admin fixes it (it can be edited on the key card).
- Where `modelAllowlist` is not being restricted (`undefined`/`null`), leaving it null is intended; only the
  `defaultModel` may be pending, which is harmless.
- Alternatively (or additionally), on apply failure revoke/disable the just-created credential (`revokeLlmCredential`
  already exists) and surface the failure. Do not leave an active fail-open row.
- Add a parent-failing test: `refreshLlmCredentialModels` rejects (and the PATCH path rejects) → assert the
  credential exists and is not allow-all (`modelAllowlist: []` or revoked) and that an error is surfaced.

### P1-2 · The apply failure is **silently swallowed** in the UI because the error state is discarded by the keyed remount

**Where:** `packages/client/src/core/actions/llm.ts:447-464` (note the false comment at 447-449);
`packages/client/src/core/actions/llm.ts:245-248` (`refreshConsole` sets `loadedAt: Date.now()`);
`packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:1114` (`key={`create:${loadedAt}`}`);
`packages/client/src/core/use-catalog-submit.ts:33-56` (catch sets local `catalog.error`).

**Mechanism:** on apply failure the action **reloads the console before throwing** (line 462), which writes a new
`STATE.loaded.loadedAt`. That changes the key of `CredentialCreateForm` (`create:${loadedAt}`, line 1114), so React
unmounts the form and mounts a fresh instance. The thrown error is caught by `useCatalogSubmit.run`, which calls
`setError(formatCatalogError(err))` on the **unmounted** hook instance (use-catalog-submit line 53); the fresh
instance's `catalog.error` is `null`, and no shared-state error/notice is written when `applyError` is re-thrown. No
other surface renders action errors (`LlmSettingsAdminBody` only shows `loadError` and `notice`). Net result: the
partial failure is invisible in the UI — the form resets to blank, the new key appears in the refreshed list, no
error alert, no notice, and (P1-1) possibly without the chosen allowlist.

The inline comment "A refresh/update failure is surfaced, never swallowed; the console is reloaded first so the
newly created key is visible for a retry" is therefore **incorrect** on both halves: the failure is swallowed by
the remount, and "for a retry" would create a duplicate key because the first key already exists.

**Remedy:** keep the failure in state that survives the reload, and stop keying the form on every reload:
- Before `refreshConsole` on the partial path, write an explicit shared-state outcome (e.g. a `notice` kind
  `credentialApplyFailed` with the typed error/label, or `STATE.error`) that `LlmSettingsAdminBody` renders; the
  newly created key must be shown while the warning says the key was created but its allowlist/default was not
  applied. Only refresh the form when the list actually needs it; do not derive the create form's key from
  `loadedAt` (use a dedicated reset counter that bumps only on a successful create, or hoist submit error state into
  `ADMIN_STATE`).
- Fix the comment at 447-449 to match the actual behaviour.
- Add a parent-failing component test: mock refresh (or the PATCH) to reject → assert a visible error/warning
  containing the typed failure and that the new credential was created; assert the form does not silently reset
  as if it succeeded. Also test the non-import path's `refreshConsole` failure (key was created, error visible).

---

## P2 — schedule/fix in this round

### P2-1 · `AdminTabs` ↔ `AdminTab` pairing is unvalidated: a mistyped tab id silently renders nothing

**Where:** `packages/catalog/src/admin-components.ts:200-224` (`tabs[].id` and `AdminTab.tab` validated
independently); `packages/client/src/admin/components/shared/AdminTabs.tsx:36-51,60-72`;
`packages/layout-defaults/src/specs.ts:250-282`; `packages/client/src/admin/llm-admin-specs.test.ts:185-204`.

**Mechanism:** `AdminTabs` renders the tabs it declares and `AdminTab` shows only when `context.active ===
props.tab`. Nothing checks that each `AdminTab.tab` is a declared tab id, that every tab has a panel, or that tab
ids are unique. A typo (`tab: "webhook"` vs `tabs[].id: "webhooks"`) hides that group's content forever, with no
validation error and no runtime signal. The spec test only asserts "4 AdminTab elements" and the tab labels; it
does not assert the pairing. `llm-admin-components.test.tsx` does not exercise the Integrations tabs either.
(`AdminTab` returning `null` outside a context is likewise silent — tested at `AdminTabs.test.tsx:79`.)

**Remedy:** validate the pairing where the spec is validated (seed/spec contract test): every `AdminTab.tab` is in
the enclosing `AdminTabs.tabs[].id`, every `tabs[].id` has exactly one `AdminTab`, ids unique; and/or expose the
declared ids through the context so `AdminTab` throws/warns or renders an explicit structural error for an unknown
tab. Add a test that a mistyped `AdminTab.tab` fails the spec check (and keep the orphan test intentional if
desired).

### P2-2 · Both new tab strips regress the repo's keyboard/roving-tabindex pattern

**Where:** `packages/client/src/admin/components/shared/AdminTabs.tsx:36-51`;
`packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:2287-2309`.
Existing precedent that is not followed: `packages/client/src/admin/components/platform/AdminRoutesManager.tsx:1785-1809`
(`ArrowLeft/ArrowRight/Home/End`, roving focus) and `:1857-1887` (`tabIndex={active ? 0 : -1}`, `onKeyDown`,
`tabRefs`).

**Mechanism:** both strips use `role="tablist"`/`role="tab"` with `aria-selected`/`aria-controls` (good) but every
tab button stays in the Tab order and arrow keys/Home/End do nothing. WAI-ARIA tabs expect roving `tabIndex` and
arrow-key navigation, and this repo already implements exactly that in `AdminRoutesManager`. Keyboard users must
Tab through every tab and the panel content; this is an accessibility regression in a shared admin component
introduced by this change. The new `AdminTabs.test.tsx` only clicks tabs.

**Remedy:** extract the `AdminRoutesManager` keyboard behavior (roving tabindex + Arrow/Home/End + focus move) into
the new shared tab primitive (or into `AdminTabs` itself), use it in both `AdminTabs` and the AI console tab strip,
and add keyboard assertions (ArrowRight/ArrowLeft/Home/End move focus and selection) to `AdminTabs.test.tsx`.

### P2-3 · `AdminTabs` tab copy is nested in a config array, against the flat-props contract, and is untranslatable by the language-pack pipeline

**Where:** `packages/catalog/src/admin-components.ts:200-215` (`tabs: z.array(z.object({id,label,description}))`);
`packages/layout-defaults/src/specs.ts:252-274`; `.dsh/skills/spec-driven-ui/props-contract.md:80-93`;
`packages/seeding/src/profiles/platform/admin-language-pack-seed.ts:118-160`.

**Mechanism:** the props contract says keyed structure and display names are **sibling top-level props**
(`navItems: [{id, href}]` + `nav: {id: label}`), never a structure array that also owns copy. `AdminTabs` puts
`label`/`description` inside `tabs[]`. Consequence beyond convention:
`adminLanguageVocabularyFromSeeds` classifies only top-level string props as translatable — any non-string prop is
recorded as `non-string` — so the four Integrations tab labels/descriptions can never be translated through an
admin language pack. (The fr-CA route/section coverage for `ai` and the moved `agents.*` routes *is* correct and
tested.) Flat props would also keep the four tab labels/descriptions visible to the label-pack validator.

**Remedy:** change the schema/seed to `tabs: [{ id: z.string().min(1) }]` plus sibling flat maps (e.g.
`tabLabels: z.record(z.string(), z.string())`, `tabDescriptions: z.record(z.string(), z.string().nullable())`), or
flat per-tab props; update `AdminTabs`, the seed and the spec test. Add the new English copy (and fr-CA for
`admin_panel.admin_integrations` / `admin_ai` if the pilot is meant to cover them) once the vocabulary can see it.
If the nested shape is kept deliberately, record the decision and teach the language-pack vocabulary/test about
nested tab labels rather than silently leaving them untranslatable.

### P2-4 · Non-destructive seeding means an existing deployment does **not** get the new IA without an ops step

**Where:** `packages/seeding/src/profiles/platform/admin-registry-seed.ts:77-93,171-240,283-296`;
`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:147-148,482-490,546-595`;
`docs/progress/L94.md` (Next says "fresh reset + seed", no upgrade/republish instruction);
`docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md:99-106` (verification says fresh reset).

**Mechanism:** `seedAdminRegistry` is intentionally non-destructive:
- For an already-published spec panel it only calls `mergeMissingPanelStringProps` (`:82-115`), which adds missing
  **string props to same-type, same-element-id** elements. `admin_integrations`'s new spec has entirely different
  elements (`integrationsTabs`, `emailTab`, …) than the published old spec (`sectionLlm`, `sectionComms`, …), so the
  old mega-page spec is left untouched (its `llmSettings` element does receive the new label strings, so it will not
  crash). The new `admin_ai` panel and `ai` route are created/published, but the Integrations page keeps the old
  `AdminCollapsibleSection` layout with an AI & LLM section.
- For an already-published route the seed does nothing (`needsPublish` is false for published rows, `:287-291`), so
  the existing `admin_route.agents*` rows keep `section: "Settings"`, orders 150–154; only the brand-new `ai` route
  is created (with `section: "AI"`).

Result on an existing DB after `pnpm seed:admin-registry`: AI appears as a new nav item, but Agents still sits
under Settings and Integrations still renders the old mega-page with AI inside it (duplicate AI surface), until the
old panel/route documents are replaced/republished. Fresh reset+seed hides this. This matches the L3/L4 precedent
recorded in `docs/progress/L3.md:156` and `docs/progress/L4.md:128-129,151`.

**Remedy (ops/deployment step, and record it):** the wave/lane notes and closure doc must state that on existing
tenants the seed alone is insufficient: after `pnpm seed:admin-registry`, either (a) recreate/republish
`admin_integrations` from the new spec and update/delete-and-reseed the `admin_route.agents*` rows (section `AI`,
orders 180–184), or (b) reset the admin registry / dev DB (the fresh-reset path used for the walk). Add an upgrade
verification (`seed` on a pre-L94 DB → assert the IA visibly changes), not only fresh-install evidence. No schema or
migration change is needed.

### P2-5 · Three hand-rolled copies of the same tab strip; the AI console does not use the new shared `AdminTabs`

**Where:** `packages/client/src/admin/components/shared/AdminTabs.tsx:24-57`;
`packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:2219-2228,2287-2400`;
`packages/client/src/admin/components/team/AccessAdmin.tsx:20-24,38-58`.

**Mechanism:** the commit adds a generic `AdminTabs`/`AdminTab` pair, then re-implements the same
`role=tablist`/`role=tab`/`tabpanel` markup, id scheme and tab-class strings inline in `LlmSettingsAdmin` (new in
this commit: the AI console previously had no tab strip). `tabClass` is also duplicated verbatim in `AdminTabs`
and `AccessAdmin`. The three copies already differ (context ids vs hardcoded `llm-tab-*`, `useId` vs fixed ids,
keyboard none, `hidden` panels vs `AccessTab` unmount/URL-nav), and a fix such as P2-2/P2-1 has to be repeated in
each. This is avoidable drift on a repo that centralises registries and primitives.

**Remedy:** extract the strip into one shared primitive (e.g. a `TabStrip` with `tabs`, labels, roving tabindex and
keyboard handling) and have `AdminTabs`, the AI console and `AccessAdmin`'s links consume it (the AI console's
panels can stay section components rather than `AdminTab` children); or move the AI console's five tabs into the
layout spec/`AdminTabs`. At minimum share the tab class helper and the keyboard handler.

---

## P3 — cleanups, robustness, test gaps

1. **Untyped `as never` at the new PATCH boundary** — `packages/client/src/core/actions/llm.ts:453-458`: `patch` is
   `Record<string, unknown>` cast `as never` into `updateLlmCredential`. The update contract is strict
   (`llmCredentialUpdateInputSchema`), so a typo is either hidden by the cast or a runtime 400. Build a typed
   `LlmCredentialUpdateInput` (`{ modelAllowlist?, defaultModel? }`) and drop the cast. (The same pre-existing cast
   exists at line 474 for `updateLlmCredential`, so fixing both is cheap.)

2. **Preview route duplicates the test-route baseUrl projection and re-reads providers (TOCTOU)** —
   `packages/server/src/domains/llm/http/routes.ts:453-458` is a copy of the test route at `:411-416`, and performs
   a second `service.listProviders` read after the provider call. If the provider disappears between preview and
   the second read, `provider` is undefined and `baseUrl` is returned **unprojected**. The service already holds the
   resolved provider and its `scope` (`previewProviderModels`, `service.ts:885-912`). Project `baseUrl` to `null`
   for platform providers inside the service (org scope) or return `providerScope` from the result, and remove the
   second read. (The existing test route has the same shape; fixing preview first is in-scope.)

3. **`previewProviderModels` supports `scope: "platform"` with no caller and no test** —
   `packages/server/src/domains/llm/service.ts:885-912,1606`; the only caller is the org route
   (`routes.ts:447-452`, hardcoded `scope: "org"`). The decision says the platform console does not use the tenant
   preview route. Either narrow the service signature to org or add a platform route/test; today it is an
   unexercised dead branch.

4. **`AdminCollapsibleSection` is now dead production code** — after moving Integrations to `AdminTabs`, no spec or
   seed references `AdminCollapsibleSection`; it remains only in the registry, `COMPONENT_PERMISSIONS`, the
   completeness list and tests (`packages/client/src/admin/components/shared/AdminCollapsibleSection.tsx`,
   `packages/client/src/admin/registry.ts:35,79,100`, `packages/catalog/src/admin-components.ts:161`). Contract §3
   says "delete the old path". Delete the component/schema/permission entry, or record that it is retained as an
   intentionally reusable generic component.

5. **Duplicate extra rows in `ModelPicker` when stored selection contains duplicate keys** —
   `packages/client/src/admin/components/integrations/llm-admin-widgets.tsx:285-294` appends every selected key
   not in the catalogue; `modelRefsKey` (`:205-207`) preserves duplicates and the allowlist schemas/service do not
   dedupe (`llmCredentialUpdateInputSchema` / `validateCredentialModelPolicy`). A duplicated stored ref renders two
   rows with the same React key and two checkboxes bound to one key. Dedupe when building rows (and/or enforce
   unique allowlist refs in the contract/service). Also note extras are appended **after** all catalogue rows, so
   with paging they are only visible on the last page or via search; selection is preserved and the count shows
   them, so this is not a drop — just flag the interaction.

6. **ModelPicker keeps stale search/page when its catalogue context changes** —
   `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:577-582` clears selection/default/preview
   on provider change but does not reset `ModelPicker`'s local `search`/`page`; the picker is not keyed by
   `providerId`. Switching provider while `restrict` is on can show "No models match this search." with a stale
   query. Key the picker by provider (or reset via a prop change) and clear the query on provider switch.

7. **Models table can keep a stale provider filter that the select no longer offers** —
   `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:1147-1166,1208-1223`: options come from
   `providersWithModels`; if a reload removes all models of the selected provider, `providerFilter` still filters
   the table to it while the `<select>` displays the fallback "All providers", and the table says "No models match
   this search." Treat the filter as effective only when the provider is in `providersWithModels`, or reset it when
   the option disappears.

8. **Stale/wrong comments** (fix alongside the code):
   - `packages/client/src/core/actions/llm.ts:447-449` — "failure is surfaced, never swallowed; … visible for a
     retry" (see P1-2; retry creates a duplicate).
   - `packages/server/src/domains/llm/http/audit.ts:26` — "Write one audit row for a mutation that has already
     committed"; the preview route now audits a read-only discovery (`llm.provider.models_previewed`) with no
     mutation committed. Update the doc/comment (and note the read audit is intentional).
   - `packages/client/src/admin/components/integrations/llm-admin-widgets.tsx:88` — "the same pager shape the replay
     list uses"; `SessionReplayAdmin.tsx:543-580` has First/Previous/Next + "Page N" (no Last, no "of Y").
   - `packages/catalog/src/admin-actions.ts:766-768` — "the handler strips it"; the client handler builds a body
     that never includes `importModels` (the server schema is strict and would 400 it). Say that.
   - `packages/client/src/admin/components/integrations/llm-admin-widgets.tsx:72-73` model choice comment is fine;
     `LlmSettingsAdmin.tsx:78-82` tab description is fine.

9. **Test gaps that exercise "the boundary"** (some tied to P1s):
   - Partial failure of create→refresh→apply (refresh fails; PATCH fails) and its visible error — absent.
   - "No import after changing the key": the clearing in `LlmSettingsAdmin.tsx:609-616,577-582` is not tested; add
     a component test that fetches, edits the key, and asserts create body has no `importModels`/allowlist and no
     refresh call (also that the fetched rows disappear).
   - Picker: extras outside the catalogue stay selected/visible under search+paging, duplicate selected keys,
     page clamp when rows shrink, and multi-term search semantics — none tested. The current search test at
     `llm-admin-components.test.tsx:1200` is named "without losing the search across pages" but only searches
     after paging; it does not assert search survives a page change.
   - Preview: cross-tenant provider (`OTHER_ORG_PROVIDER`) is not exercised on the new route (the shared
     visibility rule exists elsewhere, so this is coverage, not a defect); a redirect/SSRF assertion on the preview
     path is inherited from `provider-client.test.ts` but not asserted at the route.
   - `AdminTabs`: keyboard behavior and tab↔panel pairing are untested; orphan `AdminTab` silently rendering
     nothing is asserted as desired behavior (`AdminTabs.test.tsx:79-92`).
   - `createLlmCredential` action test (`llm.test.ts:453-493`) covers only the happy import path; the wire-body
     omission is asserted and good.

10. **Search semantics (both pickers) are a space-joined substring match** —
    `llm-admin-widgets.tsx:295-303`, `LlmSettingsAdmin.tsx:1152-1160`: `[modelId, displayName, providerName].join("
    ")` then `.includes(query)`. Multi-field queries such as `"gpt openai"` fail because fields are joined by a
    single space (and a missing display name creates a double space). Single-token search (the tested case, e.g.
    `long-29`, `m-24`) works and searches across provider name. If multi-term search is expected, tokenise the
    query and require every term; otherwise document the single-substring semantics.

11. **Localization coverage is partial by design** — `admin_route.ai` and the moved `agents.*` sections are in the
    fr-CA pack (`admin-language-packs/fr-CA.json:85-118`) and the 15 pack tests pass, but there is no fr-CA entry
    for `admin_panel.admin_ai` (the AI console's new labels) or `admin_panel.admin_integrations`; English fallback
    is used. Combined with P2-3 this means the new AI/Integrations copy is English-only in the pilot. Acceptable
    if intentional; record it or add the pack entries once P2-3 is resolved.

---

## Checked and found sound (evidence)

- **Preview auth / tenancy / scope spoofing.** `routes.ts:437-476`: `routeOrg` (store-slug resolution +
  `assertActingOrg`, cross-org → 404) → `requireOrgLlmActor(c, ORG_LLM_PERMISSIONS.credentials)` (human with
  `integrations:manage`; guests 401, agents/other permissions 403) → strict body parse. The body schema
  (`contracts/src/llm.ts:380-385`) is `.strict()` and contains only `apiKey`; `scope` is hardcoded `"org"` in the
  route, so a caller cannot spoof scope. `previewProviderModels` resolves the provider with
  `loadCatalog` + `requireProviderVisible` (`service.ts:885-912`; `:175-211`), which exposes only platform +
  the caller's own org providers, so another org's provider is `LLM_PROVIDER_NOT_FOUND` (404). The authorization
  matrix test derives from the route table, asserts 24 rows, and now includes the preview route
  (`routes.test.ts:173-203`).
- **SSRF / redirect protection reuse.** Preview calls the injected endpoint port → `listProviderModels`
  (`adapters/provider-client.ts:108-159`), which re-runs `assertProviderBaseUrlAllowed` and uses
  `redirect: "manual"`, rejecting 3xx; errors carry no key or provider payload. No new fetch path or weaker
  client was added. Provider endpoint failures are typed, not silent empty lists.
- **Secret handling / audit.** `writeLlmAudit` metadata for preview is `{ providerId, modelCount }` and the
  subject is `llm.provider` (`routes.ts:459-467`); the draft key never enters audit metadata or logs.
  `routes.test.ts:837-871` asserts the draft key is absent from both the response and audit events, and that a
  missing body is a 400 with no audit row. `DRAFT_SECRET` is also asserted absent from the platform-provider
  preview response (`:873-891`).
- **No DB writes on preview.** The service only reads the visible provider catalogue and performs the provider
  GET; the route only audits. `routes.test.ts:837-871` asserts models and credentials are unchanged
  (`models.size`, `credentials.size === 0`). The `modelPreview` state is client-side only and carries no key
  (the key lives in component local state and the temporary `previewKey` guard is never rendered/copied into
  shared state, `LlmSettingsAdmin.tsx:490-492`).
- **Base URL projection.** Platform provider base URLs are `null` in the preview response
  (`routes.test.ts:873-891`: private `http://10.0.0.5:8080` never appears). See P3-2 for the duplicated second
  read/TOCTOU cleanup.
- **`importModels` never reaches the wire.** The action builds the create body explicitly from known fields
  (`llm.ts:425-440`); the server create route still parses the strict `llmOrgCredentialCreateInputSchema`
  (`routes.ts:211-214`); the component test asserts the actual POST body is exactly `{providerId,label,apiKey}`
  (`llm-admin-components.test.tsx:1086-1157`), and the action test asserts the auth call body omits
  allowlist/default (`llm.test.ts:453-493`). `adminActionSchemas.createLlmCredential` extends the action schema
  with `importModels` for the client engine only.
- **No import after changing the key.** `previewValid` ties the preview to the current provider and the current
  trimmed key via local `previewKey` (`LlmSettingsAdmin.tsx:495-502`); changing provider or key clears `previewKey`,
  `selected` and `defaultModelKey` (`:577-582`, `:609-616`); `importModels` is only true for an org-owned provider
  with a valid preview (`:533`); platform providers never import (their catalogue is platform-owned). Good logic;
  add the missing test (P3-9).
- **Picker paging/search/selection.** `ModelPicker` (`llm-admin-widgets.tsx:265-360`) pages 20 at a time with
  First/Previous/Page N of Y/Next/Last; selection is owned by the parent, so toggles survive paging and search;
  extras not in the catalogue are appended as checked rows (counted in "N selected") rather than dropped; page is
  clamped with `safePage`; search/filter resets page. `ModelsSection` pages 25, searches modelId/displayName/provider
  and resets page on search/provider filter (`LlmSettingsAdmin.tsx:1144-1166,1197-1223`). Tests cover paging,
  selection restore across pages, search across all rows, and provider filter reset (`llm-admin-components.test.tsx`
  1159-1240; plus the platform picker at `:1583`).
- **Models table search/filter reset.** Search and provider filter both `setPage(0)`; `safePage` clamps when
  results shrink; empty table shows the no-matches copy; pager hidden when ≤1 page. (Stale filter edge: P3-7.)
- **AdminTabs mounting, IDs, state.** `AdminTabs` uses `useId()` for unique ids and `aria-controls`/
  `aria-labelledby`, `aria-selected`, `role=tablist/tab/tabpanel`; `AdminTab` uses `hidden` (not unmount), so
  in-progress edits and MountAction results survive switches; active description updates; fallback to first tab if
  the active id disappears. `AdminTabs.test.tsx` passes (3 tests). `AdminTabs` is not marked transparent, so
  `panelChromeFromSpec` picks its `title`/`description` as the page chrome ("Integrations"), and the seed test
  asserts that (`admin-registry-seed.test.ts:221-239`, `llm-admin-specs.test.ts:185-204`).
- **Registries/ownership conventions.** Contract in `packages/contracts/src/llm.ts` (route table + strict input);
  server route/service in the LLM domain; client transport in `auth/llm-settings.ts` using `llmPath` +
  `apiFetchDataParsed` with the response schema; action in `core/actions/llm.ts`; no hand-written `fetch` in
  components. `AdminRouteId` gained `"ai"`, `ADMIN_ROUTE_PERMISSIONS.ai` = `integrations:manage`, route `ai` added
  to `ADMIN_ROUTE_SEEDS`, `AdminTabs`/`AdminTab` added to component registry, admin schemas and
  `COMPONENT_PERMISSIONS`/completeness test, `useAdminRouteState("ai")` on the console. `check:contracts` reports
  the preview route as validated.
- **Seeding on a fresh DB.** New `admin_ai` panel/route and the `admin_integrations` AdminTabs spec seed/publish;
  the seed test asserts `/admin/settings/ai` (title/section/order/permissions/panelRef), Agents section `AI`, and
  Integrations panel title/description (`admin-registry-seed.test.ts:221-239`). Language pack route/section coverage
  passes. (Upgrade path: P2-4.)
- **Locale.** fr-CA adds `admin_route.ai` ("IA et LLM", section "IA") and moves all five `agents.*` route entries to
  section `IA`; `admin-language-pack-seed.test.ts` (15 tests) passes its full route/section consistency checks.
- **No P0-class issues found** in tenancy, secrets, SSRF, wire validation, or contract ownership.

## Commands actually run (this worktree, read-only; no DB/stack touched)

| # | Command | Exit | Observed result |
|---|---|---|---|
| 1 | `git -C C:\Workspace\noname-lane-L61 status --short; rev-parse HEAD; branch --show-current` | 0 | clean tree, `e16e587449a0bec7cbba131bd29a1d5227c928ad`, `lane/L94` |
| 2 | `git diff --stat e1ad3e9d..e16e5874` | 0 | 31 files changed, +1873 −394 |
| 3 | `pnpm exec biome check @<28 changed ts/tsx/json files>` | 0 | "Checked 28 files in 482ms. No fixes applied." |
| 4 | `pnpm --filter @noname/auth --filter @noname/catalog --filter @noname/contracts --filter @noname/layout-defaults --filter @noname/client --filter @noname/server --filter @noname/seeding typecheck` | 0 | 7/7 packages `Done` |
| 5 | `pnpm check:contracts` | 0 | routes 437, responders 414, validated 343, unvalidated responders 71, todo 0, wire-named 0 |
| 6 | `pnpm check:surface` | 0 | surface ok, 1783 files scanned |
| 7 | `pnpm exec vitest run <12 scoped files>` | 0 | **12 files / 186 tests passed** (list below) |
| 8 | `pnpm exec vitest run <10 surrounding files>` | 0 | **10 files / 102 tests passed** (list below) |

Scoped Vitest batch (command 7): `llm-admin-components.test.tsx` (26), `AdminTabs.test.tsx` (3),
`llm-admin-specs.test.ts` (7), `core/actions/llm.test.ts` (24), `contracts/src/llm.test.ts` (9),
`server/domains/llm/http/routes.test.ts` (38), `route-parity.test.ts` (4), `service.test.ts` (40),
`adapters/provider-client.test.ts` (6), `admin-registry-seed.test.ts` (10), `admin-language-pack-seed.test.ts` (15),
`capabilities.completeness.test.ts` (4).

Surrounding batch (command 8): `auth/capabilities` (16), `auth/permissions` (18), `auth/tenant-roles` (9),
`platform/admin-layout` (5), `admin-panel-capabilities` (4), `admin-manifest` (17), `platform/registry` (6),
`admin-spec-contract` (4), `admin/account-catalogue` (15), `admin/locale-admin-specs` (8).

**Not run:** `pnpm -r build`, full `pnpm test`, repo-wide `pnpm check`, fresh reset/migrate/seed, live browser walk
(lead/coordinator owns these; another lane is active on the shared DB/stack).

## Merge recommendation

Fix **P1-1** and **P1-2** (they are one path and can be fixed together with a partial-failure test), then re-run the
scoped batch + `typecheck` + `biome`; schedule or fix P2-1…P2-5 in the same round. Record the upgrade/republish
ops step (P2-4) in the lane/closure notes before the wave walk. Verdict stays **PASS WITH FIXES**.
