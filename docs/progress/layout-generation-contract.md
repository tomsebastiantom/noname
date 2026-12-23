# layout-generation-contract — json-render layout generation contract

**State:** built; all gates green; committed to `main` and pushed
**Branch / SHA:** `main` @ `2df13eb9` (layout-generation contract; pushed; route-preview workstream is `e8774348`)
**Wave:** follow-up to 2026-12-22 route preview / 2026-12-19 agent runtime
**Owns:** layout prompt/validation/fallback/visible failure, affected tests and eval corpus, this ledger
**Updated:** 2026-12-23T10:34:00-05:00

## Root cause

The layout contract had three unjoined declarations. The AI `layout` target still asked for a pre-json-render
React-like tree (`{type, props, children}`, lower-case `container`/`heading`/`text` names), the write validator
returned `{ok:true}` whenever `elements` was missing, and the renderer/client required `{root, elements}`. A generated
tree therefore passed generation, apply, publish and route creation, then rendered as an empty page. The tool's
`extractLayoutSpec` fallback invented the same tree when the model answered nothing, and the tests/eval fixtures
codified `{}` as a valid spec. The client also handed any returned object to the renderer without a shape check, so
the failure was silent. The concurrent route-preview change had already made `validateLayoutSpec` require
`root`/`elements` and manually repaired the two live pages; this change finishes the root cause so the generator can
no longer emit that shape and every gate gives the agent actionable reasons.

## Done

- **Schema/catalogue-derived layout prompt** — `packages/server/src/domains/ai-generation/prompts/layout-system.ts`:
  `layoutSpecSchema.shape` supplies the required keys; `catalogSchemasFor(storefrontCatalogSchemaGroups(ext))`
  supplies the exact storefront component vocabulary; each component's prop names, `*` required markers, types,
  nullability and enum values come from `z.toJSONSchema` of its real Zod schema. The dev response is a valid
  `{root, elements}` spec. Contradicts nothing: the old hand-written tree prompt is deleted.
- **Storefront surface is real, not the whole catalogue** — `@noname/catalog` exports
  `EXTENSION_CATALOG_SCHEMA_GROUPS` plus `storefrontCatalogSchemaGroups(extensions)` (renderer + core + enabled
  extension groups only; admin/editor groups never included). The tenant extension test guards the mapping
  against `KNOWN_EXTENSION_NAMES`.
- **Tenant extensions reach the generator** — `generateLayoutDraft` resolves the run tenant's enabled extensions
  through `AgentToolDeps.enabledExtensions` (wired in `bootstrap.ts`), passes the tenant prompt to
  `AIPipeline.generateDraft`, and uses the same allowed component types in the surface allowlist. A lookup failure
  is reported via `noteSwallowed` and degrades to the base storefront instead of inventing extensions.
- **Strict canonical validator** — `packages/layout-defaults/src/validate-spec.ts`: requires a non-empty `root`, an
  `elements` object, the root present in `elements`, every element an object/known catalogue type with valid static
  props, and every declared child id present in `elements`; accepts an optional `allowedComponentTypes` allowlist.
  `validateSpec` threads options through the existing generation/apply/create/update/publish gate.
- **Invalid fallback deleted** — `extractLayoutSpec` returns `{}` (which validation refuses, with a retry prompt)
  instead of fabricating a legacy tree.
- **Visible read-side failure** — `use-app-page-loader` parses `body.layout` through `layoutSpecSchema`, checks
  `root` is in `elements`, and throws a `hostShellLabels.invalidLayoutSpecError` carrying the issues. The page now
  shows an error banner instead of the shell + blank body.
- **Tests/fixtures updated to real specs** — layout validator tests (tree, root, child, allowlist); prompt tests
  (contract keys, catalogue types, prop enums/types, extensions, dev response); site-builder tree-shape refusal
  with problems returned; draft-capture extension prompt/allowlist; client invalid-layout boot test;
  `first-slice` eval layout fixture is `{root, elements}` and the suite version is `1.4.0` (fixture changed).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-23 | Source of the layout prompt | hand-maintained list; contract keys only; derivation from `layoutSpecSchema` + live catalogue | derived from schema + catalogue | the form target's precedent (`form-system.ts`): a prose copy rots; the old list was already the tree format. A rename or enabled extension changes the prompt automatically | remove the prompt module and restore the old target literal |
| 2026-12-23 | Surface vocabulary | full `catalogComponentTypes()`; renderer+core only; renderer+core+enabled extension groups | enabled storefront slice only | matches the registry the client boots for that tenant; admin/editor components cannot render on a storefront page | adjust `storefrontCatalogSchemaGroups` and the prompt test |
| 2026-12-23 | Validation scope | prompt only; write gate only; write gate + generator surface allowlist | strict shape/refs + optional allowlist, used by generation, apply and publish | the same class of defect (valid-looking but unrenderable) must fail before a reviewer sees it; the allowlist keeps disabled extension components out | drop the options parameter; keep full-catalogue shape checks |
| 2026-12-23 | Client check depth | no check; full `validateLayoutSpec`; shape/root check only | shape + root-in-elements | write gates own component/prop validity; a shape mismatch is what made the page blank, while a full client catalogue check would reject future/custom extension components before the registry can surface them | switch to `validateLayoutSpec` or remove the check |
| 2026-12-23 | Existing layouts | add a tree→spec converter; leave blank; regenerate with the fixed generator; keep the concurrent manual repair | keep the already-valid converted layouts; live-smoke the fixed generator | the concurrent route-preview fix already converted and republished both valid pages (0 invalid live layouts) preserving their copy; no converter code is introduced. The live smoke verified the new generator produces a valid page from `gpt-4o-mini` with commerce enabled | restore from the route-preview branch/commit and regenerate |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Workspace typecheck | `corepack pnpm -r typecheck` | 0 | clean |
| Contract gate | `corepack pnpm check:contracts` | 0 | routes 380, validated 279, unvalidated 77, baselines unchanged |
| Biome | `corepack pnpm check` | 0 | 2,773 files checked |
| Fixture agent eval | `corepack pnpm agent:eval` | 0 | `first-slice@1.4.0`, 13 passed / 0 failed / 0 error |
| Affected server domains | `corepack pnpm exec vitest run ...` | 0 | 150 files passed, 6 skipped; 1,102 tests passed, 28 skipped |
| Final full suite | `corepack pnpm test` | 0 | 1,041 files passed, 30 skipped (1,071); 7,187 tests passed, 131 skipped (7,318) |
| Final gate rerun | `corepack pnpm -r typecheck && corepack pnpm check:contracts && corepack pnpm check && corepack pnpm agent:eval` | 0 | typecheck clean; contracts 380 routes / 279 validated; 2,773 files biome clean; eval `first-slice@1.4.0` 13/0/0 |
| Production build | `corepack pnpm -r build` | 0 | all packages built; client has the pre-existing entrypoint-size warnings |

## Evidence

- Live DB audit with the strict validator (`audit-layouts.ts`): 6 layout documents total, **0 invalid**; both
  `community-pottery-studio` and `sycamore-yoga-landing` are published `{root, elements}` specs.
- DSH sidebar browser: `http://yogastore.localhost:5173/test` renders “Welcome to Our Community Pottery Studio”,
  classes, art gallery, “View Class Schedule” and contact details; screenshot showed the white box only before.
- Real-model smoke (`corepack pnpm exec tsx .dsh/scratch/live-layout-generate.ts`), `openai/gpt-4o-mini`, tenant
  commerce extension enabled: attempt 1 `valid:true`, tokens 5,214, root `landingPage`, element types
  `StackBase, TextBase, TextBase, Accordion, TextBase`. The original live app run that produced the tree used the
  same real provider (`openai/gpt-4o-mini`).
- The full suite’s first two runs exposed only test fixtures that had encoded the old shape (layout-room child id,
  empty layout fixtures) and one silent-catch ratchet entry from the Zod-introspection fallback; all were fixed in
  the change.

## Blockers

- None.

## Resume here

> Read this file and `docs/progress/route-preview.md`. Code work is complete, every gate is green, and the workstream
> is committed as `2df13eb9` and pushed to `origin/main`; the route-preview workstream is `e8774348`. No further code
> work is pending. The only remaining dirty files are another agent's active `docs/progress/lead.md` and
> `docs/2026-12-23/AI-NATIVE-EVALUATION.md`, intentionally left untouched. Do not add a tree→spec converter. Re-run
> `corepack pnpm agent:eval` and the strict layout audit after any further schema/prompt edit.
