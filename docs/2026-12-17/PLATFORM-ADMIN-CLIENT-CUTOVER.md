# Platform admin client cutover — manifest routing, nav and seed

**Date:** 2026-12-17
**Scope:** Wave 2 client lane for the approved [RFC — Platform-owned admin panels and routes](./RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md).

## What changed

- **Admin routing and navigation are manifest-only.** `/admin` and `/admin/*` are treated as an
  admin-namespace candidate; the signed-in caller's `GET /api/admin/manifest` is fetched and
  validated. Routes are matched against validated `admin_route.path` patterns (literal segments
  and `:param` segments only, segment-by-segment string matching, never regex/eval from record
  data). The matched `panelRef` resolves the published panel from the same manifest. Missing,
  empty, invalid, unauthorised or unmatched manifests render an explicit error / "not available"
  state. There is no static admin path, template or nav fallback.
- **Static admin entries are gone from the runtime catalogue.** `LAYOUT_CATALOGUE` now contains
  only bootstrap/auth protocol, public/storefront and account pages plus the `admin_shell` /
  `no_access` / editor shells. The admin shell spec ships empty nav collections; `adminNavSections`
  turns manifest route `section`/`order`/`title`/`path` into sidebar sections injected at render.
  `nav:false` routes (detail pages and aliases) stay resolvable but are not nav links. Active nav
  highlighting is derived from the matched route/panel/prefix, not a static id→path table.
- **Panels render from the manifest.** `renderMode:"spec"` is validated pure JSON and rendered by
  the existing admin registry. `renderMode:"capability"` must name a code-registered panel
  resolved through the UI lane's `packages/client/src/platform/admin-panel-capabilities.ts` seam
  (`adminPanelCapabilitySpec(panel, access)`, where access carries the route surface and effective
  granted permissions); an unknown/incompatible/unauthorised key is an explicit error. This lane
  carries a null-returning seam with that finalized signature; the manager UI lane's resolver
  replaces its body at merge. The manager key `platform_admin_routes_manager` is reserved in seed
  data only.
- **Every old admin page and route is seeded as platform records.** Seed data
  (`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`) carries the old panel
  specs, route titles/sections/orders/required permissions, and all legacy URLs including
  `/admin/workflows/:workflowId`, agent review/policy, the login/security aliases and prefix-detail
  routes. Tenant routes are `section`-grouped and editable; the platform `/admin` console,
  `/admin/platform` legacy alias and route manager are `platform` + `system`. The manager route is
  `/admin/platform/admin-routes`, panelKey `platform_admin_routes_manager`, title "Admin panels &
  routes", section "Platform", requiredPermissions `["platform:admin_routes_manage"]`, order 20.
- **Seed runner:** `pnpm seed:admin-registry` (`packages/seeding/src/admin-registry-cli.ts`) uses
  the same `createPlatformAdminService` as the HTTP manager (validation, transactions/CAS,
  drafts, publication snapshots, audit). It requires `DATABASE_URL` and `PLATFORM_ORG_ID`.
  Re-running is **non-destructive**: every seed record has a deterministic document id/key from
  its seed key; a run creates missing records, retries publication of a never-published draft left
  by a failed create/publish pair, and leaves published seed records (including operator renames,
  moves, reorderings, drafts and publication state) untouched. A concurrent deterministic-id
  collision is re-read as the existing record, and a lost publication race is re-read as the
  published row, so concurrent runs are idempotent. No listing page limit is involved. Seed CLI lets
  the reserved manager capability key through before the UI lane registers it; the server registry
  is otherwise unchanged. Apply: run migrations, then `pnpm seed:admin-registry`. Reset: fresh
  database (`podman compose down -v` or equivalent), migrate, seed again. There is no old static
  route fallback; do not delete system routes (the service refuses to archive them).

## Manifest authority, projection and contract additions

The client manifest store is generation-guarded: reset/logout and overlapping `fresh` loads bump
the generation, and an older request's ready/error completion is discarded. The loader clears
cached panel/shell state on any manifest/route error so a moved or deleted URL cannot leave the
previous panel mounted under the error.

The server manifest now projects every `renderMode:"spec"` panel through the same
`filterSpecForPermissions` component/action table the edge used: components the caller may not see
are dropped, action props requiring an unheld permission are stripped, and a panel with no visible
content drops its route. Capability panels stay code-owned. Routes may also declare
`requiredExtension`; the manifest is authoritative and hides the route/panel unless the caller's
org has that extension installed.

The manifest also returns the caller's effective `permissions` (server-derived from the verified
actor). Code-owned components use it for write affordances that are hardcoded rather than spec
action props: `PlatformTenantsAdmin` and `SchedulesAdmin` hide write controls unless
`releases:platform_write` is present. This does not grant anything and is not used for routing.

`admin_route` gained optional, validated fields (all omitted from normal manifests when absent):

- `requiredAnyPermissions: PermissionKey[]` — disjunctive requirement in addition to the AND list
  `requiredPermissions`. Needed because the old nav rules use OR (`any staff permission` for the
  dashboard, `auth|scope` for team/access, `content|agent` for agents). Picking one key would have
  dropped legitimate roles.
- `nav: false` — resolvable by direct URL but not a generated sidebar entry (workflow editor,
  review/policy, aliases, detail patterns).
- `requiredExtension` — extension that must be installed in the caller's org; checked in the
  server manifest through the extension-install service (fail closed when absent).

Seed identity is no longer part of panel/route `data`: the seed key lives in the document `key`
column (unique per org/type) and the seed runner passes a deterministic document id. Neither is
part of DTOs, manifest payloads or version data, so `seedKey` cannot leak to clients.

The optional fields are omitted from normal manifests when absent. The manager UI can ignore
them without losing seeded values; adding UI support is a follow-up, not a dual read/write mode.

## Verification and residuals

Scoped tests/typechecks and exact counts are in `docs/progress/impl-platform-admin-client.md`.
Known residuals after this cutover:

- The seeded commerce Orders route now requires both `commerce:orders_view` and the `commerce`
  extension install; without the install the server manifest omits the route and its panel.
- Manifest spec projection is server-side. For the platform console's code-owned write controls
  (which are hardcoded in `PlatformTenantsAdmin`/`SchedulesAdmin`, not spec action props), the
  manifest also returns the caller's effective permission set; those components hide create/
  backfill/invite/release/purge/schedule controls unless `releases:platform_write` is present.
  Domain APIs remain the final write authority.
- No live stack/browser/DB apply was run in this lane (coordinator owns migrations, `seed:admin-registry`
  on the real DB, full gates and live walk).
