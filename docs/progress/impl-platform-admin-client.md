# impl-platform-admin-client — manifest-driven admin router/nav + registry seed

**State:** merged `main` (df331cb8, UI lane) into lane branch; conflicts resolved preserving both sides; focused tests/typechecks green; awaiting coordinator re-merge/live gates
**Branch / SHA:** lane/platform-admin-client @ `87029dd055e6dd5c7e9469bd3b06dec684cdbfcb` (merge commit; prior code `b91765c5`, `f48cae1c`, `2ff389d1`, `d9785c27`, `709c7ee3`, `070364b4`; this ledger update follows on top)
**Wave:** 2 — 2026-12-17 platform-admin
**Owns:** client admin routing/nav/loader, layout-defaults admin catalogue removal, platform-admin seed data/runner, minimal manifest contract/service extensions, docs for this lane.
**Updated:** 2026-12-17T21:20:00Z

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
  permissions; creates drafts via `createPanel`/`createRoute` or `createSystemRoute` (system flag)
  and publishes snapshots through `publishPanel`/`publishRoute`. **Non-destructive:** each seed
  record has a deterministic UUID (`adminSeedUuid(orgId, seedKey)`) and its seed key in the document
  `key` column (unique per org/type); a run creates missing records, **retries publication of a
  never-published draft** left when the separate create/publish transactions were interrupted, and
  leaves existing published seed records (operator renames/moves/reorders/drafts/publication
  state) untouched. No list/paging
  is used; the PK/unique key prevents concurrent duplicate inserts. Create collisions are
  re-read as the existing row and a lost publication race is re-read as the published row, so
  concurrent runs both complete idempotently. Seed identity is no longer in
  panel/route data, so DTOs/manifest/version payloads cannot leak it. Reset = fresh DB → migrate →
  seed. README documents apply/reset. CLI allows the reserved manager capability key through only
  until the UI lane registers it.
- **Contract/service additions (optional):** route `requiredAnyPermissions`, route `nav`,
  route `requiredExtension`. Route drafts/saves/data carry them; the service validates the
  extension name, preserves stored optional facts when a manager save omits them, and includes
  `requiredAnyPermissions`/`requiredExtension`/`nav` in the system-route lock. Manifest/anti-lockout
  filtering honours the OR list; anti-lockout counts only nav-visible routes. Server seed deps now
  take `extensionInstalls`; bootstrap passes the tenant extension-install service.
- **Review fixes:** manifest store has a request-generation guard (reset/logout and overlapping
  `fresh` loads make older completions stale and unable to emit ready/error; fresh loads do not join
  an older request). Server manifest projects every spec panel through
  `filterSpecForPermissions` (unauthorised components/actions removed, empty panels drop their
  route). Routes with `requiredExtension` are omitted unless the caller org has that extension
  installed. `nav` is locked on system routes. Loader clears cached panel/shell state on any
  manifest/route error so a moved/deleted URL cannot leave a stale panel under the error banner.
  The manifest also returns the caller's effective `permissions`; code-owned platform write
  controls in `PlatformTenantsAdmin`/`SchedulesAdmin` read it and hide create/backfill/invite/
  release/purge/schedule controls without `releases:platform_write` (the old `/session` projection
  omits platform grants).
- **Main merge (df331cb8, UI lane):** resolved the two expected conflicts:
  `admin-panel-capabilities.ts` takes the UI lane's finalized shared registry/resolver
  (`adminPanelCapabilitySpec(panel, access)`, contracts capability vocabulary, manager renderer
  and surface/permission guards); `platform-admin/service.ts` keeps both our manifest projection /
  requiredAny/nav/requiredExtension handling and the UI lane's capability surface compatibility
  checks (draft save/publish/reverse live-route validation and manifest mismatch error). Existing
  pages are all seeded as `spec`; only the manager capability is code-registered.
- **Docs:** `docs/2026-12-17/PLATFORM-ADMIN-CLIENT-CUTOVER.md` records decisions, contract
  additions, seed apply/reset and residuals.

## In flight

- Nothing running. No stack/browser/DB apply/full gate/build/contract check was run in this lane.

## Next

1. Coordinator re-merge the resolved branch into `main` after df331cb8.
2. Apply migrations + run `pnpm seed:admin-registry` against the real DB; live walk `/admin` and
   `/admin/platform` as operator (expect manifest nav) and tenant `/admin` (no Platform nav;
   `/admin/platform` generic unavailable). Confirm L31 manager capability registered.
3. Full gates/build/live matrix are coordinator-owned.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-17 | Manifest route schema needs explicit OR requirement and nav visibility. (Precedent: Django admin permission predicates, Directus modules, Medusa UI routes.) | Encode OR by one permission (drops legitimate roles: home has no common staff permission; access_manager lacks auth:manage); put detail routes in nav (changes UX); add optional fields. | Optional `requiredAnyPermissions` + `nav:false`, saved stickily. | Preserves current permission/nav semantics without heuristics; manager UI can omit them without destroying seed state. | Drop optional fields + seed overrides; not acceptable behaviour regression. |
| 2026-12-17 | Seed identity/idempotency | Match by title/path only (duplicate `Workflows` panel title; operator rename creates copies) vs seedKey in row data (leaks in DTO/manifest) vs deterministic document id + document key column. | Deterministic UUID from org+seed key and seed key in the internal document `key` column; seed runner looks records up by id. | Unique PK/key prevents concurrent duplicates; no list pagination; no seed identity in DTO/manifest/version data; existing rows are never overwritten. | Remove deterministic-id helper; fall back to existing list match (less robust). |
| 2026-12-17 | Seed re-run semantics | Compare canonical definition and restore it (overwrites operator edits) vs only create missing rows vs also retry never-published drafts. | Non-destructive: create missing records; publish a never-published seed draft left by an interrupted create/publish pair; leave published seed records untouched. | Manager renames/moves/reorders/drafts/publish state are operator data; a partial seed must be able to finish on rerun. | Add an explicit reset command if canonical refresh is ever needed. |
| 2026-12-17 | Manifest authority race | Clear handle only (late response still emits) vs generation token on every request. | Generation guard per request; stale completions reject `stale` without emitting; `fresh` starts a new generation. | Logout/login and role change can overlap; old authority's manifest must not overwrite the new session. | Remove generation checks (unsafe). |
| 2026-12-17 | Nav visibility under lock | Count hidden system routes as navigation vs lock nav/system and count only nav-visible. | System routes lock `nav`; anti-lockout counts only `nav !== false` routes. | Hidden route does not render a nav item, so it cannot preserve operator navigation; manager route cannot be hidden. | Revert lock/count change. |
| 2026-12-17 | Extension route visibility | Permission only (stale permission without install shows Orders) vs server manifest extension predicate. | Route-level `requiredExtension`; manifest checks injected extension-install provider, fail closed if absent. | Reintroduces the old requiresExtension gate at the server authority; tenant without commerce sees no Orders route/panel. | Remove field/provider check. |
| 2026-12-17 | Admin panel delivery | Keep edge admin layouts (static catalogue) vs render published panel spec from manifest. | Client renders manifest panel (`spec` JSON or code capability seam). | RFC §7: manifest owns panel definitions, no static catalogue/no second resolver. | Restore edge admin resolution (violates cutover). |
| 2026-12-17 | Seed execution | HTTP manager API (can't create `system` routes) vs direct service + shared Postgres storage. | Dedicated `pnpm seed:admin-registry` using registry service (system method, transactions, snapshots, audit). | System designation is server-only; seed must satisfy the same validations/protections. | Use API for non-system rows; not acceptable for reserved routes. |
| 2026-12-17 | Seed nav sections | Keep four static section slots vs generic section grouping from `section`/`order`. | Manifest sections injected into shell; first section unlabeled (preserves old top nav), later headings; detail routes `nav:false`. | Operators can rename/reorder/add sections without code; no static labels/paths. | Restore static nav props (violates cutover). |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Merged focused suite (main df331cb8 + lane) | `pnpm vitest run` contracts platform-admin, seeding admin-registry-seed, client admin-manifest/capabilities/AdminRoutesManager/platform-admin actions/routes/loader/AdminNav/account/nav/no-permission, server platform-admin + edge (`--testTimeout=180000`) | 0 | **25 files, 261 tests passed** |
| Merged typechecks | contracts, seeding, server, client, auth, catalog, layout-defaults `pnpm --filter @noname/<pkg> typecheck` | 0 | all clean |
| Focused final vitest after review fixes | `pnpm vitest run packages/contracts/src/platform-admin.test.ts packages/seeding/src/profiles/platform/admin-registry-seed.test.ts packages/client/src/platform/admin-manifest.test.ts packages/client/src/platform-routes.test.ts packages/client/src/layout-catalogue.test.ts packages/client/src/platform/use-app-page-loader.boot.test.tsx packages/client/src/platform/use-app-page-loader.test.ts packages/client/src/platform/use-app-page-loader.order.test.tsx packages/client/src/admin/components/shell/AdminNav.test.tsx packages/client/src/admin/components/account/account-admin.test.tsx packages/client/src/admin/nav-rules.test.ts packages/client/src/admin/no-permission-literals.test.ts packages/server/src/domains/platform-admin packages/server/src/domains/edge --testTimeout=180000` | 0 | **22 files, 230 tests passed** |
| Seeding focus | `pnpm vitest run packages/seeding/src/profiles/platform/admin-registry-seed.test.ts --testTimeout=180000` | 0 | **8 tests passed** — adds pending-draft publication retry after interrupted panel/route publish; concurrent runs both fulfilled |
| Layout-defaults package | `pnpm vitest run packages/layout-defaults/src --testTimeout=120000` | 0 | 4 files, 13 tests passed (after ownership update) |
| Server guards + edge after review fixes | `pnpm vitest run` the 17 guard files + `packages/server/src/domains/edge --testTimeout=180000` | 0 | **25 files, 126 tests passed** |
| Client guards (first run one guard fix needed) | `pnpm vitest run packages/client/src/path-literals.test.ts packages/client/src/no-hardcoded-copy.test.ts packages/client/src/boundary-casts.test.ts packages/client/src/catalog-vocabulary.test.ts packages/client/src/platform/surface-coverage.test.ts packages/client/src/platform/admin-spec-contract.test.ts packages/client/src/admin/no-permission-literals.test.ts --testTimeout=120000` | 0 after guard fix | 7 files, 18 tests passed (no-permission scanner now excludes `.test.tsx`; rerun final combined includes no-permission) |
| Typecheck contracts | `pnpm --filter @noname/contracts typecheck` | 0 | clean |
| Typecheck server | `pnpm --filter @noname/server typecheck` | 0 | clean |
| Typecheck client | `pnpm --filter @noname/client typecheck` | 0 | clean (rerun after seam alignment) |
| Typecheck seeding | `pnpm --filter @noname/seeding typecheck` | 0 | clean |
| Typecheck layout-defaults | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Typecheck catalog | `pnpm --filter @noname/catalog typecheck` | 0 | clean |

## Evidence

- Final combined vitest after review fixes: **22 files, 230 tests passed**, exit 0.
- Seed runner tests: **8 passed**. First run created 24 panels / 31 routes with deterministic ids
  and published them; row data/DTO/manifest contain no `seedKey`; seed key is only the internal
  document `key`. Second run created/updated/published 0 with unchanged revisions/snapshots. A
  draft title edit (and manager rename) survived re-seed; manager archive/path/nav change rejected
  `SYSTEM_ROUTE_LOCKED`. >200 user-created panels did not affect seed matching; two concurrent
  seed runs left exactly 24/31 unique rows. Tenant with stale `commerce:orders_view` but no
  commerce install got no Orders; installing commerce exposed it.
- Delta regression: a simulated panel publish failure then route publish failure leaves 1 draft
  panel, then all 24 panels published + 1 draft route; the next run publishes the pending draft
  and creates the remainder to 24/31 published rows. Both concurrent seed invocations now fulfil.
- Projection test: a manifest spec containing an action prop `createPlatformTenant` loses that
  action for a read-only caller and keeps it for a caller with `releases:platform_write`; a real
  platform panel route disappears for an empty-permission caller and returns with
  `releases:platform_read`.
- Manifest assertions: platform operator gets `/admin`, `/admin/platform`, `/admin/platform/admin-routes`;
  tenant admin gets no `surface:"platform"` route or manager panel; customer gets account but not home;
  tenant with `commerce:orders_view` gets `/admin/orders`.
- Client manifest tests: exact/`:param`, trailing slash, precedence, explicit no-route/missing-panel,
  nav sections excluding `nav:false`, active nav via shared panel/prefix, tenant manifest has no
  platform route, empty/invalid/http/forbidden errors, unregistered capability error.
- Boot test: telemetry start not awaited, session read happens, old edge path test plus new
  manifest-path test renders panel with zero `/api/edge/schema` requests; navigating to an
  unmatched admin URL clears cached shell/panel/spec state and shows only the explicit error.
- Manifest race tests: reset invalidates an in-flight request (late old ready state ignored);
  overlapping `fresh` loads let only the newest generation emit ready.
- `docs/2026-12-17/PLATFORM-ADMIN-CLIENT-CUTOVER.md` added; README has `pnpm seed:admin-registry` apply/reset.
- No live URL/browser/stack/DB apply/full `pnpm verify`/build run in this lane (lane rules).

## Residuals

- **Extension gating:** restored as server manifest authority; `admin_orders` requires both
  `commerce:orders_view` and the `commerce` extension install (bootstrap passes the install
  service). No residual.
- **Spec projection:** server manifest now projects spec panels (components/actions). The platform
  console's hardcoded write controls (`PlatformTenantsAdmin`/`SchedulesAdmin`) read the manifest's
  effective `permissions` and hide unless `releases:platform_write` is held; other code-owned
  components retain their existing affordance checks and all domain APIs remain the write authority.
- **L31 capability file overlap:** both branches now have
  `packages/client/src/platform/admin-panel-capabilities.ts`. Resolved in merge `87029dd0` by taking the
  UI lane's finalized shared registry/resolver with `adminPanelCapabilitySpec(panel, access)`.
- **Seed CLI untested against real Postgres** (memory-store service tests only); DB apply/`seed:admin-registry`
  run is coordinator-owned. Deterministic ids/keys are new; no production data backport is provided
  (no earlier registry seed was applied per this lane's ledger).
- **Operator `/session` still returns empty roles/permissions** (pre-existing boot residual); manifest
  filtering is server-side from the verified actor, not `/session`; platform nav now comes from the
  manifest, so this no longer blocks rendering. Live walk still owed.
- No full suite/build/contracts check/dual review; coordinator owns.

## Blockers

- none.

## Resume here

> Start from `87029dd055e6dd5c7e9469bd3b06dec684cdbfcb` on `lane/platform-admin-client` (merge of main df331cb8; ledger update is the following commit). `admin-panel-capabilities.ts` now holds the UI lane's finalized shared registry/resolver; `service.ts` preserves both capability surface validation and manifest spec projection/requiredExtension handling.
> Read `docs/2026-12-17/PLATFORM-ADMIN-CLIENT-CUTOVER.md` and this file. Coordinator: run scoped tests
> again, apply `pnpm --filter @noname/server db:migrate` with `DATABASE_URL`,
> then `pnpm seed:admin-registry` with `DATABASE_URL`+`PLATFORM_ORG_ID`; live-walk platform `/admin` & `/admin/platform` and tenant `/admin`.
