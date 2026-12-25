# L94 Spec/DDD review — AI settings IA and the model chooser

**Date:** 2026-12-25 (America/New_York)
**Reviewer:** `review-l94-spec` (Spec/DDD lane)
**Worktree / branch:** `C:\Workspace\noname-lane-L61`, `lane/L94`, clean at review time
**Reviewed commit:** `e16e587449a0bec7cbba131bd29a1d5227c928ad` (`e16e5874`)
**Base:** `e1ad3e9d`
**Documents read:** `docs/AGENT-OPERATING-CONTRACT.md`,
`docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md`,
`docs/2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md`, `docs/progress/L94.md`, the full
`e1ad3e9d..e16e5874` diff and the affected source/tests/seed/locale files.
**Scope of my actions:** read-only review; I created only this file and changed nothing else. No
live browser walk, no full `pnpm verify`/build, no DB reset, no stack action (coordinator gate).

## Verdict: PASS WITH FIXES

No P0. The implementation substantively fixes all four root causes in the happy path and the
boundary work is clean: the new contract/service/route/action layering is right, authorization and
audit are right, platform internals are projected out, the preview is genuinely read-only, and the
platform catalogue stays platform-owned. There is **one P1** (post-create import/apply failure is
not durably surfaced and leaves a persisted key without the chosen allowlist), plus several P2
truthfulness/localisation/coverage gaps. Fix P1 (or explicitly schedule it with an owner/target,
per contract §6b) before merge; fix or schedule the P2s.

## Commands run and counts

| Command | Exit | Result |
|---|---|---|
| `git rev-parse HEAD` / `git status --short` | 0 | `e16e5874…`, clean |
| `git diff --stat e1ad3e9d..e16e5874` | 0 | 31 files, +1873 / −394 |
| `pnpm exec vitest run packages/client/src/admin/components/integrations/llm-admin-components.test.tsx packages/client/src/core/actions/llm.test.ts packages/client/src/admin/llm-admin-specs.test.ts packages/client/src/admin/components/shared/AdminTabs.test.tsx` | 0 | 4 files / 60 tests passed |
| `pnpm exec vitest run packages/server/src/domains/llm/http/routes.test.ts packages/server/src/domains/llm/http/route-parity.test.ts packages/contracts/src/llm.test.ts packages/seeding/src/profiles/platform/admin-registry-seed.test.ts packages/seeding/src/profiles/platform/admin-language-pack-seed.test.ts packages/catalog/src/capabilities.completeness.test.ts` | 0 | 6 files / 80 tests passed (routes 38, parity 4, contracts 9, registry seed 10, language pack 15, capability completeness 4) |
| `pnpm exec vitest run packages/auth/src/capabilities.test.ts packages/client/src/admin/no-permission-literals.test.ts packages/client/src/platform/admin-panel-capabilities.test.ts packages/client/src/platform/admin-manifest.test.ts packages/client/src/platform/admin-shell-labels.test.ts packages/server/src/domains/llm/boundary.test.ts packages/server/src/domains/llm/service.test.ts packages/server/src/domains/llm/http/mount-routes.test.ts packages/server/src/domains/llm/http/platform-routes.test.ts packages/seeding/src/profiles/platform/llm-seed.test.ts` | 0 | 10 files / 112 tests passed |
| `pnpm -r typecheck` | 0 | all packages Done |
| `pnpm check:contracts` | 0 | routes 437, responders 414, validated 343, unvalidated responders 71, wire-named 0 |

(`packages/auth/src/capabilities.completeness.test.ts` does not exist; the completeness test is
`packages/catalog/src/capabilities.completeness.test.ts`, run above.)

I did not run the new tests against the parent because this worktree is read-only and the shared
DB/stack belongs to another active session. Parent-failing assessment below is by static diff and is
explicit about which failures are intrinsic vs. import-level.

## Root-cause judgment

| # | Root cause named in the decision | Judgment |
|---|---|---|
| 1 | AI/LLM + Agents get their own navigation; Integrations no longer carries AI; correct Integrations chrome; tab labels/descriptions in props | **Met.** `admin_ai` panel + `ai` route (`/admin/settings/ai`, section `AI`, order 170), Agents routes moved to section `AI` (orders 180–184, paths/permissions/titles unchanged). `adminIntegrationsSpec` is now a titled `AdminTabs` panel with four `AdminTab` groups and no `LlmSettingsAdmin`; `panelChromeFromSpec` picks the `AdminTabs` title `Integrations`. Labels/descriptions are in the `tabs` prop; active-tab description renders. **Caveat:** the new Integrations chrome/tabs and AI panel copy are not localisable/translated (P2-3). |
| 2 | Platform vs organization provider cards truthfully show default route / funding / own key; OpenAI/Anthropic/OpenRouter confusion answered | **Mostly met.** Grouping, default-route/funding/own-key badges, endpoint vs platform-managed copy, and sort order are implemented; preview/fetch answers "which provider is platform-funded" when a platform credential exists. **Deviations:** default provider gets *two* role badges, not "exactly one of" (P2-1); disabled/revoked-only org provider says "No key yet" (P2-2). Fresh-seed state has no platform credential, so no default-route badge can appear until one is attached (see verification notes). |
| 3 | Allowlists and catalogue searchable/paged with checkboxes and selection preserved; 460-model lists no longer an unbounded wall | **Met for the named surfaces.** `ModelPicker` is 20/page with search, First/Previous/Page N of Y/Next/Last, selected count, and stored refs outside the catalogue added as selectable rows; tenant Models table is 25/page with search + provider filter; policy and member allowlists use the same picker. **Gaps:** platform console Models table still renders all rows unbounded (P2-4); unavailable/stale catalogue rows are offered for selection (P2-5); provider filter and off-catalogue selection are untested (P2-6). |
| 4 | Draft key can fetch/select before save; read-only preview never persists key/models; org catalogue import precedes allowlist validation; platform catalogue stays platform-owned | **Happy path met; failure path not.** Preview route is read-only (no vault/DB/credential/model writes; test asserts no credential rows, unchanged model count, no key in body/audit; platform `baseUrl` redacted; missing body 400). Org key save after a fetch creates without allowlist/default, refreshes through the existing `models:refresh`, then PATCHes the selection; platform providers import never and only platform-catalogue models are selectable. **P1:** a refresh/update failure after create leaves the key persisted without the selection and its error is not durably surfaced; a retry can duplicate the key (P1-1). P2-5 can trigger that path. |

## Boundary and semantics checks (all considered)

- **Contracts → server → client layering:** new strict input schema and route-table entry in
  `@noname/contracts` (`packages/contracts/src/llm.ts:369-385, 972-979`), route in
  `domains/llm/http/routes.ts:437-477`, service method in `domains/llm/service.ts:877-912`, endpoint
  client unchanged, client API in `auth/llm-settings.ts:238-252`, action in
  `core/actions/llm.ts`, catalog action schema in `catalog/src/admin-actions.ts:808-813`. No storage
  schema or persistence change. `domains/llm/boundary.test.ts` passed.
- **Authorization:** preview route uses the existing `routeOrg` + `requireOrgLlmActor` with
  `integrations:manage` (`routes.ts:439-442`), matching the client route rule
  `ADMIN_ROUTE_PERMISSIONS.ai` and `ACTION_PERMISSIONS.previewLlmProviderModels`. Route-parity count
  is 24 and the table-driven editor matrix (which now includes the preview route) passed; the
  anonymous/agent/cross-org tests are in the same file. No platform preview route was added, as
  decided.
- **Audit:** `llm.provider.models_previewed` with human actor, `subjectType: "llm.provider"`,
  metadata `{providerId, modelCount}`; no key or base URL in metadata; test asserts the draft key is
  absent from the response and audit. Audit only on success (a failed provider call writes no audit
  row).
- **Provider visibility / scope:** preview resolves through the same `visibleProviders` +
  `requireProviderVisible` path as other reads; org scope sees platform + its own org providers only.
  SSRF is re-validated at fetch time (`assertProviderBaseUrlAllowed`, manual redirects). Platform
  `baseUrl` is projected to `null` by re-reading providers and checking scope, mirroring the
  existing credential-test route. Error text from the provider client never echoes a URL or key.
- **Catalogue ownership:** org-provider import goes through `refreshModels`, which requires
  `requireProviderOwnedForCatalogue` (`service.ts:220-240, 914-950`); a BYOK key on a platform
  provider still cannot rewrite the shared catalogue (existing test remains). The client only sets
  `importModels` for `scope === "org" && previewValid`; platform branch sends the allowlist/default
  on create against the platform catalogue.
- **Empty/restricted allowlist and default:** `[]` is a valid restricted allowlist and is applied as
  such; default must be inside the allowlist and available (`service.ts:544-580`). Unavailable
  catalogue rows are accepted by the picker UI but rejected by the server (P2-5). Empty restricted
  allowlist is allowed (pre-existing footgun, P3-3).
- **Duplicate/vanished models:** create is not idempotent on retry after partial failure (P1-1);
  picker keeps stored refs outside the catalogue selected (good), but server rejects unavailable
  ones, so a vanished fetched row can fail the post-import PATCH (P2-5).
- **Labels parity:** both `llmSettingsLabels` and `platformLlmAdminLabels` gain the shared picker
  keys; the catalog schemas mirror them; `llm-admin-specs.test.ts` parity passed (7 tests). New
  platform-only keys were not added where unused. `modelFilterAllProvidersLabel` is tenant-only,
  matching usage. New chrome/tabs labels remain hardcoded English in the spec and outside fr-CA
  (P2-3).
- **Nav / reachability:** route seed, panel seed, `AdminRouteId`, `ADMIN_ROUTE_PERMISSIONS.ai`,
  manifest grouping (`adminNavSections`) and agents orders are wired; AI section sorts after
  Settings and before Observability; `/admin/settings/agents` deep links are unchanged and still
  resolve. `AdminRouteId` gained `ai`; `LlmSettingsAdmin` now reads `useAdminRouteState("ai")`
  (`LlmSettingsAdmin.tsx:2409`), same permission as before. No hardcoded `/admin/settings/ai` links
  were needed; overview links to `/admin/settings/integrations` remain correct for email/webhooks.
- **fr-CA:** route title/section coverage is present (`admin_route.ai` → `IA et LLM` / `IA`;
  agents routes moved to `IA`) and the language-pack seed tests passed. Panel/chrome/tab copy is not
  covered (P2-3).
- **Scope creep:** no persistence/policy/Vault/cap changes; one new read-only route is the only
  server API addition, exactly as decided. `AdminTabs`/`AdminTab` are a new generic component/catalog
  surface but directly requested. The platform console Models table was deliberately left alone
  (see P2-4 for the requirement ambiguity). Nothing was accidentally removed from Agents when it
  moved sections: routes, paths, permissions, nav:false siblings, and titles are intact; only
  `section`/`order` changed.

## Findings

### P1-1 — Failure after credential create is not durably surfaced; key persists without the chosen allowlist and retry can duplicate it

- **Where:** `packages/client/src/core/actions/llm.ts:441-464`;
  `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:533-557, 564-568, 1113-1118`;
  `packages/client/src/core/use-catalog-submit.ts:43-56`.
- **Mechanism:** on the `importModels` path the action creates the credential first (body omits
  `modelAllowlist`/`defaultModel`, `llm.ts:433-438`), then calls `refreshLlmCredentialModels` and
  `updateLlmCredential` inside a try/catch, then **always** calls `refreshConsole(setState)` before
  rethrowing (`llm.ts:462-463`). Reloading the console changes `loadedAt`, and
  `CredentialCreateForm` is keyed `create:${loadedAt}` (`LlmSettingsAdmin.tsx:1114`), so the form
  instance owning `catalog.error` (the only error renderer, `LlmSettingsAdmin.tsx:564-568`) is
  remounted/reset when the reload lands. No page-level notice/error is set (`success` is only on the
  happy path). The persisted key therefore exists with `modelAllowlist: null` (wider than the
  selection the admin just chose) and, at best, a transient error on an unmounted form. Because the
  form resets and there is no record of the created credential id, a subsequent Add API key click
  creates a second credential; labels are not unique on create.
- **Why it can happen in practice:** the preview succeeded seconds earlier, but the refresh or PATCH
  can still fail (provider model list changes between calls, rate limit, timeout; or a selected
  stale/unavailable catalogue row fails PATCH — see P2-5). `validateCredentialModelPolicy` requires
  the model to exist and be available (`service.ts:287-304, 544-580`).
- **Remedy (root-cause, pick one):**
  1. *Atomic server operation (strongest):* let create accept the fetched/import intent (or a new
     `models:import` create route) so import + allowlist validation + credential insert are one
     server transaction; a failed import then creates nothing. This changes the "kept, unchanged
     platform API" boundary only on the org surface and is the honest root fix.
  2. *Client compensation + durable observability (minimum):* do not reload the console before the
     error is persisted; write a dedicated durable notice/error keyed by the created credential id
     (e.g. a `credentialImportFailed` notice with `credentialId` + message), keep the created id in
     client state, and make the next submit retry only refresh + PATCH (or explicitly tell the admin
     the key was saved and must be edited/revoked). If import fails, either revoke the just-created
     key or ask the admin to revoke it; never leave an unrestricted key silently.
  3. In both cases, filter unavailable/stale choices (P2-5) so the PATCH has no avoidable failure.
- **Test needed:** simulate `models:refresh` failure and PATCH failure after a successful create;
  assert the error is visible with the new key's id, the key is not duplicated on a retry, and the
  credential is either revoked/compensated or marked as needing edit. (None exists today.)

### P2-1 — "Exactly one of" role badges is violated: the default platform provider always shows two role badges

- **Where:** `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:324-331, 366-382`;
  test only checks global label presence: `llm-admin-components.test.tsx:1061-1084`.
- **Evidence:** `defaultProviderId` comes from `effective.platform.defaultModel`, and
  `platformAllowedProviderIds` explicitly includes that same `defaultModel.providerId` (line 326).
  The default badge (368-372) and funded badge (373-376) are independent, so the provider carrying
  the default route renders **both** "Platform default route" and "Platform-funded models available".
  The decision says platform cards say "exactly one of" those three role labels (plus the optional
  "Your key attached").
- **Remedy:** render the role badge exclusively: `default ? defaultLabel : funded ? fundedLabel :
  noFundingLabel`, keeping "Your key attached" as a separate badge. Add a per-card assertion (find
  the card by provider name) instead of a page-wide `toContain` for each label.

### P2-2 — Org provider with only a disabled/revoked key says "No key yet — add one on API keys"

- **Where:** `LlmSettingsAdmin.tsx:319-323, 384-392`.
- **Evidence:** `keyedProviderIds` is built only from credentials with `status === "active"`; the
  fallback for any org provider not in that set is `providerNoKeyLabel` ("No key yet — add one on
  API keys"). A provider with a disabled or revoked credential therefore claims no key exists. That
  is not truthful for the status the card is meant to communicate, and it conflicts with root cause
  2 ("truthfully show"). The comment says disabled/revoked keys must not look *attached*, which is
  right, but the fallback copy overclaims.
- **Remedy:** track two sets: `anyKeyProviderIds` (any org credential) and
  `activeKeyProviderIds`. Use "Your key attached" for active, a distinct "Key disabled/revoked —
  enable one on API keys" for present-but-inactive, and "No key yet" only when no credential exists.
  Add tests for disabled-only and revoked-only org providers (and for a platform provider with a
  disabled BYOK key, which currently renders no key badge at all).

### P2-3 — New Integrations chrome/tabs and AI console copy are outside fr-CA coverage; the `AdminTabs` `tabs` array cannot be translated by the admin language pack

- **Where:** `packages/layout-defaults/src/specs.ts:250-284` (title/description/tab labels hardcoded
  in the `tabs` array and spec strings); `packages/seeding/src/profiles/platform/admin-language-pack-seed.ts:120-150`
  (array props are classified `non-string` and therefore non-translatable);
  `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json:84-104, 189-661` (route
  overrides exist; no `admin_panel.admin_integrations` or `admin_panel.admin_ai` entries).
- **Evidence:** in fr-CA the sidebar/route title is "Intégrations" and "IA et LLM", but
  `panelChromeFromSpec` reads the spec's hardcoded `Integrations` / `AI & LLM` strings, so the page
  headers and the Integrations tab labels/descriptions remain English; the AI console's new picker
  labels (`modelSearchPlaceholder`, paging labels, fetch labels, provider badges) are English too.
  The repository's existing Access tabs solve this by putting flat label props into a labels bundle
  (`accessAdminLabels` / `AccessAdmin.tsx:29-34`) which the fr-CA pack translates
  (`fr-CA.json:661+`, element `access` with `peopleTabLabel`/`teamsTabLabel`/`tabsAriaLabel`). The
  generic `AdminTabs` instead takes `tabs: [{id,label,description}]`, which the pack validator can
  never override.
- **Remedy:** either (a) move Integrations tab labels/descriptions into flat component props from a
  labels bundle (mirroring `AccessAdmin`) plus add `admin_panel.admin_integrations` and
  `admin_panel.admin_ai` fr-CA overrides (title/description + the new LLM picker labels), or
  (b) extend `adminLanguageVocabulary`/the pack schema to translate `tabs[]` entries and its
  validator (more machinery). Add a test pinning fr-CA page chrome and each tab label/description.
  If full AI/fr-CA translation is deliberately deferred, record that scope in the decision and keep
  the route/section coverage claim narrow.

### P2-4 — Platform console Models table remains an unbounded catalogue wall

- **Where:** `packages/client/src/admin/components/platform/PlatformLlmAdmin.tsx:1031-1108`
  (`models.map` straight into one `<table>`, no search/filter/paging).
- **Evidence:** a platform credential refresh on OpenRouter (the 460-model case named in root cause
  2) still renders all rows in the Platform LLM console. The tenant Models table and every
  `ModelPicker` are paged; the platform inventory table was not upgraded. The decision says "Use
  the same controls for the Models table" and lists "Models table search/provider filter/page" in
  verification without limiting it to the tenant console (though root cause 2 names
  `LlmSettingsAdmin.tsx` and "Kept, not changed" says the platform console shares the upgraded
  picker).
- **Remedy:** apply the same search + provider filter + 25/page `ModelPager` (and add the
  filter/provider labels to `platformLlmAdminLabels` + catalog schema + fr-CA) to
  `PlatformLlmAdmin`'s ModelsSection, with a test; **or** explicitly record in the decision that
  only the tenant catalogue is in scope and why. Do not leave it ambiguous.

### P2-5 — Unavailable/stale catalogue rows are offered in the Add-key picker and can make the post-import PATCH fail after the key is created

- **Where:** `packages/client/src/admin/components/integrations/llm-admin-model.ts:137-154`
  (`providerModelChoices` unions *all* catalogue rows, including `available: false`);
  `LlmSettingsAdmin.tsx:505-509`; `llm-admin-widgets.tsx:265-360` (no availability display);
  server: `service.ts:287-304, 544-580`; refresh marks vanished fetched rows unavailable in
  `adapters/postgres.ts:518-570`.
- **Evidence:** for an org provider that already has a catalogue, selecting a previously fetched
  but now-unavailable row is accepted by the picker; the save then refreshes (row stays unavailable)
  and PATCH rejects with `LLM_MODEL_NOT_ALLOWED` **after** the credential exists — exactly triggering
  P1-1. The same choice fails cleanly on platform providers (create validation rejects before any
  vault/row write), so the inconsistency is on the org-import path. Fetched-only models from the
  preview are not yet in the catalogue and are fine; the risk is the union with stale catalogue
  rows. Manual rows missing from `/models` stay available by design, so the union should be
  available-only, not removed wholesale.
- **Remedy:** build `providerModelChoices` from available catalogue rows plus preview-only models
  (dedupe wins to catalogue), or render unavailable rows disabled with a reason; add a test where
  the catalogue contains an unavailable fetched row and the preview omits it, asserting it is not
  selectable/submittable.

### P2-6 — Test coverage gaps against the decision's own verification list

Existing tests are strong on the route boundary, action ordering, provider labels (presence) and
tenant paging. Missing / weak cases:

1. **Models table provider filter is untested.** Implemented at
   `LlmSettingsAdmin.tsx:1149-1230`, but `llm-admin-components.test.tsx:1207-1234` only exercises
   search and paging, never the `<select aria-label="Provider">` filter (the verification bullet
   names "search/provider filter/page").
2. **"Stored refs not in the catalogue stay selected" is untested.** `ModelPicker` implements it
   (`llm-admin-widgets.tsx:281-298`) but no test seeds an off-catalogue selected ref and asserts it
   survives paging/search and can be submitted (and the server's unavailable-ref rejection is
   likewise unpinned).
3. **Post-create failure paths are untested** (P1-1): no test for refresh failure or PATCH failure
   after create.
4. **Provider badge assertions are presence-only** (`llm-admin-components.test.tsx:1076-1083`): no
   per-card assertion for "exactly one" role badge (P2-1), no disabled/revoked-only case (P2-2), and
   no platform-unavailable/no-default-route case.
5. **Integrations tab descriptions are not asserted.** `llm-admin-specs.test.ts` checks the
   Integrations title and the `(id, label)` pairs but never each tab's `description`; the
   `AdminTabs.test.tsx` only checks the first tab's description is rendered and hidden on switch.
6. **Preview "typed bad body" covers only missing body** (`routes.test.ts:864-870`); short
   `apiKey`/extra field/malformed JSON cases are not pinned (the strict schema should reject them;
   one negative case for an extra field would prove the strictness).
7. **No test through `adminNavSections` for the seeded AI section** (order after Settings, Agents
   grouped under AI); `admin-registry-seed.test.ts:225-241` asserts section/order on the seed rows,
   which is close, but a manifest-level grouping assertion would pin the actual sidebar.
8. **Platform console Models table** has no search/paging test because it has no behavior (P2-4).

### P3 findings (record, no merge block)

1. **Stale API/docs/comment references.** `packages/catalog/src/admin-actions.ts:746` still says
   the tenant AI console is at `/admin/settings/integrations` (the actions themselves were updated
   to `/admin/settings/ai` in `client/src/core/actions/llm.ts:43`). The LLM RFC's illustrative route
   sketch (`docs/2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md:365-385`) does not list the
   new `models:preview` route; the dated decision records it, and old route counts in `docs/progress`
   are historical. Add a one-line RFC/API addendum or update the catalog comment.
2. **`AdminTabs` accessibility / tab semantics.** `AdminTabs.tsx:31-54` gives `role=tab`/`tabpanel`
   wiring but no roving `tabIndex` or Left/Right/Home/End keyboard handling; all tabs stay in the
   tab order. `AdminTab`'s `hidden` keeps inactive panels mounted (good for draft state), but the
   panels are not focusable. Consider matching the WAI-ARIA tabs pattern or dropping `role=tab*`
   in favour of plain buttons if keyboard support is not added. P3.
3. **AI console tabs are local state, not URL-addressable.** `LlmSettingsAdmin.tsx:2219-2228`
   means `/admin/settings/ai` always opens Providers; keys/models/policy/usage cannot be deep-linked
   by URL (the AI route itself is now addressable, which is what root cause 1 asked for). If
   "every resource is addressable by URL" is read per-resource, add `?tab=` handling. P3.
4. **Default-model selects remain unsearchable native selects** over the full catalogue
   (`ModelRefSelect`, e.g. `LlmSettingsAdmin.tsx:653-660` in the Add-key form and policy pickers).
   Not an unbounded rendered list, but a 460-option select is not a searchable chooser; noted for
   later UX work, not required by the decision's named controls. P3.
5. **Empty restricted allowlist is saveable.** `restrict=true` with nothing selected sends
   `modelAllowlist: []` (`LlmSettingsAdmin.tsx:542`), which the server accepts (credential unusable
   until edited). Pre-existing behavior, but the new fetch-and-select flow makes it easier to hit;
   consider an inline hint or blocking save on an empty restricted selection. P3.
6. **`AdminCollapsibleSection` is now an unused core surface.** After `adminIntegrationsSpec` moved
   to `AdminTabs`, no spec/seed uses it (only `catalog/src/admin-components.ts:161`,
   `client/src/admin/registry.ts:35,79,100`, `auth/src/capabilities.ts:78`, completeness test and
   `platform/registry.test.ts:60` reference it). Either remove it from catalog/registry/capabilities
   with its callers updated, or record why it is retained. P3 (contract §3 "move the code, delete
   the old path").
7. **`modelPreview` state remains under `ADMIN_STATE.integrations.llm.*`** while the console moved
   to the AI route (`admin-state.ts:290`). Naming only; no functional issue. P3.

## Parent-failing tests — assessment

- **Intrinsically parent-failing, good:** contracts route-table assertion (`contracts/src/llm.test.ts:57-62`);
  route-parity 23→24 count; routes.test preview success/redaction/missing-body and the 24-route
  authorization matrix; seed route/section/Integrations-chrome assertions
  (`admin-registry-seed.test.ts:225-241`); action preview + import ordering
  (`actions/llm.test.ts:431-487`); component provider labels, fetch-and-select request sequence,
  picker paging/search, Models table paging/search (`llm-admin-components.test.tsx:1061-1234`);
  `AdminTabs.test.tsx` (new module). `llm-admin-specs.test.ts` and `scope`/route assertions fail on
  parent because `adminAiSpec` does not exist. These genuinely fail on `e1ad3e9d` for the named
  behaviors.
- **Caveat:** two modified test files (`llm-admin-components.test.tsx`, `llm-admin-specs.test.ts`)
  and the action test cannot even load on the parent because they import symbols that only exist on
  this commit (`adminAiSpec`, `previewLlmProviderModels`, `AdminTabs`), so "the whole file fails on
  parent" rather than a named case per behavior. That still satisfies "fails on parent", but makes
  independent per-case parent verification weaker. The progress ledger names the intended cases;
  the coordinator's per-merge regression is the place to confirm on the merged SHA.
- **Coverage verdict:** the tests cover the actual boundary (server no-store + audit + platform
  redaction; client request ordering create→refresh→PATCH; action stripping `importModels` from the
  wire; platform catalogue immutability) rather than just labels. The gaps in P2-6 are real,
  especially the failure path, provider filter, off-catalogue selection and per-card badge
  exclusivity.

## Verification notes for the coordinator's live walk

1. **Fresh seed has no platform credential.** `packages/seeding/src/profiles/platform/llm-seed.ts`
   deliberately seeds providers/models/platform policy only ("Seeds the catalogue, not keys"); no
   platform credential row exists. `platform.available` is `effectivePool.length > 0`
   (`policy.ts:649`), so on a fresh reset+seed `effective.platform` is unavailable, all platform
   cards render "No platform-funded models", and **no** card renders "Platform default route" even
   though the seeded platform policy names OpenAI as the default model. To walk the default-route
   and platform-funded badges, add a platform credential first (Platform LLM console) or the walk
   will record a false "badge missing". Record the exact state in the walk evidence. (The status is
   truthful either way — with no platform key the platform funds nothing — but the requirement
   "tell which provider carries the platform default route" is only observable with an active
   platform credential.)
2. **Walk the failure mode** for P1-1 if feasible: org provider with existing catalogue, select a
   stale/unavailable model or stop `/models` after preview; confirm the error visibility and the
   key's allowlist state (this review predicts the error is lost on remount and the key persists
   unrestricted). If the team fixes P1-1 first, walk its new error/compensation surface instead.
3. **Walk at 1440/375** with an OpenRouter-like 460-model org catalogue: picker 20/page, Models tab
   25/page, provider filter, selection across pages/search; then open the Platform LLM console
   Models tab to confirm P2-4's unbounded table still exists (if not fixed).
4. **fr-CA walk:** switch the admin language to fr-CA and check `/admin/settings/integrations`
   and `/admin/settings/ai`; expect English panel chrome/tabs unless P2-3 is fixed. Route/section
   labels are FR ("Intégrations", "IA et LLM"); the sidebar section is "IA".
5. **Agents regression:** open `/admin/settings/agents`, `/admin/settings/agents/review`,
   `/admin/settings/agents/policy`, `/admin/agents/create`; confirm they resolve and the Agents nav
   item appears under the IA/AI section with no Settings duplicate.

## Bottom line

The slice is well-shaped and fixes the four root causes in the intended direction; the DDD boundary,
authorization, audit, read-only preview and platform-ownership semantics are sound. The P1
post-create failure path is the one substantive correctness/security-adjacent defect and needs a
fix (or an explicit owner/target) before merge; P2-1/P2-2 are direct truthfulness deviations from
the decision's provider-card contract; P2-3/P2-4 are coverage/scope gaps the decision's wording
implicates; P2-5/P2-6 are the stale-model and test gaps that can reproduce the failure path.
