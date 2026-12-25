# L94 Spec/DDD delta review — fix round `e60fc08c`

**Date:** 2026-12-25 (America/New_York)
**Reviewer:** `review-l94-spec` (Spec/DDD lane)
**Worktree / branch:** `C:\Workspace\noname-lane-L61`, `lane/L94`, clean at review time
**Delta reviewed:** `e16e5874..e60fc08c` (`e60fc08c` fix commit, base `e16e5874`)
**Documents read:** delta diff for all code/tests/seed/locale/spec files, the amended
`docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md`, `docs/progress/L94.md`, and the prior
`docs/2026-12-25/REVIEW-L94-SPEC.md`.
**Scope of my actions:** read-only review; I created only this file. No code, commit, reset, DB or
stack action.

## Verdict: PASS

**No P0, no P1.** The prior P1-1 is closed at the root: the post-create import/PATCH window is gone,
the strict create now carries the allowlist/default, and a failed model add leaves no credential.
All named P2s are either fixed with tests or closed by an explicit, recorded decision amendment
(provider-badge wording, platform-console Models-table scope). Two **new P2 follow-ups** from the
chosen add-before-create design remain — provider-discovered models are persisted as `manual`
(`models:refresh` will not reconcile them) and large multi-selections become N sequential
`addLlmModel` calls — plus residual P3s. They are localized, non-security, and scheduled per contract
§6b; they do not block this merge, but should be recorded/tracked before merge.

## Commands run and counts

| Command | Exit | Result |
|---|---|---|
| `git log --oneline -5` / `git status --short` | 0 | `e60fc08c` on `lane/L94`; clean |
| `git diff --stat e16e5874..e60fc08c` | 0 | 31 files, +1695 / −489 |
| `pnpm exec vitest run` client delta batch (`llm-admin-components`, `llm.test`, `llm-admin-specs`, `IntegrationsTabs`, `registry`, `no-permission-literals`) | 0 | 6 files / 73 tests passed |
| `pnpm exec vitest run` server/seed/catalog/auth delta batch (`routes`, `route-parity`, `service`, contracts `llm`, `admin-registry-seed`, `admin-language-pack-seed`, catalog completeness, auth capabilities) | 0 | 8 files / 136 tests passed |
| `pnpm -r typecheck` | 0 | all packages Done |
| `pnpm check:contracts` | 0 | routes 437, responders 414, validated 343, unvalidated 71, wire-named 0 |

Not run: full `pnpm verify`, `pnpm -r build`, `pnpm check:surface`, live browser walk (coordinator
gate); no parent checkout run (read-only worktree) — parent-failing assessment is by diff.

## Disposition of prior findings

| Prior finding | Status | Evidence / note |
|---|---|---|
| **P1-1** post-create import/apply failure loses error, leaves unrestricted key, duplicate retry | **CLOSED** | `core/actions/llm.ts:422-454` now loops `importModels` and calls `addLlmModel` **before** `createLlmCredential`; the create body always carries `modelAllowlist`/`defaultModel` (`:443-450`); no `refreshLlmCredentialModels`/`updateLlmCredential` remains. `LlmSettingsAdmin.tsx:547-590` computes imports only from chosen preview models not already available in the org catalogue. Add failure aborts before create; strict create validates before Vault/DB write. Tests: `llm.test.ts:453-510` (add before create, create body contains allowlist, add failure → `createLlmCredential` not called), `llm-admin-components.test.tsx:1129-1210` (POST `/models` before POST `/credentials`, create body contains allowlist, no refresh/PATCH). |
| **P2-1** "exactly one of" role badges violated | **CLOSED by recorded decision change** | Decision §Provider cards now says "a default provider may carry both"; decisions row records (a) vs (b) with rationale. Code matches revised wording (`LlmSettingsAdmin.tsx:328-388`: default badge + funded/no-funding badge). This is a decision amendment, not a code fix: the original "exactly one" wording is superseded; the lead/owner should accept that change. |
| **P2-2** inactive/disabled-only org key says "No key yet" | **CLOSED** | `LlmSettingsAdmin.tsx:320-327, 389-400`: any-key set vs active-key set, new `providerInactiveKeyLabel` ("Key attached but inactive") in labels + schema; sorting uses active keys. Test `llm-admin-components.test.tsx:1086-1096`. Platform provider inactive BYOK also gets the inactive badge. |
| **P2-3** Integrations chrome/tabs outside fr-CA; tabs array non-translatable | **MOSTLY CLOSED** | `IntegrationsTabs` uses 11 flat string props (`IntegrationsTabs.tsx:9-40`, schema `admin-components.ts:191-210`), fr-CA `admin_panel.admin_integrations.integrationsTabs` has title/description/aria + all four labels/descriptions (`fr-CA.json:191-204`), pack test asserts French copy (`admin-language-pack-seed.test.ts:196-207`), spec test asserts flat labels + 4 `AdminTab` ids, tab-id typo rejected. **Residual (P3 below):** the AI console panel (`admin_ai`) and its new picker/fetch/badge labels are still not in fr-CA; `admin_route.ai`/section are translated, page chrome/new labels stay English. |
| **P2-4** platform console Models table unbounded | **CLOSED by recorded scope decision** | Decision §Model chooser + §Kept, not changed now explicitly record the platform Models table as an operator-only follow-up and exclude it from Models-table search/paging; decisions/progress record it. Implementation unchanged (`PlatformLlmAdmin.tsx:1031-1108`). **Residual (P3):** not entered in `docs/progress/ISSUES.md`/`discoveries.md` per §6b "P2 added to current backlog", and the owner's original high-level request ("long 460-model lists no longer render as an unbounded wall") is met for tenant surfaces only. |
| **P2-5** unavailable/stale catalogue rows offered in Add-key picker | **CLOSED for Add-key form** | `LlmSettingsAdmin.tsx:504-515` uses `availableCatalogue` (+ preview models) for org, `availableCatalogue` for platform; `providerModelChoices` no longer receives unavailable rows; preview may re-supply a catalogue model and the import resurrects it as an available row before create (`importModels` filter at `:559-579`). Test `llm-admin-components.test.tsx:1098-1127`. **Residual (P3):** credential-edit and policy/member pickers still pass all `models` (unavailable rows selectable; server rejects cleanly on save). |
| **P2-6** test gaps | **LARGELY CLOSED, residual P3** | Added: inactive-key badge; unavailable rows hidden; add-before-create ordering + strict create body; failed add → no credential; Models-table provider filter; Integrations tab keyboard/roving/Home/End + mistyped-tab rejection; fr-CA Integrations panel; preview short-key 400 + cross-org 404; action preview state. Still untested (P3): off-catalogue stored selection/dedup, multi-model import, default-only import, platform-BYOK tenant Add-key branch, tab description parity in spec test, `adminNavSections`-level AI grouping, platform-no-credential state. |

## New findings from the fix round

### P2-D1 — Provider-discovered models are persisted as `source: "manual"`, so `models:refresh` will never reconcile them

- **Where:** `packages/client/src/core/actions/llm.ts:428-442` calls `addLlmModel`;
  `packages/server/src/domains/llm/service.ts:972-996` (`addManualModel` sets `source: "manual"`,
  `available: true`); refresh only marks vanished `source: "fetched"` rows unavailable
  (`packages/server/src/domains/llm/adapters/postgres.ts:518-570`, same rule in the memory fixture).
- **Mechanism:** a model that came from the provider's live `/models` preview and was selected in
  the Add-key picker is persisted as a **manual** row. The Models table then labels it "Manual"
  (`modelSourceLabels[model.source]`), and a later `Refresh models` cannot mark it unavailable when
  the provider drops it — manual rows are always retained (the seeded/manual-model rule). Previously
  the refresh path created `fetched` rows and reconciled them. The action test even mocks
  `addLlmModel` returning a manual model.
- **Why it matters:** catalogue truthfulness / selection safety: an admin who refreshes the provider
  after a model is retired still sees the manual row available and can keep it in an allowlist or
  policy; runs then fail at the provider call. The decision says selected models are "added to that
  catalogue as rows" and the progress file says "manual catalogue rows" — so the source choice is
  recorded in progress but not the reconciliation consequence.
- **Remedy:** add a proper batch import for org providers that upserts the selected rows as
  `source: "fetched"` (or a dedicated `imported` source that refresh reconciles), validation
  included; or, if manual semantics are intentional, state it in the decision and surface the
  consequence (Refresh will not clear them) in the Models table/helper copy. Either way add a test
  pinning the source and a refresh-after-dropped-model case.

### P2-D2 — Multi-model selection becomes N sequential `addLlmModel` HTTP calls before create

- **Where:** `packages/client/src/core/actions/llm.ts:428-442` (`for … await addLlmModel`), driven by
  `LlmSettingsAdmin.tsx:547-579` (`importModels`: every chosen preview model not available in the
  catalogue).
- **Mechanism:** selecting k missing models from a fetched list (e.g., 20/page over a 460-model
  OpenRouter preview) issues k sequential POST `/api/integrations/:orgId/llm/models` calls, each a
  full request + validation + audit row (`llm.model.added`), before the single create call. This is
  the 460-model scenario the lane exists for. On a slow/failed request mid-loop, earlier rows remain
  in the catalogue (benign; no credential is created) and the user must retry — retry is idempotent
  for already-added manual rows, but latency compounds. No test covers more than one import.
- **Remedy:** a server-side batch import (one route/action accepting the selected model rows, ideally
  the same one that fixes P2-D1's source semantics), with bounded size; or, if per-model adds stay,
  bound/parallelize them with progress and add a multi-model + mid-loop-failure test.

### P3 residuals (record, not merge-blocking)

1. **AI console fr-CA copy still absent.** `admin_panel.admin_ai` is not in `fr-CA.json` (only
   `admin_panel.admin_integrations` was added); the AI page header/description, new picker labels,
   fetch hints, `providerInactiveKeyLabel` and badges fall back to English. `admin_route.ai` and the
   `IA` section are translated. Decision verification only claims route/section + flat
   Integrations-tab coverage, so this matches the recorded scope; add `admin_ai` when the AI panel
   copy is translated.
2. **Platform Models-table follow-up not in the backlog ledger.** Decision/progress record it, but
   `docs/progress/ISSUES.md` and `discoveries.md` have no row; §6b requires a P2 backlog entry with
   evidence/owner/target. Also confirm the owner accepts tenant-only scope against the original
   request wording.
3. **Edit/policy/member pickers still list unavailable catalogue rows.** `CredentialEditForm` and
   `PolicySection`/`MemberPolicySection` pass unfiltered `models`; `ModelChoice` carries no
   `available`. Selecting an unavailable row there fails cleanly on save (single PATCH), so no
   fail-open, but the new "unavailable rows are not offered" property is Add-key-only. Use
   availability-aware choices while still showing stored selected extras.
4. **Residual tests:** off-catalogue selected refs preserved/deduped; multi-model/default-only import;
   tenant Add-key on a platform provider with BYOK must not call `addLlmModel`; tab descriptions in
   spec parity; seeded `adminNavSections` grouping/order for `AI`; platform-no-credential state
   (fresh seed). Also no assertion that the fr-CA pack actually lands on the Integrations manifest
   props (pack content is asserted).
5. **Auth-check / `refreshConsole` residual.** Create action is now `adds → create → refreshConsole`;
   if the console reload fails after a successful create, the error shows and the form retains state;
   a retry can create a duplicate key. This is the generic post-mutation reload pattern used by the
   other console actions, not unique to import, and the key is created with the correct allowlist
   (no fail-open). Worth a shared fix later (create response as the source of truth or a
   notice-based resync).
6. **Stale docs/ops nits:** LLM RFC §11 route sketch still omits `models:preview` (the dated decision
   is the current record; catalog comment was fixed to `/admin/settings/ai`).
   `docs/progress/L94.md:4` still says "fix commit pending" in the fix commit. Decision's
   "Existing databases" upgrade step is accurate but the dev release path is fresh reset + seed;
   the coordinator should record that the upgrade/republish path was not exercised.
7. **Pre-existing P3s unchanged:** AI tabs are local state (not URL/deep-link addressable); default
   model selects are unsearchable native selects over the full catalogue; empty restricted allowlist
   still saveable; `modelPreview` state remains under the `integrations.llm` namespace;
   `providerModelChoices` doc says "live catalogue" though callers now pass available rows only.

## Decision-amendment review (important for the delta)

The fix commit edited the decision record, not just code. The three amendments are coherent and
match the implementation, but must be treated as **requirements changes** the lead owns:

1. **Provider badges:** "exactly one of" → default route **plus** funded/no-funding ("a default
   provider may carry both"). Truthful; answered by the original owner request (explain platform vs
   org providers), so acceptable; implementation matches.
2. **Fetch-and-choose semantics:** "refresh the catalogue through `models:refresh`, then apply
   allowlist/default" → "selected/default fetched models not already available are added as rows
   before the single strict create; Refresh later imports the full catalogue". This is the actual
   P1-1 fix. It closes the fail-open window and preserves the draft-key flow; the cost is the
   semantic drift captured in P2-D1/P2-D2 (partial import, manual source, N sequential adds). If the
   owner's requirement was literally "the provider's catalogue is imported on save", that is no
   longer true; the recorded decision should say so explicitly (it says "selected models … are
   added").
3. **Platform Models table:** now explicitly a recorded follow-up (tenant-only search/paging on
   save); code unchanged. Acceptable only if the owner accepts tenant-only scope for root cause 3.
4. **Existing databases:** new operational section is correct and important: `seed:admin-registry`
   is non-destructive, so an existing DB keeps the old published `admin_integrations` mega-page and
   old `Settings` Agents routes until the operator republishes or resets. The fresh walk must prove
   the fresh path; the republish path is not exercised.

## Boundary re-check on the delta

- **Preview read-only / projection:** unchanged and improved: `previewProviderModels` is now
  tenant-only (`orgId: string`, `scope: "org"` hardcoded) and projects platform `baseUrl` to `null`
  inside the service (`service.ts:885-910`), removing the route's second provider read/TOCTOU;
  routes test still asserts no secret, no base URL, no writes, 400/404. Audit doc updated for a
  read-only discovery audit row (`audit.ts:25-29`). Good.
- **Catalogue ownership:** import path uses existing `addLlmModel`/`addManualModel`, which requires
  `requireProviderOwnedForCatalogue` (`service.ts:220-240, 979`), so a platform provider cannot be
  given rows; client only computes imports for `scope === "org"`; platform branch never calls
  `addLlmModel` and create validates against the platform catalogue. No server contract/schema
  change was needed for `importModels` (client-only action field stripped from the wire).
- **Authorization/audit:** `previewLlmProviderModels` and the route stay `integrations:manage`; spec
  test asserts the action rule; each `addLlmModel` is an existing audited mutation; create is
  audited. No new permission surface.
- **Labels/spec parity:** label type/schema/seed parity tests pass with the new inactive-key label;
  removed `AdminTabs`/`AdminCollapsibleSection` references are gone from code and registry/tests
  (`AdminTab` enum rejects typo). `TabList` gives both Integrations and AI one keyboard-complete
  ARIA tab strip; tab panel IDs changed `llm-tabpanel-*` → `llm-panel-*` consistently in
  `LlmSettingsAdmin.tsx:2350-2428` and the test.
- **No scope creep / requirement loss:** no persistence/policy/Vault/API schema change beyond the
  first commit; the fix deletes the now-unused `AdminCollapsibleSection`, replaces `AdminTabs` with
  `IntegrationsTabs` + shared `TabList`, and adjusts action schema for `importModels`. Agents move,
  routes, permissions and deep links remain intact. The fetch/import semantics change is the one
  substantive requirement amendment (documented).

## Verification notes for the coordinator

1. **Fresh reset + seed required** for the walk (the existing dev DB has the old seed; see decision
   "Existing databases"). After seed, verify `/admin/settings/ai` exists, Integrations has the four
   tabs, Agents are under IA/AI.
2. **Provider badges:** attach a platform credential first (fresh seed has no platform credential,
   so `effective.platform.available` is false and no "Platform default route" shows; all platform
   cards show "No platform-funded models"). With a platform credential on e.g. OpenRouter default,
   expect the default card to show **both** "Platform default route" and "Platform-funded models
   available"; platform cards without platform funding show "No platform-funded models"; org cards
   with disabled/revoked keys show "Key attached but inactive".
3. **Fetch-and-select walk:** org provider → Fetch models → restrict → select fetched model → save;
   watch network order: POST `/models` (add) **before** POST `/credentials`; create body includes
   `modelAllowlist`; no `/models:refresh` or PATCH. Then verify Models tab shows the added model as
   **Manual** (P2-D1) and that a second save with 20+ missing selections issues one POST per model
   (P2-D2).
4. **Integrations tabs:** keyboard Left/Right/Home/End + roving tab stop; hidden tabs keep mounted
   state; fr-CA shows French Integrations header/tabs/descriptions while AI console copy remains
   English (residual P3-1).
5. **Platform console Models tab** after a platform 460-model refresh still renders the full table
   (recorded follow-up); verify the shared picker is paged.
6. **Failure path for the record:** make one `addLlmModel` fail (e.g., non-owned provider; or
   intercept) and confirm no credential is created and the form error shows; also record the
   leftover manual rows if a mid-loop add fails.

## Bottom line

The fix round closes P1-1 properly and in the direction the lead described; it does not merely
patch around the failure window. Prior P2s are closed or explicitly re-scoped in the decision.
Remaining work is two localized P2 follow-ups (manual-source reconciliation and N sequential adds)
from the new import design, plus P3 documentation/test/locale residuals. **Delta verdict: PASS**,
with those P2s to be scheduled/tracked before or alongside merge per contract §6b.

## Working-tree note (added at wrap-up)

This review is pinned to **`e60fc08c`** (clean at review start). During the review another agent made
uncommitted edits in the worktree: `DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md` (existing-DB
migration now explicitly mandatory because the old published Integrations panel references the
deleted `AdminCollapsibleSection` and would render blank), `LlmSettingsAdmin.tsx` (provider-filter
state reset effect + typed tab change), `layout-defaults/src/labels.ts` (hint wording "not already
available"), `platform/registry.test.ts` (assertion names `AdminShell`), plus another reviewer's
`REVIEW-L94-SPEC-DRIVEN-UI-DELTA.md`. I did not make those edits and did not review them here; line
references above apply to `e60fc08c`. The "Existing databases" amendment strengthens the
verification note: on an existing DB the old Integrations panel would reference a deleted component
until republished, so fresh reset + seed (or republish) is mandatory before the live walk.
