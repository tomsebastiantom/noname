# Platform-admin panels and routes — closure

**RFC:** [RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md](./RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md)
**Status:** implemented, verified on remote k3s-backed infrastructure, and closed 2026-12-17.
**Final code revision:** `e0c7b416` (plus this closure documentation).

## Delivered

- **Platform-owned admin models/API:** reserved `admin_panel` and `admin_route` documents
  under the platform org. Strict contracts, capability/spec validation, draft vs immutable
  published snapshots, CAS revision saves, publish/archive, version history and audit.
- **Security:** `platform:admin_routes_manage` / `platform:admin_content_manage` are
  platform-only; tenant admins cannot read or write platform admin records or see
  platform metadata in the manifest. System routes cannot be archived or have path/nav/
  surface/required permissions changed into lockout. Panel publication is checked against
  live referring routes. Generic preview/snapshot/audit paths cannot bypass the registry.
- **Manifest client:** signed-in callers receive `GET /api/admin/manifest`; admin path
  matching and navigation render from that manifest with no static admin route/nav
  fallback. Specs are permission-projected by the server. Extension-gated routes are
  filtered. Manifest loads are generation-guarded and errors clear stale panels.
- **Seed migration:** every previous admin page and route moved into 24 panel records and
  31 route records (including the manager capability at `/admin/platform/admin-routes`).
  IDs derive deterministically from org + seed key; reruns are non-destructive, recover
  unpublished drafts, and handle concurrent collisions. Seed keys are not exposed.
- **Manager UI:** platform-only `AdminRoutesManager` supports Routes/Panels tabs, search,
  status/surface/permission filtering, cursor paging, create/edit drafts, separate
  publish/archive, version history, capability selection, validation, system locks, and
  revision-safe forms. It is responsive at 1440px and 700px and includes modal focus
  trap/restore, Escape and inert background behavior.
- **Human operator boot:** telemetry replay setup no longer blocks schema/session boot;
  a stable session ID is available without starting telemetry and context is replayed
  once telemetry becomes ready. `/admin` for the platform operator lands on the platform
  console; tenant admins retain their tenant admin manifest.

## Verified

| Gate | Result |
|---|---|
| Final workspace typecheck | exit 0 |
| Final production build | exit 0 |
| Final full Vitest suite | **964 passed / 22 skipped; 6,508 tests passed / 77 skipped** |
| DB migration | `0017` applied; 8 concurrent indexes built and verified |
| Registry seed | first run created/published 24 panels + 31 routes; rerun unchanged 24/31 |
| Real-Postgres integration | platform-admin integration 5/5; combined focused 19/19 |
| Live browser | **14/14** checks on remote-k3s-backed stack |
| Platform operator `/admin` | Tenants console loaded (not Loading) |
| `/admin/platform` | resolves to platform console via manifest |
| `/admin/platform/admin-routes` | manager loaded at 1440px and 700px without page overflow; search and New route form worked |
| Tenant admin | Content page loads, no Platform nav, platform URL says unavailable, platform API 403, manifest has no platform routes |

Live evidence: `.dsh/scratch/platform-admin-live-verify.log`, screenshots under
`.dsh/scratch/platform-admin-live/`, full test/build logs in `.dsh/scratch/`.

## Explicitly out of scope / deferred

- Platform operators editing or browsing tenant content; this remains prohibited pending a
  separate support-access RFC.
- Other platform-operations UIs listed in RFC §11/§11.3 (onboarding cockpit, plans/quotas,
  health, announcements, etc.) are design candidates, not part of this implementation.
- Manager UI intentionally does not yet expose the migration-only optional fields
  `requiredAnyPermissions`, `nav` or `requiredExtension`; seeded values are preserved.
  Existing capability types are limited to the renderable shared registry.
- The owner-deferred 1M pagination benchmark remains unrun; no benchmark claim.

## Run closure

- All implementation lanes were dual-reviewed (Standards + Spec/DDD), findings fixed and
  delta-checked.
- Working tree at close is clean after documentation commit.
- Run state snapshot: `docs/progress/run-state-snapshots/2026-12-17-platform-admin-close.json`.
