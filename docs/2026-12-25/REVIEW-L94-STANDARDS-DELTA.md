# Standards delta review — L94 fix round

**Reviewer:** Standards reviewer (lane L94)
**Delta reviewed:** `e16e5874..e60fc08c` (`fix(ai): close L94 review findings with fail-safe model import and shared tabs`)
**Commit pinned:** `e60fc08c` on `lane/L94`; **prior review:** [REVIEW-L94-STANDARDS.md](REVIEW-L94-STANDARDS.md) (pinned `e16e5874`)
**Worktree:** `C:\Workspace\noname-lane-L61`
**Scope of delta:** 31 files, +1695 / −489: create/import flow rewrite, preview service-side projection,
Integrations tabs flat props + shared `TabList`, `AdminTab` enum, deletion of `AdminTabs`/`AdminCollapsibleSection`,
provider key states, picker/table edge cases, tests, docs + committed review files.
**Read:** full delta diff, the touched sources/tests, the updated decision/progress/seed/language-pack context.

## Verdict

**PASS WITH FIXES.** No P0 and no unresolved P1 from the previous review: both P1s and all five P2s are
resolved at root cause. One **P1 (trivial, merge-blocking)** formatting failure and one **P2** upgrade-path
documentation/correctness gap remain, plus P3 hardening notes.

- **P1 — `fr-CA.json` fails Biome formatting (`pnpm check` / `pnpm verify` red).** Entry `e60fc08c` is deleted-only
  in the worktree sense; the formatting error is in the committed JSON and is not addressed by the uncommitted
  edits described below. One-line fix (remove the whitespace blank line at `fr-CA.json:190`), then re-run
  `pnpm exec biome check` including JSON files.
- **P2 — deleting `AdminCollapsibleSection` breaks already-published `admin_integrations` panels until republished;
  the committed wording says the old AI section "stays visible", and frames republish/reset as optional.** The
  op step exists, but the consequence is understated. An uncommitted worktree edit (2026-12-25 13:59) already
  corrects the decision to "render blank" and "migration is mandatory"; land that correction (or equivalent) in
  the follow-up commit and treat the republish/reset as a mandatory pre-deploy step.

The rest of the delta is sound: the import-before-create redesign closes the fail-open allowlist and the swallowed
error without opening a new one; preview projection is now service-side; the tabs are flat-props, keyboard-complete
and enum-paired; tests exercise the new boundaries (action ordering/failure, component order/body, cross-org 404,
keyboard, seed/pack). Residual items are P3.

`pnpm -r build`, full `pnpm test`, fresh reset + seed, and the live walk were **not** run here (out of scope for a
targeted read-only delta review; lead/coordinator owns the merge gates and walk). No DB/stack was touched.

**Concurrency note.** The tree was clean at `e60fc08c` when this review started; my typecheck (13:54–13:55) and
Vitest batch (13:55–13:57) ran before the edits below appeared. During/after the checks another agent modified four
tracked files and added one untracked review file (timestamps 13:58–14:00):
`docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md`, `LlmSettingsAdmin.tsx`, `registry.test.ts`,
`labels.ts`, and `REVIEW-L94-SPEC-DRIVEN-UI-DELTA.md`. All findings and line numbers below are against the
committed `e60fc08c` blobs. The uncommitted edits already address three of my P3 notes (registry regex now names
`AdminShell`; `ModelsSection` clears a vanished filter via `useEffect`; `TabList` `onChange` no longer casts) and
the P2 wording; **the `fr-CA.json` formatting error and the preview/unavailable-row P2 are not yet addressed**.
Nothing was reset or edited by this reviewer except this file.

---

## Previous findings — disposition at `e60fc08c`

| Prior | Status | Evidence |
|---|---|---|
| **P1-1** fail-open allowlist on import apply failure | **Resolved** | `createLlmCredential` now adds fetched model rows first, then creates the credential **once** with the real `modelAllowlist`/`defaultModel` (`core/actions/llm.ts:422-453`, `LlmSettingsAdmin.tsx:547-600`). No post-create refresh/PATCH window. A failed model add exits before create (`llm.test.ts:487-505`: create not called); a failed create leaves no key. Server still validates every allowlist/default ref against the catalogue (`service.ts:624-626`) and strict wire (`routes.ts:211-214`). |
| **P1-2** partial failure silently swallowed by `loadedAt` remount | **Resolved** | `refreshConsole` only runs **after** a successful create (`llm.ts:451-453`); failures throw before any state reload, so the keyed form is not remounted and `useCatalogSubmit` renders the error in the still-mounted form (`LlmSettingsAdmin.tsx:610-614`). No shared error state is needed because there is no longer a partial-success step to announce. The false comment was removed. Component-level error rendering on add/create failure is not explicitly asserted (action-level failure test exists) — see P3-6. |
| **P2-1** unvalidated `AdminTabs`/`AdminTab` pairing | **Resolved** | `AdminTab.tab` is now an enum (`admin-components.ts:209`) and `IntegrationsTabs` owns the fixed four ids (`IntegrationsTabs.tsx:26-33`); `validateCatalogElement` rejects a typo (`llm-admin-specs.test.ts:144-147`), the spec test asserts the exact four gates in order (`:185-205`). Operator-edited layouts can still omit a gate (seed-only completeness check) — P3-5. |
| **P2-2** tab strips lacked keyboard/roving-tabindex | **Resolved** | Shared `TabList` (`TabList.tsx:31-78`) implements roving `tabIndex` (`:57`), ArrowLeft/Right wrap, Home/End and focus-follows-selection; used by Integrations (`IntegrationsTabs.tsx:35-48`) and the AI console (`LlmSettingsAdmin.tsx:2341-2348`). Keyboard test covers roving stop, ArrowRight, End, Home, Left-wrap and focus (`IntegrationsTabs.test.tsx:99-132`). |
| **P2-3** `AdminTabs` copy nested/non-flat and untranslatable | **Resolved** | Flat string props (`emailTabLabel`…`oauthTabDescription`) in schema (`admin-components.ts:191-207`) and seed (`specs.ts:250-273`); fr-CA now translates the panel + tab copy (`fr-CA.json:190-206`) and the pack test requires it (`admin-language-pack-seed.test.ts:195-208`, passed). `AdminTab` stays a structural gate. |
| **P2-4** existing DBs need an ops step | **Resolved in intent, wording P2 below** | Decision gained "Existing databases (upgrade step)" (`DECISION…:99-112`); progress records the pre-L94 dev DB must be reset before the walk. The committed consequence text is inaccurate for the deleted component — see P2-1 below. |
| **P2-5** duplicated tab implementations | **Resolved** | `TabList` is the single ARIA strip for Integrations and the AI console; inline copies and `AccessAdmin`'s `tabClass` duplication in the new code are gone (AccessAdmin keeps its URL-nav link pattern, different role). |
| **P3** preview projection/duplication + platform scope branch | **Resolved** | Service owns the projection (`service.ts:885-912`; platform → `baseUrl: null` at `:907`); route's second `listProviders` read is gone (`routes.ts:447-475`); `previewProviderModels` signature narrowed to `orgId: string`, org scope hardcoded, platform branch removed. |
| **P3** `AdminCollapsibleSection` dead code | **Resolved (with upgrade break, P2-1)** | Component, schema, registry, capability and completeness entries removed; grep shows no live references (only historical docs). |
| **P3** duplicate extra rows | **Resolved** | `selectedKeys = [...new Set(selected)]` dedupes rows and count (`llm-admin-widgets.tsx:281-291,328-331`). No test for duplicate input/extras — P3-6. |
| **P3** stale picker search/page on provider change | **Resolved** | `ModelPicker` keyed by `providerId` (`LlmSettingsAdmin.tsx:731-738`); re-fetch clears preview/selection first (`:522-533`). |
| **P3** stale Models provider filter | **Resolved** | `effectiveProviderFilter` gates both filter and select value (`LlmSettingsAdmin.tsx:1201-1215,1265`); worktree also clears the state. |
| **P3** stale/wrong comments | **Resolved** | `audit.ts:25-29` now documents the read-only preview audit; `llm-admin-widgets.tsx:88` no longer compares to replay; `admin-actions.ts:766-770` describes import-before-create; false `llm.ts` comment removed. |
| **P3** preview test gaps | **Resolved** | Cross-org provider 404, short-key 400 and no extra endpoint calls (`routes.test.ts:870-885`); platform baseUrl redaction (`:887-905`). |
| **P3** `as never` in new PATCH | **Resolved** | New PATCH code deleted with the old flow. Pre-existing `as never` remains in the update action (`llm.ts:463`) — P3-4. |
| **P3** search semantics / AI labels not translated / platform Models table | **Open (P3)** | Unchanged; platform Models table is now recorded as follow-up in the decision (`DECISION…:79-81`) but not triaged with owner/target in discoveries — P3-7. |

---

## Delta findings

### P0

None.

### P1

#### P1-1 · `fr-CA.json` fails Biome formatting — `pnpm verify` / `pnpm check` is red

**Where:** `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json:190` (a blank line containing two
spaces after `"panels": {`).

**Evidence:** `pnpm exec biome check` on the 23 existing changed `.ts/.tsx/.json` files → exit **1**, single error:
`fr-CA.json format … Formatter would have printed the following content` at lines 189–191. The other 22 files are
clean. `L94.md`'s gate row only ran `biome check --write` on the 31 changed **ts** files (`docs/progress/L94.md:74`),
so the JSON formatting was never checked. `pnpm verify` runs repo-wide `pnpm check` (`biome check`), which will fail.

**Remedy:** delete the stray whitespace line at `fr-CA.json:190` (or `pnpm exec biome check --write packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json`), add changed JSON (or `.json`) to the lane's biome gate, and re-run `pnpm check:contracts && pnpm check` before merge.

### P2

#### P2-1 · Deleting `AdminCollapsibleSection` makes existing published `admin_integrations` panels unrenderable; the committed upgrade note understates this and reads as optional

**Where:** `packages/catalog/src/admin-components.ts` / `packages/client/src/admin/registry.ts` (component removed);
`packages/seeding/src/profiles/platform/admin-registry-seed.ts:77-93,171-240` (non-destructive seed never rewrites
the old spec); `docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md:99-112`; `docs/progress/L94.md:82-84`.

**Mechanism:** existing published `admin_integrations` panels (from seeds before L94) store elements of type
`AdminCollapsibleSection` (`sectionLlm`, `sectionComms`, …). The seed is non-destructive, so on an existing DB it
keeps that old spec and only merges missing string labels into same-type elements. After `e60fc08c`,
`AdminCollapsibleSection` is no longer in the catalog schema or client registry; unknown component types degrade to
nothing in the renderer (`packages/catalog/src/parse-props.ts:22`: reported rather than thrown so the renderer
degrades). The old Integrations page therefore renders with its `AI & LLM` chrome and blank sections, not "the old
AI section stays visible beside the new AI item" as the committed decision says (`DECISION…:103-105`). The
republish/reset step at `:106-110` is listed as "either … or" without saying that deploying this revision without
it is broken.

**Remedy:**
- Make the migration **mandatory** in the decision, progress and closure/ops notes: on an existing DB, before
  deploying this revision, republish `admin_integrations` from the new spec (removing `sectionLlm`/`sectionComms`/…
  and adding `integrationsTabs` + four `AdminTab`s) and update/publish the five `agents*` routes, or reset the admin
  registry/DB. Correct the "stays visible" sentence to "the old sections no longer render (blank) until republished".
- Consider making the upgrade operationally safe: a one-shot seed migration that drops stale removed-type elements
  only when the operator explicitly requests a seed republish, or keep a deprecated `AdminCollapsibleSection` stub
  for one release. At minimum add upgrade evidence/test (`old published panel + new seed + republish`), since a
  fresh-reset walk does not cover it.
- **Already in the working tree (uncommitted):** the decision edit at 13:59 says the old panel "references the
  now-deleted `AdminCollapsibleSection`, so those sections render blank until the panel is republished. The
  migration is therefore mandatory…". Land that edit (and mirror it in `docs/progress/L94.md`) in the follow-up
  commit.

#### P2-2 · A fetched preview re-offers unavailable catalogue rows, and importing one silently re-enables and reclassifies it as `manual`

**Where:** `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:503-520,547-579`;
`packages/client/src/admin/components/integrations/llm-admin-model.ts:137-158`;
`packages/client/src/core/actions/llm.ts:428-450`; `packages/server/src/domains/llm/service.ts:970-994`;
`docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md:78-84`.

**Mechanism:** `providerModelChoices(providerId, availableCatalogue, previewModels)` dedupes against **available**
catalogue rows only (`admin-model.ts:137-158`). If the catalogue has row `m` with `available: false` and the draft
fetch reports `m`, the preview entry is appended and offered in the picker — contradicting the decision's
"Unavailable catalogue rows are not offered." If selected (or chosen as default), `importModels` includes it
because `availableCatalogueIds` lacks it (`LlmSettingsAdmin.tsx:563-579`), and the action calls `addLlmModel`.
`addManualModel` finds the existing unavailable row and upserts it with `available: true`, `source: "manual"`
(`service.ts:978-992`), so an admin-disabled row is re-enabled and its provenance rewritten as part of a key
creation. The new test (`llm-admin-components.test.tsx:1098-1127`) only covers the no-preview case, so this path is
untested.

**Remedy (pick one and make it explicit):**
- Treat every modelId present in the full `providerCatalogue` as existing when merging preview choices (do not
  offer preview rows that collide with an unavailable catalogue row), matching "unavailable not offered"; **or**
- Keep offering them (the provider currently lists them) but document/test that selecting such a row re-enables it
  and stores it as `manual`; ideally surface that in the picker or keep the row's source/availability transition
  explicit.
Add a component test: catalogue has `gpt-x` `available:false`, preview returns `gpt-x` → assert the chosen policy.

### P3

1. **Create failure after import leaves catalogue rows.** `llm.ts:428-451` adds selected/default preview rows before
   `createLlmCredential` validates the credential body (e.g., label > max length, or a PATCH-only-style validation
   failure). If create then fails, those rows remain (as `manual`, available) with no key; a multi-import that fails
   midway similarly leaves earlier rows. There is no fail-open key and retries are idempotent, so this is a
   documented trade-off, not a blocker. Cheap hardening: validate the action params (or at least label/api-key/limits)
   against `adminActionSchemas.createLlmCredential.params` before the import loop; add a create-after-import failure
   test or record the residual rows in the decision.
2. **Imported fetched models are stored as `source: "manual"`** (`service.ts:983-992`), so Models shows "Manual"
   for models discovered from `/models` and they are not re-evaluated until the key card's Refresh models is used.
   The decision records that Refresh remains the full-catalogue path; consider noting the source change in the
   decision or keeping fetch provenance if the Models table is used to judge staleness.
3. **`registry.test.ts:60` assertion weakened in `e60fc08c`** from naming `AdminCollapsibleSection` to only the
   message prefix `/no implementation for catalogue component\(s\): /`. Still proves it throws, but no longer proves
   the error names a concrete missing component. The working tree already tightens it to
   `/no implementation for catalogue component\(s\): AdminShell/`; land that.
4. **Pre-existing `as never` in `updateLlmCredential` action** (`llm.ts:463`) was not touched; build a typed
   `LlmCredentialUpdateInput` in the follow-up when convenient.
5. **Cross-element completeness is seed-test-only.** `AdminTab.tab` is now enum-validated, so a typo is impossible;
   but an operator-edited layout that drops/duplicates an `AdminTab` renders an empty/duplicate panel with no
   validation at save. Consider validating "every IntegrationsTabs id has exactly one AdminTab" in panel validation
   or in `IntegrationsTabs` itself.
6. **Test gaps that remain** (targeted, non-blocking): component-level assertion that an import/create failure shows
   the error and keeps the form fields (action-level failure test exists); "edit key after fetch → no `importModels`,
   no add calls"; stored extras outside catalogue under search/paging and duplicate stored refs; multi-term search
   semantics (still space-joined substring `includes` at `llm-admin-widgets.tsx:295-303` and
   `LlmSettingsAdmin.tsx:1210-1218`); defaultModel preview-only flow at component level. Also
   `llm-admin-specs.test.ts:188`'s `not.toContain("AdminTabs")` is now a dead assertion (component deleted).
7. **Follow-ups/process:** `admin_panel.admin_ai` is still absent from the fr-CA pack (English fallback; the
   Integrations panel is now covered); the platform console's Models table is recorded in the decision as a
   follow-up but has no owner/target in `docs/progress/discoveries.md` (contract §6b). `docs/progress/L94.md:4`
   still says "fix commit pending" and `:98` still instructs "Commit the fix round + review files" although
   `e60fc08c` exists; update the SHA/resume state. `L94.md:74`'s biome gate should include JSON (root cause of
   P1-1).
8. **Minor `TabList` edge:** if `active` is not found, `activeIndex` clamps to 0, so `ArrowRight` jumps to index 1
   rather than 0 (`TabList.tsx:26-34`). Both callers always pass a valid active id; harmless today.

---

## Delta verification — commands and counts actually run

All commands in `C:\Workspace\noname-lane-L61`; tests/typecheck ran while the tree was still clean at `e60fc08c`.

| # | Command | Exit | Observed result |
|---|---|---|---|
| 1 | `git status --short; git log --oneline -3; git diff --stat e16e5874..e60fc08c` | 0 | tree clean at `e60fc08c`; 31 files, +1695 −489 (includes the three committed review docs) |
| 2 | `pnpm exec biome check` on 23 changed `.ts/.tsx/.json` paths (`git diff --diff-filter=ACMR --name-only e16e5874..e60fc08c -- '*.ts' '*.tsx' '*.json'`) | **1** | 23 files checked; **1 error** — `fr-CA.json:190` formatting; the other 22 clean. (A first invocation passed deleted `AdminTabs.tsx`, producing a Biome internal "file not found"; re-ran excluding deleted paths.) |
| 3 | `pnpm --filter @noname/auth --filter @noname/catalog --filter @noname/contracts --filter @noname/layout-defaults --filter @noname/client --filter @noname/server --filter @noname/seeding typecheck` | 0 | 7/7 packages `Done` |
| 4 | `pnpm exec vitest run` — 15 targeted files (below) | 0 | **15 files / 219 tests passed** |
| 5 | `pnpm check:contracts` | 0 | routes 437, responders 414, validated 343, unvalidated responders 71, todo 0, wire-named 0 |
| 6 | `pnpm check:surface` | 0 | surface ok, 1783 files scanned |

Vitest batch (command 4): `llm-admin-components.test.tsx` (28), `IntegrationsTabs.test.tsx` (4),
`llm-admin-specs.test.ts` (8), `core/actions/llm.test.ts`, `platform/registry.test.ts` (6), `server/domains/llm/http/routes.test.ts`,
`route-parity.test.ts`, `http/audit.test.ts` (6), `domains/llm/service.test.ts`, `adapters/provider-client.test.ts`,
`contracts/src/llm.test.ts`, `catalog/src/capabilities.completeness.test.ts` (4), `admin-registry-seed.test.ts` (10),
`admin-language-pack-seed.test.ts`, `auth/src/capabilities.test.ts` — total 219.

**Not run:** repo-wide `pnpm check` / full `pnpm verify`, `pnpm -r build`, fresh reset/migrate/seed, live browser
walk (lead/coordinator). The targeted Biome run is sufficient to know `pnpm check` will fail on `fr-CA.json`.

## Recommendation

Fix P1-1 (one whitespace line) and land the P2-1 decision/progress correction + mandatory migration instruction;
re-run `pnpm exec biome check` (including JSON), the targeted Vitest batch and `pnpm check:contracts`; then merge.
P2-2 and the P3 items can follow in the same round or be recorded with owner/target. Delta verdict:
**PASS WITH FIXES**.
