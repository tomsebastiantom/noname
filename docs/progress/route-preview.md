# route-preview — Pages table preview + json-render layout repair

**State:** built; focused gates green; admin registry and two tenant layouts repaired in the current DB
**Branch / SHA:** `main` working tree on top of `0974e10f` (uncommitted)
**Owns:** `PageEntryAdmin`, routing/preview client data helpers, catalog label schema, layout-defaults labels/validation, progress
**Updated:** 2026-12-22T22:58:00-05:00

## Done

- **Spec-driven Preview action:** `previewColumnHeader`, `previewLabel`, `previewingLabel`, `previewHint`,
  `previewFailedMessage` are flat props on `PageEntryAdmin` (`pageEntryAdminLabels` → catalog schema → seeded
  `admin_routes` panel). A `Preview` button is on every route row and on the route editor header.
- **Preview behavior:** the click mints the whole signed preview session (`environment:"live"`, route locale)
  through the shared `data/preview-session.ts` transport, then opens `<path>?edit=true` in a new tab. The visual
  editor overlays the route's draft layout/content, which is the pre-publish preview.
- **Root cause of the white box:** the existing published `admin_routes` admin panel (platform org, document
  `3cd441f9-12db-5727-9a78-f54fa9df3cb5`) still carried the old label set; seeding is non-destructive, so the new
  label props were `undefined` and the renderer produced an empty white button. Republished the panel through
  the platform-admin service with the five missing props — **revision 4, published**; all five labels now present
  in the live panel props.
- **Spec shape validation (root cause of blank created pages):** `validateLayoutSpec` accepted any object without
  `elements` (`if (elements === undefined) return { ok: true }`), so AI-generated React-like trees (`type`/`children`,
  lowercase `container`, `heading`, `slider`, `ul`) were stored and published. It now requires a non-empty `root`
  naming an element and a non-array `elements` object, matching the client's `assertAdminPanelSpec` and the
  spec-driven-ui contract. Test added; it fails on the parent.
- **Existing data repaired:** converted and republished the two invalid live layouts, preserving their copy:
  `community-pottery-studio` and `sycamore-yoga-landing` (both now `root:"page"` + `elements`, shadcn/catalog
  components only — `Stack`/`Grid`/`Card`/`Heading`/`Text`/`Image`/`Button`). Both are revision 4, published.
  The `/test` route now renders its content in the browser.
- **Tests:** added `PageEntryAdmin.test.tsx` (2 tests: session + route locale then open; failure closes tab and
  shows the error), `preview-session.test.ts` (POST `/api/preview/sessions` contract route), `routePreviewHref`
  test, and validator-shape tests.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-22 | Preview entry | direct `?locale=` query; live-only link; signed preview session + `?edit=true` | mint preview session, open visual editor | locale is an already-signed axis (cookie is the context, not the URL); editor overlays draft layout/content; no new read-only draft renderer | remove the button/hook; helper stays |
| 2026-12-22 | Preview copy | hardcoded TSX; labels in component props | flat layout props, republished panel | spec-driven-ui: copy lives in layout props, not React | revert label props and republish |
| 2026-12-22 | Layout validation | allow missing `elements` (legacy); require root+element map | require root+element map | matches renderer/client contract; blocks empty pages at write and publish time | revert validator + test |
| 2026-12-22 | Repair existing layouts | leave them blank; delete; convert to catalog components | convert + publish both | preserves authored copy and makes them render under the real renderer; same content, catalog components | restore original specs from `.dsh/scratch/{pottery,sycamore}-spec.json` and republish |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused preview/client tests | `vitest run PageEntryAdmin.test.tsx routing-entries.test.ts preview-session.test.ts preview-context.test.ts` | 0 | 4 files, 25 tests |
| Validator / affected suites | `vitest run packages/layout-defaults packages/catalog/src packages/server/src/domains/documents/services packages/server/src/domains/agent/capabilities admin-registry-seed.test.ts` | 0 | 27 files, 171 tests |
| Typecheck | `pnpm --filter @noname/client --filter @noname/catalog --filter @noname/layout-defaults typecheck`; server/layout/catalog typecheck | 0 | clean |
| Biome | `biome check --write` on changed files | 0 | no errors |

## Evidence

- DB panel: `admin_panel.admin_routes`, platform org `404317833112059940`, status `published`, revision 4;
  props contain `previewLabel`, `previewColumnHeader`, `previewHint`, `previewingLabel`, `previewFailedMessage`.
- DB layouts: `community-pottery-studio` and `sycamore-yoga-landing` status `published`, revision 4,
  `root:"page"`, 14 / 23 elements; `invalid live layouts = 0` (SQL check over all live layouts).
- Live browser: `http://yogastore.localhost:5173/test` now renders the pottery page text (title, class list,
  art gallery, CTA, contact) — screenshot `shot-1797998223086.png`; before the repair the same URL rendered only
  the Sign in bar.
- Admin routes panel was not visually re-opened (no password entry in the browser); its live row props and the
  component tests are the evidence. Reload `/admin/routes` to see the labelled Preview button.

## Blockers

- None for the current environment.

## Resume here

> Reload `/admin/routes` (hard reload if the shell cached the manifest); the Preview column/button should now read
> "Preview". Click it on `/test` to open the visual editor with the route locale. For any other environment that
> has the old `admin_routes` panel, republish that platform-owned panel after this code lands (non-destructive seed
> does not overwrite it). If the two converted pages need their earlier inline styles, the original invalid specs
> are saved at `.dsh/scratch/pottery-spec.json` and `.dsh/scratch/sycamore-spec.json`.
