> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/catalog` — audit

> **Scope:** 13 non-test files, 2,673 lines under `packages/catalog/src`, plus the consumers that decide
> whether the catalogue is real: `client/src/{catalog,catalog-loader,component-schemas}.ts`,
> `client/src/layout-catalogue.test.ts`, the server layout write path, `@noname/layout-defaults`.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

`@noname/catalog` is a **Zod-only, React-free registry of UI block contracts**: 63 component prop schemas (core 18, commerce 11, admin 29,
editor 5), 105 action param schemas, 6 action→capability contracts and a few shared label schemas. The public surface is the barrel plus 9
subpath exports ([`package.json:7-18`](../../../packages/catalog/package.json:7)); the only runtime deps are `zod` and `@noname/shared`
([`package.json:23-26`](../../../packages/catalog/package.json:23)), so it is node-safe by construction.

- **Stated purpose:** "the single node-safe definition of what a block is … Keeping one copy here means the answer cannot differ between
  those consumers" ([`index.ts:7-16`](../../../packages/catalog/src/index.ts:7)).
- **Who imports it:** `@noname/eval` (all three checks), `@noname/layout-defaults` (login defaults), and `@noname/client` through one-line
  re-export shims. **No server domain imports it** — `rg "@noname/catalog" packages/server` → 0 hits.
- **Must never do:** render, import React, or hold page composition — that belongs to `@noname/layout-defaults`
  ([`LAYOUT-CATALOGUE-RFC.md:354`](../../../docs/2026-11-16/LAYOUT-CATALOGUE-RFC.md:354)).
- **Data model, and its gaps.** A definition is an implicit structural literal `{ props: ZodObject, description: string, slots?: string[] }`
  — **no exported type for it**, and no field for id, version, category, icon, tags, renderer binding, default props or permission.
  Representative: [`core.ts:46-53`](../../../packages/catalog/src/core.ts:46) (`ButtonBase`). The palette categories, icons, tags and
  preview metadata specified in
  [`COMPONENT_CATALOG_REQUIREMENTS.md:974-1000`](../../../docs/2026-08-22/COMPONENT_CATALOG_REQUIREMENTS.md:974) were never added; the
  palette is a flat, ungrouped list
  ([`ComponentPalette.tsx:261-280`](../../../packages/client/src/editor/components/palette/ComponentPalette.tsx:261)).
- **Verdict:** declarative data and correctly React-free, but "one copy" holds only for the Zod objects — not for the types, defaults,
  vocabulary or registration every consumer re-derives by hand.

## 2. Findings

Local root causes (`LRC-n`) are stated once and reused; all five are candidates for `02-SYSTEMIC-ROOT-CAUSES.md`.

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `CAT-01` | S1 | AX | Loose layering (layer bypass): validator not on the write path | `layout-helpers.ts:14-18` vs `index.ts:95-111` | LRC-2 |
| `CAT-02` | S1 | AX | Duplicated source of truth: schemas do not generate types | 21 hand-written prop shapes vs 63 schemas | LRC-1 |
| `CAT-03` | S2 | AX | Ambiguous ownership of the vocabulary (two truths) | 36 shadcn types rendered, unknown to the catalog | LRC-3 |
| `CAT-04` | S2 | AX | No registration/versioning contract | `manifest-store.ts:44-63`; `worker.ts:58-63` | LRC-4 |
| `CAT-05` | S2 | SEC | Fail-open projection + convention-typed action props | `filter-spec.ts:69-84`; 0 overlap between two permission tables | LRC-5 |
| `CAT-06` | S3 | SM | Duplicated defaults (three writers, one reader) | `commerce.ts:31-88` vs `editor-overrides.ts:16-17` | LRC-1 |
| `CAT-07` | S3 | SM | Long `if` chain on a type tag (names tested outside the catalogue) | 13 branch sites in 8 files | LRC-5 |
| `CAT-08` | S3 | DX | Missing structural tests (the RFC's own acceptance row is absent) | `layout-catalogue.test.ts:6-40`; `LAYOUT-CATALOGUE-RFC.md:766` | LRC-2 |
| `CAT-09` | S3 | AX | Dead code still claiming canonical status | `client/src/catalog.ts` + `component-schemas.ts`, 0 importers | LRC-4 |

**LRC-1 — The catalogue is a source of schemas, not of types or defaults.** Nothing exports a component's props type (only
`EditorShellLabels`, `LoginViewFields`, `CatalogComponentType`), so every renderer restates shape and every default gets a second author.

**LRC-2 — No schema-aware gate exists where layouts are written.** Validation is an *offline, optional* checker (`@noname/eval`) plus an
object-shaped sanity check; the write route and the wire accept any JSON.

**LRC-3 — The vocabulary is concatenated per consumer, not registered once.** `@noname/catalog` is one of four places answering "which
block types exist".

**LRC-4 — A catalogue entry has no lifecycle contract.** It is a key in a TS module namespace: no id, version, compatibility range,
manifest or registration seam, so neither a pack nor a stored layout can name the contract version it was written against.

**LRC-5 — A definition declares one capability (`slots`) and no others.** Whether a block is a container, chrome, a nav carrier or an
action carrier is inferred from its **name** by each consumer.

## 3. Findings in detail

### `CAT-01` — Nothing validates props where layouts are written, so an invalid layout is stored, published and served
- **Symptom:** a spec with a misspelled block type or a missing required prop is accepted by `POST/PUT /api/documents/layout` and by
  publish; only the offline eval service ever reports it.
- **Evidence:** the write gate checks "is an object" in three lines —
  [`layout-helpers.ts:14-18`](../../../packages/server/src/domains/documents/services/layout-helpers.ts:14), called at
  [`layouts.service.ts:35`](../../../packages/server/src/domains/documents/services/layouts.service.ts:35) and `:94`; publish validates
  `shellRef` only (`layout-helpers.ts:43-60`). `validateCatalogElement` has exactly **one** caller,
  [`eval/checks/manifest.ts:130`](../../../packages/eval/src/checks/manifest.ts:130), and that check is skipped for every non-standalone
  layout (`manifest.ts:128`). The wire keeps the payload free-form on purpose
  ([`contracts/src/edge.ts:52`](../../../packages/contracts/src/edge.ts:52)). Count: **0 of 3** layout mutation paths (`create`, `update`,
  `publish`) inspect component types or props.
- **Root cause:** LRC-2 — the schema is consulted by a checker that runs after the fact, outside the process that accepts the write.
- **Impact now:** even the eval path discards the parse result ([`index.ts:104-105`](../../../packages/catalog/src/index.ts:104)), so
  defaults are never applied. Four scars show the gap being papered over: a one-prop rename shim for agent writes
  ([`normalize-layout-spec.ts:12-19`](../../../packages/server/src/domains/documents/services/normalize-layout-spec.ts:12)), a defensive
  `props.parse()` in one renderer ([`orders-admin.tsx:102`](../../../packages/extensions/src/commerce/orders-admin.tsx:102)), a hardcoded
  literal fallback for a missing default ([`orders-admin.tsx:292`](../../../packages/extensions/src/commerce/orders-admin.tsx:292)), and a
  `console.info` when login branding finds no `LoginForm`
  ([`edge/service.ts:194-206`](../../../packages/server/src/domains/edge/service.ts:194)).
- **Impact at 10×:** every new writer (agent, SDK, tenant pack) gets an unvalidated path and the defect surfaces as a blank storefront
  block in production instead of a rejected save. There is also **no migration path for a renamed prop**: the only shim is called by agent
  tools alone ([`patch-layout-draft.ts:47`](../../../packages/server/src/domains/agent/mastra/tools/patch-layout-draft.ts:47),
  [`revert-layout-patch.ts:44`](../../../packages/server/src/domains/agent/revert-layout-patch.ts:44)), and `LAYOUT_CATALOGUE_VERSION`
  versions page compositions, not component props ([`layout-defaults/src/index.ts:57`](../../../packages/layout-defaults/src/index.ts:57)).
- **Fix:** make the catalogue the only gate. (1) Export `validateElement(type, props)` returning `{ ok, data }` with **parsed** props
  (defaults applied). (2) Call it in `layouts.service.create/update/publish` and reject with the existing `ValidationError`. (3) Persist
  `catalogVersion` per layout (next to `meta.seed.catalogueVersion`) and add `migrateSpec(spec, from)`, invoked on read in
  `layouts.resolve`; absorb `normalize-layout-spec.ts` as migration entry #1. Invariant: *a row that exists has satisfied the schema that
  will read it, and names the version that wrote it.*
- **OSS precedent:** Payload — field configs are simultaneously admin form, API validator and DB shape, and save is rejected when
  validation fails ("stored ⇒ already valid"). Kubernetes for the version half: every persisted object carries `apiVersion` and the server
  converts on read.
- **Effort / risk:** M / med (touches agent and admin write paths; needs a backfill dry-run). **Depends on:** `CAT-02`.
- **Do not:** validate only in the editor. The editor is one of four writers; an agent or SDK write still bypasses it.

### `CAT-02` — The schema is not the type source, so 22 of 63 components restate props by hand and have drifted
- **Symptom:** a component's prop shape exists in two or three places that can disagree — and do.
- **Evidence:** the package exports **zero** component prop types (`rg "z\.infer" packages/catalog/src` → 2 hits, both label/view types);
  the only type another package imports is `ActionContract` ([`eval/src/contracts.ts:2`](../../../packages/eval/src/contracts.ts:2)).
  Renderers instead declare props by hand: **21 declarations covering 22 components** — 9 inline `ComponentCtx<{…}>` (`rg -c "ComponentCtx<\{"` → 5 files, 9 sites, e.g. [`core/components.tsx:35`](../../../packages/client/src/core/components.tsx:35)) plus 12
  named `*Props` in 6 files (`HeroProps` [`commerce/components.tsx:22`](../../../packages/extensions/src/commerce/components.tsx:22),
  `OrdersAdminProps` [`orders-admin.tsx:15`](../../../packages/extensions/src/commerce/orders-admin.tsx:15), `AdminShellProps`
  [`AdminShell.tsx:10`](../../../packages/client/src/admin/components/shell/AdminShell.tsx:10)). One component's props appear in **5**
  places: OrdersAdmin's 64 keys in the schema ([`commerce.ts:12-90`](../../../packages/catalog/src/commerce.ts:12)), the hand-written type
  (`orders-admin.tsx:15-80`), 56 literal values ([`labels.ts:386`](../../../packages/layout-defaults/src/labels.ts:386)), the spec
  ([`specs.ts:637`](../../../packages/layout-defaults/src/specs.ts:637)) and the test
  ([`catalog-schemas.test.ts:176`](../../../packages/extensions/src/commerce/catalog-schemas.test.ts:176)).
- **Evidence of actual drift:** `AdminShellProps.description?: string | null` is optional
  ([`AdminShell.tsx:18`](../../../packages/client/src/admin/components/shell/AdminShell.tsx:18)) while the schema is required-nullable
  ([`admin-components.ts:13`](../../../packages/catalog/src/admin-components.ts:13)); the dead Hero copy uses `ctaLabel`
  ([`component-schemas.ts:10`](../../../packages/client/src/component-schemas.ts:10)) where the live one uses `ctaText`
  ([`commerce.ts:146`](../../../packages/catalog/src/commerce.ts:146)).
- **Root cause:** LRC-1 — nothing maps a component key to its inferred type, so a consumer cannot *consume* the schema and must copy it.
- **Impact now:** a schema edit is a silent breaking change for three renderers and the editor; the compiler cannot catch it because the
  types are independent.
- **Impact at 10×:** the cost per added prop is schema + type + label + seed + test, and the drift rate grows with contributor count. This
  is the package's central risk.
- **Fix:** export the mapping once — `type CatalogProps<K extends CatalogComponentType> = z.infer<(typeof catalogComponentSchemas)[K]["props"]>` plus `defineComponent<K>(key, def)`. Change every renderer to
  `ComponentCtx<CatalogProps<"OrdersAdmin">>` and delete all 21 declarations; add `satisfies` at each registry map so a mismatched renderer
  fails `tsc`. Invariant: *a prop exists in one place; renaming it is one edit and a compile error everywhere it is read.*
- **OSS precedent:** Payload (`payload generate:types`) and Sanity (`sanity typegen`) derive TypeScript from the schema that drives editor
  and validator, so the type is an output, never a second input.
- **Effort / risk:** M / low (mechanical, compiler-guided). **Depends on:** none; unblocks `CAT-01`, `CAT-06`.
- **Do not:** hand-write a `CatalogProps` interface per component and police it with a lint rule — that relocates the duplication instead
  of removing it.

### `CAT-03` — The catalogue knows 63 of the 99 block types the storefront renders, so the editor can publish layouts the platform calls invalid
- **Symptom:** drag a shadcn block (e.g. `Card`) into a tenant page and publish — the page renders, and eval's M5 vocabulary check reports
  `unknown block type "Card"` for that layout.
- **Evidence:** the client renders the union of catalog schemas and 36 shadcn definitions
  ([`platform/catalog.ts:10-12`](../../../packages/client/src/platform/catalog.ts:10),
  [`platform/registry.ts:10`](../../../packages/client/src/platform/registry.ts:10)); the package has no shadcn dependency at all
  ([`package.json:23-26`](../../../packages/catalog/package.json:23)). Count: **36** definitions exported by the installed
  `@json-render/shadcn@0.20.0` (counted: top-level keys in `packages/client/node_modules/@json-render/shadcn/dist/catalog.js`), **0**
  present in `catalogComponentSchemas`. The palette is built from the **live registry**, not the catalog
  ([`edit-metadata.ts:116-119`](../../../packages/client/src/editor/lib/edit-metadata.ts:116)), so a shadcn block with field-shaped props is
  addable (`Card` has five such fields), while `catalogHasType` returns `false` for a block the renderer serves
  ([`index.ts:44-46`](../../../packages/catalog/src/index.ts:44)).
- **Root cause:** LRC-3 — "renderable" and "declared" are two independently maintained sets.
- **Impact now:** the release verdict can fail a tenant for a layout the product invited them to build; "unknown block type" is a false
  positive.
- **Impact at 10×:** every third-party or extension pack adds a third set; the gap becomes the normal state rather than an edge case.
- **Fix:** one merged map that *is* the vocabulary — `catalogComponentSchemas` re-exports the (curated) shadcn definitions, so
  `Object.keys(registry) ⊆ Object.keys(catalogComponentSchemas)` is a fact enforced by §5 test 2; the client imports the merged map from
  the catalogue instead of re-merging it.
- **OSS precedent:** Builder.io — `Builder.registerComponent()` is simultaneously "the renderer can draw it" and "the editor knows it";
  there is no second list to drift.
- **Effort / risk:** S / low. **Depends on:** none.
- **Do not:** delete the eval vocabulary check to silence the false positive. The check is right; the vocabulary is wrong.

### `CAT-04` — No extension contract: a component is a module key, and the only tenant-pack path is single-slot and unversioned
- **Symptom:** a tenant or pack author cannot add a block without editing core files; via the tenant-pack path, a second pack silently
  replaces the first and no stored layout knows which contract it targeted.
- **Evidence:** adding one admin panel edits **5** hand-maintained files (schema → registry → permissions → labels → spec) and a
  **6th** for the palette — which is already missing for **10 of 29** admin components (`FormsAdmin`, `PlatformTenantsAdmin`,
  `SchedulesAdmin`, `AudiencesAdmin`, `TracesAdmin`, `CommsContactsAdmin`, `CommsDeliveriesAdmin`, `CommsInboxAdmin`,
  `WebhookSubscriptionsAdmin`, `NoAccessPanel`; set-difference against
  [`admin-palette-excluded.ts:2-22`](../../../packages/client/src/editor/lib/admin-palette-excluded.ts:2)). The tenant seam is one slot:
  `addComponent` overwrites `manifest.private`
  ([`manifest-store.ts:44-56`](../../../packages/server/src/domains/tenant/adapters/manifest-store.ts:44)), `removeComponent` ignores its
  `name` (`:57-63`), and the worker registers the entry **named after the org** with `version: 1` hardcoded
  ([`worker.ts:58-63`](../../../packages/server/src/domains/tenant/worker.ts:58)). The compiled pack defines its own catalog with no
  reference to `@noname/catalog` ([`bundler.ts:63-77`](../../../packages/server/src/domains/tenant/adapters/bundler.ts:63)).
- **Root cause:** LRC-4 — with no registration contract, the only extensibility is "edit the array" or "replace the one remote".
- **Impact now:** extensions are not independently versionable; merge order decides collisions, with a `console.warn` and one hardcoded
  exception ([`catalog-loader.ts:66-79`](../../../packages/client/src/catalog-loader.ts:66)).
- **Impact at 10×:** N tenants × M packs collide in one namespace with no ownership record; a pack rename becomes a data migration nobody
  wrote.
- **Fix:** `CatalogPack = { name, version, contractVersion, components, actions }` plus a single `mergePacks()` in `@noname/catalog` that
  rejects duplicate keys, records `source` per key, and is the only merge used by client, eval and bundler; change `manifest.private` to
  `packs[]` and store `contractVersion` beside each saved layout. Invariant: *a type name resolves to exactly one pack, and the owner is
  recorded.*
- **OSS precedent:** VS Code extensions — the whole registration is a declarative manifest (`contributes` + `engines.vscode` range); the
  host never imports the extension to learn what it adds, and two extensions cannot silently claim the same command id.
- **Effort / risk:** L / med (manifest format + loader + tenant API). **Depends on:** `CAT-03`.
- **Do not:** add an import-time `registerComponent()` in core — that is the static-global registration this audit is removing. The
  manifest must be data.

### `CAT-05` — Action props are recognised by name suffix, and the two action-permission tables do not intersect
- **Symptom:** a CTA whose action the session may not run still reaches the browser, and an action referenced through any prop other than
  `action` is invisible to eval too.
- **Evidence:** the projector inspects only `props.action`
  ([`filter-spec.ts:69-84`](../../../packages/server/src/domains/edge/filter-spec.ts:69)); the editor treats *any* `…Action` key as an
  action field by name ([`storefront-action-options.ts:38-40`](../../../packages/client/src/editor/lib/storefront-action-options.ts:38));
  components emit through their own key — `Hero` calls `emit(props.ctaAction)`
  ([`commerce.ts:149`](../../../packages/catalog/src/commerce.ts:149),
  [`components.tsx:50`](../../../packages/extensions/src/commerce/components.tsx:50)). Count: runtime `ACTION_PERMISSIONS` has 23 keys
  ([`auth/capabilities.ts:133-164`](../../../packages/auth/src/capabilities.ts:133)), catalogue `actionContracts` has 6
  ([`action-contracts.ts:24-61`](../../../packages/catalog/src/action-contracts.ts:24)), intersection **0** — so `checkout`,
  `cancelOrder`, `fulfillOrder`, `refundOrder` are never stripped, and eval's M2 scan also reads only `props.action`
  ([`eval/checks/actions.ts:40-42`](../../../packages/eval/src/checks/actions.ts:40)).
- **Root cause:** LRC-5 — a definition cannot declare "this prop is an action reference", so the name is the type and each consumer
  re-guesses the convention.
- **Impact now:** dead controls for under-privileged users (the server capability guard still refuses the call, so this is a UX and eval
  blind spot, not an escalation), plus two permission truths for one concept.
- **Impact at 10×:** every capability-backed action needs a manual `ACTION_PERMISSIONS` entry no test enforces, and any component naming
  its prop `onSubmit`/`target` is invisible to both checks.
- **Fix:** declare it — `ButtonBase: { …, actionProps: ["action"] }`, `Hero: { …, actionProps: ["ctaAction"] }` — and make the
  projector and eval iterate declared `actionProps` instead of a name pattern; derive `ACTION_PERMISSIONS` from `actionContracts` (or delete
  one). Invariant: *an action reference can only live in a prop the catalogue declares as one, and its permission comes from one table.*
- **OSS precedent:** Puck — a field's control is declared (`select` with `options`, `array` with `arrayFields`) and the editor derives the
  widget from the declaration, never from the key's name.
- **Effort / risk:** S / low. **Depends on:** `CAT-02`.
- **Do not:** add `ctaAction` to the `filterAction` special case. That is the sixth name switch (`CAT-07`) and it goes stale with the next
  component.

### `CAT-06` — Defaults have three authors and one reader, so `.default()` is documentation, not behaviour
- **Symptom:** a stored block that omits a defaulted prop renders `undefined`, because nothing applies the default at render time; the
  editor compensates with a second table of defaults.
- **Evidence:** defaults are declared in Zod ([`commerce.ts:31-88`](../../../packages/catalog/src/commerce.ts:31) — 47 of them in
  `OrdersAdmin` alone), repeated as editor seeds (**13** override entries, **43** prop keys; `ProductGrid.seedConfig = { minColumnWidthPx: 260, gap: 20 }` at [`editor-overrides.ts:45-50`](../../../packages/client/src/editor/lib/editor-overrides.ts:45) duplicates
  `.default(260)/.default(20)` at [`commerce.ts:157-158`](../../../packages/catalog/src/commerce.ts:157)), and in the catalogue's own seed
  copy ([`login-form-labels.ts:73-133`](../../../packages/catalog/src/login-form-labels.ts:73) re-states every key of the schema at `:8-63`
  as literal copy). Count: **1 of 63** components parses its props at render (`rg "\.props\.parse\(" packages` → one production hit,
  [`orders-admin.tsx:102`](../../../packages/extensions/src/commerce/orders-admin.tsx:102)); the other 62 receive raw spec props.
- **Root cause:** LRC-1 — unable to hand a type to the renderer, the schema cannot hand it parsed defaults either, so the editor invents
  its own path (`defaultsFromZodShape`).
- **Impact now:** drift between the two default sets is undetectable; editor seeds are the real defaults for new blocks, schema defaults for
  parsed props, which is why `OrdersAdmin` is the only well-behaved component.
- **Impact at 10×:** every new component re-decides where its defaults live; a copied layout loses them.
- **Fix:** one `parseProps(type, props)` used by the write gate (`CAT-01`), the editor's new-block seeding (delete `defaultsFromZodShape`
  and `seedConfig`) and a shared renderer wrapper so every block receives parsed props; derive `DEFAULT_LOGIN_FORM_VIEWS` from
  `loginViewFieldsSchema.parse({})` with defaults on the schema. Invariant: *a default exists in the schema or it does not exist.*
- **OSS precedent:** Puck — `defaultProps` lives on the component config and is the single source the editor seeds from and the runtime
  receives.
- **Effort / risk:** M / med (the renderer wrapper touches every block). **Depends on:** `CAT-02`.
- **Do not:** add `.default()` to more props and call it fixed — without a parse at the boundary, nothing changes at runtime.

### `CAT-07` — Thirteen branches test component names outside the catalogue, which is the data-driven design failing silently
- **Symptom:** adding or renaming a block requires finding every place that knows its name; missing one yields a behaviour difference, not
  an error.
- **Evidence (13 sites, 8 files):** `AdminShell` nav filtering
  ([`filter-spec.ts:139`](../../../packages/server/src/domains/edge/filter-spec.ts:139)) and a `props.links` case for `AdminHome` (`:150`);
  `TextBase` rename shim
  ([`normalize-layout-spec.ts:13`](../../../packages/server/src/domains/documents/services/normalize-layout-spec.ts:13));
  `MountAction`/`StackBase`/`AdminShell` chrome walk ([`admin-layout.ts:3,10,17`](../../../packages/client/src/platform/admin-layout.ts:3));
  `GridBase` drag axis ×3 ([`drop-utils.ts:66,117,227`](../../../packages/client/src/editor/components/canvas/drop-utils.ts:66));
  `VisualEditorShell` label lookup
  ([`use-editor-shell-labels.ts:18`](../../../packages/client/src/editor/hooks/use-editor-shell-labels.ts:18)); `Pagination` precedence
  ([`catalog-loader.ts:72`](../../../packages/client/src/catalog-loader.ts:72)); `LoginForm`/`AuthLayout` branding keys
  ([`login-branding.ts:61-65`](../../../packages/documents/src/login-branding.ts:61)); non-draggable `MountAction`/`LoginForm`/`AuthLayout`
  ([`editor-overrides.ts:4-9`](../../../packages/client/src/editor/lib/editor-overrides.ts:4)).
- **Root cause:** LRC-5 — the definition exposes `slots` and nothing else, so consumers cannot ask "is this chrome / a container / does it
  own nav props?" and branch on the answer.
- **Impact now:** the `slots` capability already proves the pattern works
  ([`catalog-slots.ts:5-6`](../../../packages/client/src/editor/lib/catalog-slots.ts:5) asks `slots.length > 0`); every other capability was
  left as a name test.
- **Impact at 10×:** each new block is a search-and-replace across 4 packages; a missed site degrades silently (the block is simply not
  filtered, draggable or branded).
- **Fix:** add declared capabilities — `capabilities: { container?, chrome?: "shell"|"panel", navProps?: string[], actionProps?: string[], nonDraggable?, editorLabel?, preferredParentType? }` — and replace all 13 sites with a definition lookup;
  `nonDraggable`/`editorLabel`/`preferredParentType` delete `admin-palette-excluded.ts` and most of `editor-overrides.ts`. Invariant: *a
  consumer reads the definition instead of matching the name.*
- **OSS precedent:** json-render, this repo's own engine — a catalog entry declares `slots` and consumers branch on the declared
  capability. The catalogue already does this correctly once.
- **Effort / risk:** M / low. **Depends on:** `CAT-02`.
- **Do not:** move the name lists into a new `constants.ts`. Centralising a name test preserves the mechanism.

### `CAT-08` — The component catalogue has no structural tests; the two that exist check something else
- **Symptom:** nothing fails when a schema loses its renderer, a renderer exists without a schema, a default is duplicated, or a documented
  prop is renamed.
- **Evidence:** `layout-catalogue.test.ts` — despite its name — tests only **layout-defaults** (5 assertions: route coverage, shellRef
  resolution, surface sets; [`layout-catalogue.test.ts:6-40`](../../../packages/client/src/layout-catalogue.test.ts:6)). The only test *in*
  the catalogue asserts permission classification
  ([`capabilities.completeness.test.ts:20-47`](../../../packages/catalog/src/capabilities.completeness.test.ts:20)) — genuinely good, keep
  it. Nothing asserts schema↔renderer parity: `EditorSaveBar` is registered with no schema
  ([`editor/registry.ts:33`](../../../packages/client/src/editor/registry.ts:33)) and no test notices. The RFC's own acceptance row —
  "every element `type` is registered; `normalizeLayoutSpec` is a no-op"
  ([`LAYOUT-CATALOGUE-RFC.md:766`](../../../docs/2026-11-16/LAYOUT-CATALOGUE-RFC.md:766), restated at `:636`) — has **no** corresponding
  test (`rg "catalogHasType" packages` → 1 hit, the eval check); `catalogComponentTypes()` has **0** callers.
- **Root cause:** LRC-2 — because the schema is on no runtime path (`CAT-01`), there is nowhere a structural test would fail; tests are
  per feature, and per-feature tests cannot see a missing pairing.
- **Impact now:** the package's promises (one definition, every block renderable, defaults apply) are unverified; `EditorSaveBar` has been
  dead-but-registered across two prior audits.
- **Impact at 10×:** the registry chain (`CAT-04`) is 5-7 files per block; without parity assertions the chain is guaranteed incomplete
  somewhere.
- **Fix / enforcement:** §5 — eleven assertions, driven by `catalogComponentTypes()` so the enumeration cannot be forgotten.
- **OSS precedent:** Storybook `argTypes` — the declaration is the test input: controls, docs and the test runner all fail when declared
  args drift from the component.
- **Effort / risk:** S / low. **Depends on:** `CAT-03` for the vocabulary assertion to be satisfiable.
- **Do not:** add a test that imports each renderer and compares `Object.keys(props)` at runtime — the comparison must be type-level
  (`satisfies`) or schema-level, or it cannot fail.

### `CAT-09` — A dead 134-line catalogue still claims canonical status, and the docs describe a model that does not exist
- **Symptom:** two files that look canonical are unreachable, already drifted from the live schemas, and are still cited as "the catalog".
- **Evidence:** `client/src/catalog.ts` (56 lines, its own `defineCatalog` with `Hero`/`ProductCard` and separate
  `addToCart`/`checkout`/`navigate` schemas, [`catalog.ts:31-55`](../../../packages/client/src/catalog.ts:31)) and `component-schemas.ts`
  (78 lines, [`component-schemas.ts:4-72`](../../../packages/client/src/component-schemas.ts:4)) have **0** importers: `rg 'from "\./catalog"' packages/client` → 1 hit, `platform/registry.ts:6`, which resolves to `platform/catalog.ts`. The dead copy has drifted —
  `Hero.ctaLabel` vs live `ctaText`; `ProductCard` lacks `addToCart/adding/addedToCart/addFailed/productId/currency` that the live schema
  requires — and docs still point at it as the merge point
  ([`COMPONENT_CATALOG_REQUIREMENTS.md:883`](../../../docs/2026-08-22/COMPONENT_CATALOG_REQUIREMENTS.md:883)).
- **Evidence (doc drift):** `props-contract.md` lists Text's props as `value`
  ([`props-contract.md:113-118`](../../../skills/spec-driven-ui/props-contract.md:113)) while the schema uses `content`
  ([`core.ts:40`](../../../packages/catalog/src/core.ts:40)); `parseCatalogPropsSchema` still supports the removed `config`/`labels` split
  ([`schema-introspect.ts:142-156`](../../../packages/client/src/editor/lib/schema-introspect.ts:142)) that `props-contract.md:3` says was
  removed.
- **Root cause:** LRC-4 — with no enumerable catalogue artefact, a second "catalogue" cannot be detected as unregistered, and a stale doc
  cannot be checked against the registry.
- **Impact now:** a developer gets two contradictory answers about Hero's props, and the skill file is wrong for the most-used primitive.
- **Impact at 10×:** onboarding cost and wrong-first-change; the dead module is a template for the next duplicate.
- **Fix:** delete both files (nothing imports them), delete `parseCatalogPropsSchema`'s split branch, and correct `props-contract.md` from
  the schema (or assert it, §5 test 11); add `dependency-cruiser`'s `orphan` rule so a reintroduced duplicate fails CI.
- **OSS precedent:** dependency-cruiser — its `no-orphans` rule fails a build on an unreferenced module, which is the missing invariant:
  *an unreachable definition may not stay in the tree.*
- **Effort / risk:** S / low. **Depends on:** none.
- **Do not:** "fix" the dead file to match the live schema — that creates a maintainer for a copy nobody can reach.

## 4. What is already right (protect it)

- **React-free and node-safe by dependency and by code.** `zod` + `@noname/shared` only; `@noname/auth` is a devDependency used solely by
  the completeness test. This split is what makes eval and server consumption possible — do not let a `component: React.FC` field into the
  definition to solve `CAT-02`.
- **`capabilities.completeness.test.ts` is the model to imitate:** it fails on both an unclassified component and a stale classification
  ([`capabilities.completeness.test.ts:20-32`](../../../packages/catalog/src/capabilities.completeness.test.ts:20)). Two-sided completeness
  is the shape `CAT-08`'s tests should copy.
- **`ActionContract` carries capability + extension + permission + audience in one place and is checked end-to-end** against the live
  capability registry ([`action-contracts.ts:12-22`](../../../packages/catalog/src/action-contracts.ts:12),
  [`eval/checks/actions.ts:133-147`](../../../packages/eval/src/checks/actions.ts:133)). It is the only cross-layer contract check in the
  repo; `CAT-05` asks for the same for component actions, not its removal.
- **Shims keep one import path** (`client/src/{core,admin,editor}/catalog-schemas.ts`,
  [`extensions/commerce/catalog-schemas.ts:1`](../../../packages/extensions/src/commerce/catalog-schemas.ts:1)). The 2026-11-07 migration
  got the wiring right; the leftover is `CAT-09`'s second copy.
- **`meta.seed.catalogueVersion` + canonical hash already version a materialized page composition**
  ([`layout-defaults.ts:59-72`](../../../packages/server/src/domains/documents/services/layout-defaults.ts:59)). `CAT-01` should copy this
  pattern for element props rather than invent one.
- **`@noname/contracts` proves the team's own preferred solution:** one Zod schema, `z.infer`, both runtimes import it
  ([`contracts/src/edge.ts:1-16`](../../../packages/contracts/src/edge.ts:1)). The argument for `CAT-02` is already accepted practice one
  package over.

## 5. Enforcement (make it stay fixed)

Extend [`packages/client/src/layout-catalogue.test.ts`](../../../packages/client/src/layout-catalogue.test.ts:1) — it already imports
`LAYOUT_CATALOGUE`/`layoutEntry` and runs in the client package, which depends on both `@noname/catalog` and `@noname/layout-defaults`. Add
imports of `catalogComponentSchemas`, `catalogHasType`, `catalogHasAction` and the four registry component maps.

1. **`it("every layout catalogue element type is a declared catalog component")`** — walk `entry.spec.elements`, assert
   `catalogHasType(el.type)`. Passes today, fails the moment a spec uses a vocabulary the catalogue does not own (the `CAT-03` trap).
2. **`it("the client vocabulary equals the catalog vocabulary")`** — set-equality of `Object.keys(mergedClientSchemas)` and `catalogComponentTypes()` over `{...shadcnComponentDefinitions, ...core, ...commerce, ...admin, ...editor}`. Catches the 36 missing shadcn types (`CAT-03`).
3. **`it("every catalog component is registered in exactly one registry")`** — set-equality of `catalogComponentTypes()` against the union
   of the four registry maps, with an explicit `HOST_ONLY = []` allowlist. Fails today on `EditorSaveBar` (`CAT-08`).
4. **`it("every catalog component's props type is derived from its schema")`** —
   `expectTypeOf<CatalogProps<"X">>().toEqualTypeOf<Parameters<typeof X>[0]["props"]>()` per key, using vitest type tests. Fails today for
   all 22 restated components (`CAT-02`).
5. **`it("every seeded layout element satisfies its schema")`** — for every catalogue element,
   `catalogComponentSchemas[type].props.safeParse(el.props).success`, and the parse output must deep-equal the input (a difference means the
   spec relies on a default). This is the check the RFC promised at `:766`.
6. **`it("defaults are declared only in the schema")`** — for every `EDITOR_COMPONENT_OVERRIDES[t].seedConfig` key, the schema must
   declare it with `.default()` and the seed must equal the default. Fails today on `ProductGrid.seedConfig` (`CAT-06`).
7. **`it("every action-capable prop is declared by its component")`** — collect shape keys where `isActionFieldKey(key)`; assert the set
   equals an exported `actionProps` list, and assert every value under a declared `actionProps` key in every catalogue spec passes
   `catalogHasAction` (`CAT-05`; fails today on `Hero.ctaAction` if it names an undeclared action).
8. **`it("a renamed prop is migrated")`** — assert `normalizeLayoutSpec` is a no-op on every catalogue spec (RFC `:636`), then one
   fixture: a spec carrying `props.text` is converted only by `migrateSpec(spec, 1)` (`CAT-01`).
9. **`it("every admin component is excluded from the storefront palette")`** — set-equality of `adminComponentSchemas` keys against
   `ADMIN_PALETTE_EXCLUDED_TYPES ∪ ALLOWED_IN_PALETTE` (`[]`). Fails today for the 10 unlisted panels (`CAT-04`).
10. **`it("no unreferenced catalogue module")`** — assert the legacy pair is gone, and gate CI with `dependency-cruiser --validate` so it
    cannot return (`CAT-09`).
11. **`it("the documented primitive props match the schemas")`** — parse the props table in
    `skills/spec-driven-ui/props-contract.md:111-118` and compare to `TextBase`/`ButtonBase`/`ImageBase`/`GridBase`/`StackBase` keys. Fails
    today: the doc says `value`, the schema says `content` (`CAT-09`).

Run it from the client package's `pnpm test` (`@noname/layout-defaults` is already a devDependency; `@noname/catalog` is already a
dependency), so the assertions live in the one file the reader already opens.

## 6. Not verified

- **Renderer behaviour on an unknown/malformed element** (throw vs blank vs drop) — not exercised; `static-only`. Check: a browser run of
  a published spec with `type: "NotAComponent"`.
- **Whether `defineRegistry` rejects a renderer key absent from its catalog at runtime.** `EditorSaveBar` compiles
  ([`editor/registry.ts:33`](../../../packages/client/src/editor/registry.ts:33)), which suggests it does not, but that is inference. Check:
  `pnpm --filter @noname/client typecheck` plus a `defineRegistry` call with an extra key.
- **Zod's treatment of unknown keys** (`strip` vs `strict`) — the comment at `index.ts:92-94` claims stripping, but the code discards
  `parse().data`, so only the discard is verified. Check: `catalogComponentSchemas.ButtonBase.props.parse({ label: "x", nope: 1 })`.
- **That a missing default surfaces as `undefined` in each of the 62 unparsed components** — proven for the type boundary and read for
  `Hero`/`OrdersAdmin`, not for the rest; `static-only`. Check: render `CartDrawer` from a spec without `currency` and inspect formatting.
- **The count of props the editor cannot edit** — 17 top-level `object|array|record` props, counted per schema file by `rg -c "^ {6}[a-zA-Z]\w*: z\.(object|array|record)\("`; this misses spread-in bundles (`...productListingFields`) and would need a Zod walk to be exact.
- **Whether any *published* tenant layout currently uses a shadcn type** (the `CAT-03` symptom) — I verified the editor can create one and
  that catalogue and eval disagree, not that one exists. Check: `rg '"type": "(Card|Stack|Grid|Input)"'` over stored layout specs.
- **Test suite not executed.** No `pnpm test`/`typecheck` was run (analysis only); every claim is from reading, with reproduction commands
  inline.
