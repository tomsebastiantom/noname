# L94 spec-driven-ui delta review — fix round

**Reviewer:** review-l94-ui
**Date:** 2026-12-25
**Worktree:** `C:\Workspace\noname-lane-L61`, branch `lane/L94`, HEAD `e60fc08c`
**Delta reviewed:** `e16e5874..e60fc08c` — 31 files, +1695 / −489 (includes the three review docs committed with the fix)
**Prior review:** `docs/2026-12-25/REVIEW-L94-SPEC-DRIVEN-UI.md` (pinned `e16e5874`)

## Verdict

**PASS**

Both P2 findings from the prior review are resolved, the `AdminTab` pairing is now enforced by schema + spec test,
and the fix round's extra changes (fail-safe model import, preview service projection, provider key states,
picker/table edge cases) did not introduce a regression in the reviewed areas. No P0, P1 or P2 findings remain.
The notes below are P3 hardening/cleanup items only.

## P0

None.

## P1

None.

## P2

None. Both prior P2s verified closed:

### P2-1 (prior) — resolved: Integrations tab copy is now flat string props and translatable

- `packages/catalog/src/admin-components.ts:191-214` — `IntegrationsTabs` props are flat strings:
  `title`, `description` (via `panelLabels`), `tabsAriaLabel`, and the eight
  `email/inbox/webhooks/oauthTabLabel|Description` keys. No nested tab/config array remains.
- `packages/layout-defaults/src/specs.ts:250-272` — `adminIntegrationsSpec` passes those flat props
  (`emailTabLabel: "Email & delivery"`, `inboxTabLabel`, `webhooksTabLabel`, `oauthTabLabel`, and the four
  descriptions); `title: "Integrations"` still owns the panel chrome.
- `packages/client/src/admin/components/shared/IntegrationsTabs.tsx:20-50` — builds the fixed four-tab list from
  the props; `AdminTab` (`:53-64`) uses the enum id for `aria-labelledby`/panel id.
- `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json:191-204` — full
  `admin_panel.admin_integrations` → `integrationsTabs` translation of all 11 string props (title, description,
  aria label, 4 labels, 4 descriptions).
- `packages/seeding/src/profiles/platform/admin-language-pack-seed.test.ts:192-206` — asserts the pilot pack
  translates `admin_integrations` (including `emailTabLabel` and `oauthTabDescription`), so the vocabulary really
  accepts these props. The pack still passes the clean-UTF-8, placeholder and consistency tests.

### P2-2 (prior) — resolved: shared `TabList` with roving tabindex, Arrow/Home/End and keyboard tests

- `packages/client/src/admin/components/shared/TabList.tsx:33-75` — one ARIA tab strip: single tab stop
  (`tabIndex={active === tab.id ? 0 : -1}`, `:57`), `ArrowRight`/`ArrowLeft` wrap, `Home`/`End` jump
  (`:60-73`), and focus follows selection via the button ref map (`:36-38`, `:49-51`).
- `IntegrationsTabs.tsx:37-45` uses it; `LlmSettingsAdmin.tsx:36, 2341-2347` now uses the same primitive
  instead of its hand-written tablist (panel ids updated to `llm-panel-*` to match the shared prefix).
- `packages/client/src/admin/components/shared/IntegrationsTabs.test.tsx:64-132` — pins initial first tab,
  hidden-but-mounted panels, click switching, `aria-selected`/`aria-controls`/`aria-label`, tabIndex 0/-1, and
  ArrowRight → End → Home → ArrowLeft wrap with focus following selection. Orphan-`AdminTab` test retained
  (`:134-148`).
- Keyboard reachability + hidden-panel focus/a11y behavior verified; `LlmSettingsAdmin`'s tab strip now inherits
  the same behavior from `TabList`.

### AdminTab enum pairing — resolved

- `packages/catalog/src/admin-components.ts:208-212` — `AdminTab.props.tab` is
  `z.enum(["email", "inbox", "webhooks", "oauth"])`.
- `packages/client/src/admin/llm-admin-specs.test.ts:144-147` — a mistyped gate id (`typo`) fails catalogue
  validation; `:206-209` pins the four `AdminTab` props to `["email", "inbox", "webhooks", "oauth"]`, matching
  `IntegrationsTabs`' fixed tab list.
- `IntegrationsTabs.test.tsx` renders one `AdminTab` per enum id; the enum prevents the previous silent
  empty-tab failure.

### Regression checks on the rest of the fix round — clean

- **Removed components have no dangling code references.** `git grep` for `AdminTabs`, `AdminCollapsibleSection`,
  `llm-tabpanel-`, `llm-tab-` finds only historical docs/reviews, no code/spec/seed/catalog/permission/test
  consumers; `catalog-renderer-parity`, `capabilities.completeness`, `platform/registry.test` and
  `catalog/src/capabilities.completeness.test.ts` pass.
- **Preview route** now projects a platform provider's `baseUrl` to `null` in
  `packages/server/src/domains/llm/service.ts:885-908` and drops the route's second provider read
  (`http/routes.ts:437-470`); server tests still pin draft-key success, no stored key/model rows, no secret in
  audit, platform redaction, invalid/missing key 400, and cross-org 404 with no provider call.
- **Fail-safe import** (`packages/client/src/core/actions/llm.ts:422-459`): selected/default fetched models are
  added to the org catalogue via `addLlmModel` **before** the single `createLlmCredential` call; the strict wire
  body carries the allowlist/default but never `importModels`; a failed model add creates no credential (tested
  in `core/actions/llm.test.ts` and the component test); no post-create refresh/PATCH window. `importModels` is
  catalog-action-only and validated as `{modelId, displayName?}[]` (`admin-actions.ts:766-779`).
- **Provider truth**: new `providerInactiveKeyLabel` is present in the tenant schema (`admin-components.ts:430`),
  the labels seed (`labels.ts:807`), and the component source (`LlmSettingsAdmin.tsx:395`), so the
  `llm-admin-specs` schema↔seed↔source parity test still holds; active/inactive/no-key sorting is consistent.
  Decision wording was aligned (default provider may carry default + funding badges).
- **Picker/table edge fixes**: preview is cleared when re-fetching (`LlmSettingsAdmin.tsx:522-528`), the create
  picker remounts per provider (`:732`), dedupe count/rows in `ModelPicker` (`llm-admin-widgets.tsx:280-350`),
  and `effectiveProviderFilter` prevents a vanished provider filter from hiding the table
  (`LlmSettingsAdmin.tsx:1201-1209,1265`); unavailable catalogue rows are not offered (tested).
- **Review follow-ups recorded**: decision doc now records the platform Models-table exemption, badge semantics,
  selected-model import-before-create, and an explicit "Existing databases" republish/reset step; stale route
  comments fixed; the prior `patch as never` orchestration cast is gone; preview action permission is pinned
  (`llm-admin-specs.test.ts:303-305`) and added to `WRITE_LLM_ACTIONS` so the role matrix covers it.

## P3 — remaining notes (non-blocking)

1. **Existing DBs keep the old Integrations panel until republished or reset.** The seed is deliberately
   non-destructive (`packages/seeding/src/profiles/platform/admin-registry-seed.ts:74-80,117-128`), so
   `seed:admin-registry` adds `admin_ai`/`ai`/new `agents*` state but does not rewrite the already-published
   `admin_integrations` panel or move the published `agents*` routes. Since `AdminCollapsibleSection` and
   `AdminTabs` are now deleted from the catalog, an un-migrated DB will render the old Integrations spec against
   missing component types (blank panel). This is documented in the decision § "Existing databases" and
   progress Blockers, and the release path is fresh reset + seed before the live walk. Keep that step mandatory
   for the merged revision (and the walk should not be run on the pre-L94 DB).
2. **Pre-existing duplicate provider-form ids remain.** `LlmSettingsAdmin.tsx:237-263` uses fixed
   `llm-provider-name`/`kind`/`baseurl` ids in the shared `ProviderForm`; the always-rendered create form (`:465`)
   and an opened edit form (`:422`) coexist, and the "keeps every DOM id unique" test does not open a provider
   edit form. Pass an `idPrefix` and extend that test.
3. **`platform/registry.test.ts:56-60` lost its concrete expectation.** The regex was relaxed from pinning
   `AdminCollapsibleSection` to `/no implementation for catalogue component\(s\): /`; it still proves the throw
   path, but no longer pins the missing set. Pin a concrete expected component name/list.
4. **New assertion cast at the shared tab boundary.** `LlmSettingsAdmin.tsx:2346` does
   `setTab(id as typeof tab)` because `TabList`'s `onChange` is `(id: string) => void`. Make `TabList` generic over
   the id union (or look the id up in the literal `tabs` array) to avoid the cast.
5. **Unavailable-but-previewed model re-enable edge.** If a model exists in the org catalogue as unavailable and
   the preview reports it, it is offered via the fetched list and included in `importModels`; `addManualModel`
   (`service.ts:972-995`) upserts it with `available: true, source: "manual"`, silently re-enabling it when the
   key is saved. The updated hint says selected models not in the catalogue are added — this case re-enables one.
   Consider excluding unavailable catalogue ids from `importModels` (or saying so in the hint) and adding a test.
   Also, a mid-list import failure leaves earlier added catalogue rows (harmless/idempotent) though no
   credential — acceptable.
6. **Stale `providerFilter` state.** `ModelsSection` computes `effectiveProviderFilter` but leaves the raw
   `providerFilter` state; if the provider's models reappear after a reload, the old filter reactivates. Typing
   the select to the effective value is fine; clearing state when the option disappears would be cleaner.
7. **No direct keyboard assertion on the AI console's `TabList` instance.** The shared primitive is exercised
   through `IntegrationsTabs.test.tsx`; a one-line ArrowRight assertion inside `llm-admin-components.test.tsx`
   would pin the AI wiring too.
8. **`IntegrationsTabs` is not in the `PARITY` table** of `llm-admin-specs.test.ts`. Validation and explicit
   assertions cover title + four labels + AdminTab ids, but not the four tab descriptions/aria label, and extra
   seed props would not be caught by a seed↔schema equality check. Low risk because the component consumes every
   schema key and typecheck derives the label type from the schema.
9. **Progress/state doc is behind the commit.** `docs/progress/L94.md:4` still says "fix commit pending (see
   Resume)" and does not name `e60fc08c`; update the State/Branch line to the fix SHA and refresh test counts
   before handoff.
10. **Minor a11y polish still open from the prior round**: preview result / selected-count / page indicator are
    not live regions; table `<th>` cells lack `scope="col"`; active tab description is not referenced from the
    panel. Consistent with existing admin styling; fine to defer.

## Commands / counts run (targeted, in `C:\Workspace\noname-lane-L61`)

- `git status --short`: clean at start; `git rev-parse HEAD` → `e60fc08cf68885305f0a7be787ed6057d106b5a2`;
  `git diff --stat e16e5874..e60fc08c` → 31 files, 1695 insertions, 489 deletions.
- `pnpm exec vitest run` on 13 targeted files:
  `IntegrationsTabs.test.tsx`, `llm-admin-components.test.tsx`, `llm-admin-specs.test.ts`,
  `core/actions/llm.test.ts`, `catalog/capabilities.completeness.test.ts`, `contracts/llm.test.ts`,
  `server/llm/routes.test.ts`, `server/llm/route-parity.test.ts`, `seeding/admin-language-pack-seed.test.ts`,
  `seeding/admin-registry-seed.test.ts`, `catalog-renderer-parity.test.ts`, `platform/registry.test.ts`,
  `auth/capabilities.test.ts`
  → **13 files / 170 tests passed** (exit 0, 86.17 s). Breakdown: IntegrationsTabs 4, llm-admin-components 28,
  llm-admin-specs 8, actions llm 25, contracts 9, server routes 38, route-parity 4, seeding 10, language packs 15,
  catalog completeness 4, auth capabilities 16, renderer parity 3, registry 6.
- `pnpm --filter @noname/client --filter @noname/catalog --filter @noname/auth --filter
  @noname/layout-defaults --filter @noname/server --filter @noname/seeding --filter @noname/contracts typecheck`
  → **7 packages Done** (exit 0).
- Not run (targeted delta scope per brief): full `pnpm -r typecheck`, `pnpm verify`, build, contracts gate,
  fresh reset/seed, live browser walk. The pre-L94 DB must be reset+seeded before the live walk (see P3-1).
- Only file created by this review: this delta review file. No code, commits, DB or stack touched.
