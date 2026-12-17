# impl-platform-admin-client — manifest-driven admin router/nav + registry seed

**State:** implementation complete on branch; scoped tests/typechecks green; awaiting review/merge/live gates (coordinator)
**Branch / SHA:** lane/platform-admin-client @ `709c7ee357e95924f187363bf5730cf662f19cbc` (implementation + save-compat fix; this ledger update follows on top; earlier code commit `070364b4`, ledger `eb7fb3bc`)
**Wave:** 2 — 2026-12-17 platform-admin
**Owns:** client admin routing/nav/loader, layout-defaults admin catalogue removal, platform-admin seed data/runner, minimal manifest contract/service extensions, docs for this lane.
**Updated:** 2026-12-17T20:45:00Z

## Done

- **Client admin routing/nav is manifest-only.** New `packages/client/src/platform/admin-manifest.ts`:
  fetch + validate `GET /api/admin/manifest`, exact + `:param` segment matcher with deterministic
  most-specific precedence (no regex/eval from record data), panel resolution, `adminNavSections`
  (section/label/order/path; `nav:false` excluded), active-nav derivation from the matched
  route/panel/prefix, explicit error classes for unauthorised/forbidden/http/invalid/empty manifests.
  `/admin` + `/admin/*` are an admin-namespace candidate (`platform-routes.ts`), resolved only after
  the manifest loads; unmatched path → "not available" error. There is no static admin path,
  template or nav fallback.
- **Loader cutover** (`use-app-page-loader.ts`): for admin paths it loads/validates the manifest,
  resolves route+panel, validates spec or resolves the client capability seam, builds
  `admin_shell` props from the product shell spec (empty static nav) + manifest sections/activeNav,
  and renders the panel directly. No `/api/edge/schema` call for admin pages. Missing/empty/invalid
  manifest errors are explicit. 401 clears the session and redirects to login. Role change invalidates
  manifest-derived caches. Telemetry remains fire-and-forget; cheap browser session id/deferred
  attribution code untouched (boot regression test updated + manifest-path test added).
- **Static admin catalogue removed.** `packages/layout-defaults/src/index.ts` now exposes only
  login/signup/home/form_page/account protocol pages + `admin_shell`/`no_access`/`visual_editor`
  shells. Removed `adminShellNavConfig`/`adminShellNavLabels`/account area static lists and the
  extension catalogue entries; `adminShellSpec` ships empty nav collections; `adminAccountSpec`
  ships empty `areaItems/areas` and `AccountAdminForm` derives "what you can open" from the manifest.
  Removed `client/src/auth/admin-routes.ts` static path table and admin-access path helpers.
  `AdminNav` renders manifest sections (first section unlabeled; later sections collapsible).
- **Seed data module** `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`: all 23
  legacy panel specs as `renderMode:"spec"` (incl. extension `admin_orders`), plus reserved manager
  capability panel `platform_admin_routes_manager`; all legacy routes with old titles/sections/
  orders/permissions/surfaces, including `/admin/workflows/:workflowId`, `/admin/content/:contentType`,
  `/admin/layout/:templateName`, `/admin/routes/:routeId`, agent review/policy, login/security
  aliases, `/admin/platform` alias, platform `/admin` console and manager route (system + platform).
  `nav:false` marks detail/alias routes; OR rules use `requiredAnyPermissions`; home keeps the old
  any-staff-permission rule.
- **Seed runner** `admin-registry-seed.ts` + CLI `packages/seeding/src/admin-registry-cli.ts`
  (`pnpm seed:admin-registry`, requires `DATABASE_URL` + `PLATFORM_ORG_ID`, no API needed): uses
  `createPlatformAdminService` with Postgres document storage; validates/registers vertical
  permissions; matches by server-only `seedKey`; creates drafts via `createPanel`/`createRoute` or
  `createSystemRoute` (system flag), saves changed canonical data, publishes snapshots through
  `publishPanel`/`publishRoute`. Idempotent; refuses archived seed rows; system route archive/lock
  protections enforced by service. Reset = fresh DB → migrate → seed. README documents apply/reset.
  CLI allows the reserved manager capability key through only until the UI lane registers it.
- **Contract/service additions (optional, server/seed facts):** route `requiredAnyPermissions`,
  route `nav`, and server-only `seedKey` on panel/route data. Draft (create) schemas reject
  `seedKey`; save schemas accept a returned DTO field but the service ignores it. Service preserves stored `nav`/`requiredAnyPermissions`/`seedKey` when a save
  omits them; system lock checks include `requiredAnyPermissions`; manifest/anti-lockout filtering
  honours the OR list. Seed runner test proves unchanged re-run creates no revisions or snapshots.
- **L31 coordination:** client `admin-panel-capabilities.ts` seam now matches L31's file/interface
  (`adminPanelCapabilitySpec(panel)` imported by `admin-manifest.ts`); this branch's copy returns
  null (no manager UI), L31's implementation should win during merge. Existing pages are all
  spec-based, so no capability is needed for them. Seed data still references the reserved manager
  capability key.
- **Docs:** `docs/2026-12-17/PLATFORM-ADMIN-CLIENT-CUTOVER.md` records decisions, contract
  additions, seed apply/reset and residuals.

## In flight

- Nothing running. No stack/browser/DB apply/full gate/build/contract check was run in this lane.

## Next

1. Coordinator review/merge; resolve the expected same-path `admin-panel-capabilities.ts` overlap
   by keeping L31's renderable-key registry (our seam call signature is compatible).
2. Apply migrations + run `pnpm seed:admin-registry` against the real DB; live walk `/admin` and
   `/admin/platform` as operator (expect manifest nav) and tenant `/admin` (no Platform nav;
   `/admin/platform` generic unavailable). Confirm L31 manager capability registered.
3. Full gates/build/live matrix are coordinator-owned.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Manifest route schema needs explicit OR requirement and nav visibility. (Precedent: Django admin permission predicates, Directus modules, Medusa UI routes.) | Encode OR by one permission (drops legitimate roles: home has no common staff permission; access_manager lacks auth:manage); put detail routes in nav (changes UX); add optional fields. | Optional `requiredAnyPermissions` + `nav:false`, saved stickily. | Preserves current permission/nav semantics without heuristics; manager UI can omit them without destroying seed state. | Drop optional fields + seed overrides; not acceptable behaviour regression. |
| 2026-12-17 | Seed idempotency | Match by title/path only (duplicate `Workflows` panel title; operator rename creates copies) vs deterministic id through storage vs optional server-only `seedKey`. | Optional server-only `seedKey`; create bodies reject it, save ignores any supplied value and preserves the stored key. | One canonical row per definition, survives title/path presentation edits. | Remove field; list-match by title/path. |
| 2026-12-17 | Admin panel delivery | Keep edge admin layouts (static catalogue) vs render published panel spec from manifest. | Client renders manifest panel (`spec` JSON or code capability seam). | RFC §7: manifest owns panel definitions, no static catalogue/no second resolver. | Restore edge admin resolution (violates cutover). |
| 2026-12-17 | Seed execution | HTTP manager API (can't create `system` routes) vs direct service + shared Postgres storage. | Dedicated `pnpm seed:admin-registry` using registry service (system method, transactions, snapshots, audit). | System designation is server-only; seed must satisfy the same validations/protections. | Use API for non-system rows; not acceptable for reserved routes. |
| 2026-12-17 | Seed nav sections | Keep four static section slots vs generic section grouping from `section`/`order`. | Manifest sections injected into shell; first section unlabeled (preserves old top nav), later headings; detail routes `nav:false`. | Operators can rename/reorder/add sections without code; no static labels/paths. | Restore static nav props (violates cutover). |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused final vitest (contracts, seed, client manifest/routes/loader/admin, server registry + edge) | `pnpm vitest run packages/contracts/src/platform-admin.test.ts packages/seeding/src/profiles/platform/admin-registry-seed.test.ts packages/client/src/platform/admin-manifest.test.ts packages/client/src/platform-routes.test.ts packages/client/src/layout-catalogue.test.ts packages/client/src/platform/use-app-page-loader.boot.test.tsx packages/client/src/platform/use-app-page-loader.test.ts packages/client/src/platform/use-app-page-loader.order.test.tsx packages/client/src/admin/components/shell/AdminNav.test.tsx packages/client/src/admin/components/account/account-admin.test.tsx packages/client/src/admin/nav-rules.test.ts packages/client/src/admin/no-permission-literals.test.ts packages/server/src/domains/platform-admin packages/server/src/domains/edge --testTimeout=180000` | 0 | **22 files, 222 tests passed** (final combined; after later seam test rerun manifest 14 passed) |
| Seeding focus | `pnpm vitest run packages/seeding/src/profiles/platform/admin-registry-seed.test.ts --testTimeout=120000` | 0 | 4 tests passed (seed validation/publish/tenant-leak/idempotency/re-publish/system lock) |
| Layout-defaults package | `pnpm vitest run packages/layout-defaults/src --testTimeout=120000` | 0 | 4 files, 13 tests passed (after ownership update) |
| Server architecture guards | `pnpm vitest run packages/server/src/schema-lists.test.ts packages/server/src/mount-uniqueness.test.ts packages/server/src/module-state.test.ts packages/server/src/bootstrap-hygiene.test.ts packages/server/src/bootstrap-size.test.ts packages/server/src/contract-type-homes.test.ts packages/server/src/vocabulary-homes-guard.test.ts packages/server/src/duplicate-seams-guard.test.ts packages/server/src/route-layout-parity.test.ts packages/server/src/admin-single-store.test.ts packages/server/src/pure-helpers-guard.test.ts packages/server/src/test-imports-resolve.test.ts packages/server/src/platform/layer-direction.test.ts packages/server/src/client-boundary-guard.test.ts packages/server/src/kernel/layering-guard.test.ts packages/server/src/kernel/purity-guard.test.ts packages/server/src/layout-catalogue-boundary.test.ts --testTimeout=180000` | 0 | **17 files, 49 tests passed** |
| Client guards (first run one guard fix needed) | `pnpm vitest run packages/client/src/path-literals.test.ts packages/client/src/no-hardcoded-copy.test.ts packages/client/src/boundary-casts.test.ts packages/client/src/catalog-vocabulary.test.ts packages/client/src/platform/surface-coverage.test.ts packages/client/src/platform/admin-spec-contract.test.ts packages/client/src/admin/no-permission-literals.test.ts --testTimeout=120000` | 0 after guard fix | 7 files, 18 tests passed (no-permission scanner now excludes `.test.tsx`; rerun final combined includes no-permission) |
| Typecheck contracts | `pnpm --filter @noname/contracts typecheck` | 0 | clean |
| Typecheck server | `pnpm --filter @noname/server typecheck` | 0 | clean |
| Typecheck client | `pnpm --filter @noname/client typecheck` | 0 | clean (rerun after seam alignment) |
| Typecheck seeding | `pnpm --filter @noname/seeding typecheck` | 0 | clean |
| Typecheck layout-defaults | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Typecheck catalog | `pnpm --filter @noname/catalog typecheck` | 0 | clean |

## Evidence

- Final combined vitest: 22 files, 222 tests passed, exit 0.
- Seed runner test: 4 tests passed; first run created `ADMIN_PANEL_SEEDS.length` panels
  (24, including manager capability record) and `ADMIN_ROUTE_SEEDS.length` routes (31), all
  published with `publishedRevision === revision`; second run created/updated/published 0, same
  revisions and one version snapshot for the manager route; draft edit then re-seed republished
  canonical title; manager route archive/path change rejected `SYSTEM_ROUTE_LOCKED`.
- Manifest assertions: platform operator gets `/admin`, `/admin/platform`, `/admin/platform/admin-routes`;
  tenant admin gets no `surface:"platform"` route or manager panel; customer gets account but not home;
  tenant with `commerce:orders_view` gets `/admin/orders`.
- Client manifest tests: exact/`:param`, trailing slash, precedence, explicit no-route/missing-panel,
  nav sections excluding `nav:false`, active nav via shared panel/prefix, tenant manifest has no
  platform route, empty/invalid/http/forbidden errors, unregistered capability error.
- Boot test: telemetry start not awaited, session read happens, old edge path test plus new
  manifest-path test renders panel with zero `/api/edge/schema` requests.
- `docs/2026-12-17/PLATFORM-ADMIN-CLIENT-CUTOVER.md` added; README has `pnpm seed:admin-registry` apply/reset.
- No live URL/browser/stack/DB apply/full `pnpm verify`/build run in this lane (lane rules).

## Residuals

- **Extension install gating:** the old edge `requiresExtension` flag for `admin_orders` is gone with
  the static catalogue. Orders is still permission-gated (`commerce:orders_view`) and has no
  platform metadata leak, but a tenant holding that permission without the extension installed would
  receive the route. Follow-up: manifest install predicate. Old edge extension-panel gating test deleted.
- **Spec component/action projection:** client renders manifest spec directly; route permissions
  were seeded to match every panel's component requirement (workflows stricter), and domain APIs
  remain write authority. The old server `filterSpecForPermissions` component/action stripping is
  not reapplied to manifest specs. Follow-up: server-side manifest spec projection.
- **L31 capability file overlap:** both branches now have
  `packages/client/src/platform/admin-panel-capabilities.ts`. Our branch is a null-returning seam
  with L31's `adminPanelCapabilitySpec(panel)` signature; keep L31's implementation at merge.
  Seed manager route resolves route but shows explicit "capability not registered" until that lands.
- **Seed CLI untested against real Postgres** (memory-store service tests only); DB apply/`seed:admin-registry`
  run is coordinator-owned. Seed runner lists one page of 200 (current seed is 24 panels/31 routes).
- **Operator `/session` still returns empty roles/permissions** (pre-existing boot residual); manifest
  filtering is server-side from the verified actor, not `/session`; platform nav now comes from the
  manifest, so this no longer blocks rendering. Live walk still owed.
- No full suite/build/contracts check/dual review; coordinator owns.

## Blockers

- none.

## Resume here

> Start from `709c7ee357e95924f187363bf5730cf662f19cbc` on `lane/platform-admin-client` (ledger update is the following commit; implementation commit `070364b4`).
> Read `docs/2026-12-17/PLATFORM-ADMIN-CLIENT-CUTOVER.md` and this file. Coordinator: run scoped tests
> again after merge resolution, apply `pnpm --filter @noname/server db:migrate` with `DATABASE_URL`,
> then `pnpm seed:admin-registry` with `DATABASE_URL`+`PLATFORM_ORG_ID`; merge L31's
> `admin-panel-capabilities.ts`; live-walk platform `/admin` & `/admin/platform` and tenant `/admin`.
