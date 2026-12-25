# Standards micro-delta review — L94 delta fixes

**Reviewer:** Standards reviewer (lane L94)
**Delta reviewed:** `e60fc08c..599ca16d` (`fix(ai): close L94 delta findings and record follow-ups`)
**Commit pinned:** `599ca16d` on `lane/L94`; **prior reviews:** `REVIEW-L94-STANDARDS.md` (`e16e5874`),
`REVIEW-L94-STANDARDS-DELTA.md` (`e60fc08c`)
**Worktree:** `C:\Workspace\noname-lane-L61` — clean at `599ca16d` for this review.
**Scope requested:** verify the two merge-blocking items from the standards delta (Biome/`pnpm check` green on
`fr-CA.json`; preview rows colliding with disabled catalogue rows excluded, with a test), the decision wording
correction, and the small P3 fixes in this commit. Targeted `pnpm check`/tests only.

## Verdict

**PASS.** Both merge-blocking items are closed, with the requested test and no new regression in the touched
paths. The decision wording is corrected and the small P3 fixes landed. Remaining notes are non-blocking P3
(progress SHA/Resume staleness; the connection-test count still reports provider-returned models rather than
selectable ones; two decision follow-ups lack an owner/target in the discoveries ledger).

`pnpm -r build`, full `pnpm test`, fresh reset + seed, and the live walk were not run (merge/walk owned by
lead/coordinator). No DB/stack was touched. I added only this file.

---

## 1. Merge blocker: `fr-CA.json` Biome / `pnpm check` — **closed**

- `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json:189-190`: the whitespace-only blank line
  after `"panels": {` is gone; the `admin_panel.admin_integrations` entry now directly follows.
- **`pnpm check` (repo-wide `biome check`) → exit 0: "Checked 2970 files in 25s. No fixes applied."** This is the
  gate `pnpm verify` runs, so the previous P1 is closed.
- The fr-CA pack content is still valid: `admin-language-pack-seed.test.ts` (15 tests) passed, including the
  required `admin_panel.admin_integrations` translation assertions.

## 2. Merge blocker: preview rows colliding with disabled catalogue rows — **closed, with test**

- `packages/client/src/admin/components/integrations/LlmSettingsAdmin.tsx:506-521`: `unavailableCatalogueIds` is
  built from `providerCatalogue` rows where `available === false`; `freshPreviewModels` filters those modelIds out
  of the preview list.
- Both downstream consumers use the filtered list, so a disabled row can neither be offered nor imported:
  - picker/default selection: `providerModelChoices(providerId, availableCatalogue, freshPreviewModels)`
    (`:527`);
  - import set: `previewById` is built from `freshPreviewModels` (`:562`), so `importModels` cannot include a
    collision and `addLlmModel` is not called for it.
- The preview success text and `previewValid` still use the raw `previewModels` (the provider's live list), which
  is correct for "connection test passed"; only selectable/importable rows are filtered.
- **Test:** `packages/client/src/admin/components/integrations/llm-admin-components.test.tsx:1132-1166`
  ("does not re-offer a previewed model that the catalogue has disabled"): seeds `ORG_MODEL` with
  `available: false`, fetches the default preview (`fetched-one`, `gpt-x`), ticks restrict, and asserts
  `Fetched One` is offered while `GPT X` is not. This fails on `e60fc08c` (where `providerModelChoices` merged
  preview rows over `availableCatalogue` only) and passes here.
- No new regression in the filter: non-colliding preview models (not in the catalogue) remain offered and
  importable; available catalogue rows and platform-provider behaviour are unchanged.

## 3. Decision wording correction — **verified**

- `docs/2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md:101-113`: now states the old published panel
  references the deleted `AdminCollapsibleSection` and "those sections render blank until the panel is
  republished. The migration is therefore mandatory before deploying this revision to an existing database",
  followed by the two options (republish/update or reset) and the fresh-walk caveat. The previous
  "old AI section therefore stays visible" wording is gone.
- Added "Follow-ups recorded (non-blocking for this UX round)" (`:115-128`): `source:"manual"`/batching provenance,
  AI-console localisation, tenant edit/policy pickers still listing unavailable rows, and the platform Models-table
  exemption. This records the P3 residuals I raised; the batch-import follow-up names an owner/target.

## 4. Small P3 fixes in `599ca16d` — **verified**

- `llm-admin-specs.test.ts`: dead `expect(integrations).not.toContain("AdminTabs")` removed.
- `platform/registry.test.ts:60`: regex pinned back to a concrete component name —
  `/no implementation for catalogue component\(s\): AdminShell/`.
- `LlmSettingsAdmin.tsx:2354-2362`: `TabList.onChange` no longer casts; typed `tabs.find(...)` lookup.
- `LlmSettingsAdmin.tsx:1211-1216`: `ModelsSection` clears a provider filter that the select no longer offers
  (`useEffect` when the effective filter is empty).
- `layout-defaults/src/labels.ts:843`: preview hint now says "not already **available** in the catalogue".
- `llm-admin-components.test.tsx:1251-1302`: form-level failed-import test — typed error stays visible
  (`LLM_PROVIDER_NOT_FOUND: not org-owned`), no credential POST is sent, and the entered API key remains in the
  form (locks the prior P1-2 regression at the UI boundary). `renderTenant` gained an optional fetch override for
  this (`:763-774`).
- `docs/progress/L94.md`: state updated to "ready to integrate"; the merged/open review results and the fixes are
  recorded; gates row records the delta-fix checks.

---

## Remaining findings (non-blocking P3)

1. **Progress SHA/Resume still stale.** `docs/progress/L94.md:4` says "delta-fix commit pending (see Resume)" and
   `Updated` is still `13:40`; the Resume block (`:98-100`) still instructs "Commit the fix round + review files,
   dispatch delta reviews, merge onto main…". At `599ca16d` the delta fixes and all three delta review files are
   committed and the reviews are done. Record `599ca16d` (short SHAs `e16e5874` → `e60fc08c` → `599ca16d`) and the
   next action (rebase/merge → full gates → reset+seed → walk) before handing off (contract §1/§8).
2. **Connection-test count vs selectable count.** `LlmSettingsAdmin.tsx:689-694` reports
   `formatCount(previewModels.length)` (all provider-returned models, including disabled collisions), while the
   picker only offers `freshPreviewModels`. The new test intentionally sees "2 models in 17 ms" with one selectable
   row. This is defensible (the count is the provider connection result), but the wording could distinguish
   "provider returned N" from "offers M"; optional follow-up.
3. **Follow-up ownership.** Of the four recorded follow-ups (`DECISION…:115-128`), only the batch-import item names
   an owner/target. The localisation pass, tenant edit/policy picker filtering, and platform Models-table item
   should also be entered in `docs/progress/discoveries.md` with class/severity/owner/target per contract §6b if
   they are not folded into the next lane.

## Commands and counts actually run (targeted; clean tree at `599ca16d`)

| # | Command | Exit | Observed result |
|---|---|---|---|
| 1 | `git status --short; git log --oneline -4; git rev-parse HEAD; git diff --stat e60fc08c..599ca16d` | 0 | clean at `599ca16d`; delta **11 files, +740 / −17** (includes the three delta review docs) |
| 2 | `pnpm check` (repo-wide `biome check`) | **0** | **Checked 2970 files in 25s. No fixes applied.** — `fr-CA.json` gate green |
| 3 | `pnpm exec vitest run` — `llm-admin-components.test.tsx` (30), `IntegrationsTabs.test.tsx` (4), `llm-admin-specs.test.ts` (8), `core/actions/llm.test.ts` (25), `platform/registry.test.ts` (6), `admin-language-pack-seed.test.ts` (15) | **0** | **6 files / 88 tests passed** (includes the new disabled-collision and form-level failure tests) |
| 4 | `pnpm --filter @noname/client --filter @noname/layout-defaults --filter @noname/seeding typecheck` | **0** | 3/3 packages `Done` |

Not run: full `pnpm verify`, `pnpm -r build`, `pnpm -r typecheck` (all packages), fresh reset/seed, live walk.
