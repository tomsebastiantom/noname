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
  (`adminPanelCapabilitySpec(panel)`); an unknown key is an explicit error. This lane carries a
  null-returning seam on its branch; the manager UI lane replaces it with its renderable-key
  registry. The manager key `platform_admin_routes_manager` is reserved in seed data only.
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
  Re-running is idempotent: records are matched by the server-only `seedKey`, unchanged rows are
  not saved/published again, changed canonical definitions are saved + published. Seed CLI lets
  the reserved manager capability key through before the UI lane registers it; the server registry
  is otherwise unchanged. Apply: run migrations, then `pnpm seed:admin-registry`. Reset: fresh
  database (`podman compose down -v` or equivalent), migrate, seed again. There is no old static
  route fallback; do not delete system routes (the service refuses to archive them).

## Contract additions (server-only seeding facts)

`admin_route` gained optional, validated fields, and `admin_panel` gained an optional `seedKey`:

- `requiredAnyPermissions: PermissionKey[]` — disjunctive requirement in addition to the AND list
  `requiredPermissions`. Needed because the old nav rules use OR (`any staff permission` for the
  dashboard, `auth|scope` for team/access, `content|agent` for agents). Picking one key would have
  dropped legitimate roles.
- `nav: false` — resolvable by direct URL but not a generated sidebar entry (workflow editor,
  review/policy, aliases, detail patterns).
- `seedKey` — server/seed-only stable identity. HTTP draft (create) bodies reject it; a save may
  return its DTO unchanged but the service ignores the supplied value and keeps the stored key.

The optional fields are omitted from normal manifests when absent. The manager UI can ignore
them without losing seeded values; adding UI support is a follow-up, not a dual read/write mode.

## Verification and residuals

Scoped tests/typechecks and exact counts are in `docs/progress/impl-platform-admin-client.md`.
Known residuals after this cutover:

- Extension install gating that used the edge's old `requiresExtension` layout flag no longer
  applies to the seeded commerce Orders admin route. The route is still permission-gated
  (`commerce:orders_view`) and no platform-metadata leak exists; wiring an install predicate into
  the manifest is a server follow-up.
- Component/action-level spec projection (the old `filterSpecForPermissions`) is not reapplied to
  manifest specs on the client. Route-level required permissions were carried to cover every
  seeded panel's components; domain APIs remain the write authority. A server-side manifest spec
  projection can be added later without changing this router.
- No live stack/browser/DB apply was run in this lane (coordinator owns migrations, `seed:admin-registry`
  on the real DB, full gates and live walk).
