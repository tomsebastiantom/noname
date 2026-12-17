# Coordinator — platform-owned admin panels and routes

**State:** complete; owner-approved RFC implemented, reviewed and live-verified.
**Base:** `main @ a6932c87`; final code `e0c7b416` (closure docs follow).
**Run:** `.dsh/runs/2026-12-17-platform-admin/state.json`.
**Spec:** `docs/2026-12-17/RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md`.
**Closure:** `docs/2026-12-17/PLATFORM-ADMIN-CLOSURE.md`.

## Done

- RFC written, owner-approved and clarified: separate platform-owned admin panel/route
  documents; tenant admins never receive platform metadata or write admin definitions;
  manual Add tenant in platform admin; tenant-content editing out of v1.
- Live audit established: tenant admin is denied platform APIs/UI; human platform operator
  API login works, but browser `/admin` and `/admin/platform` were on Loading.
- Wave 1: boot fix (`60b7cdc4` merge) and registry foundation (`a6932c87` merge) were
  dual-reviewed, findings fixed, delta-checked and merged.
  - Boot: telemetry/replay never blocks session/schema; stable session ID derived cheaply
    and refreshed before telemetry init; queued context/flags replay when SDK starts;
    server maps platform-org `/admin` to the platform console.
  - Registry: reserved platform-owned `admin_panel`/`admin_route` docs, platform-only
    permissions, strict contracts, transactional validation/CAS/audit, immutable published
    snapshots, static fence against generic snapshot/ops bypass, concurrent-safe migration
    0017, typed errors, manifest/CRUD/version APIs.
- Wave 2: manager UI (`df331cb8` merge) and manifest-driven client (`4256a8ba` merge) were
  dual-reviewed, all findings fixed and delta-checked. Shared capability registry and
  server service conflict resolved on the client branch before final merge.
  - Manager UI: platform-only `platform_admin_routes_manager`, responsive Routes/Panels
    manager with search/filter/cursor paging, draft edit/publish/archive/versions,
    revision-keyed forms, AI capability registry validation, surface compatibility,
    focus-trapped archive dialog, mobile cards and desktop tables.
  - Client: manifest-only admin route matching/nav, static admin catalogue removed,
    24 panels + 31 routes seeded as platform docs, deterministic IDs, non-destructive
    idempotent/concurrency-safe seed, permission-projected specs, extension gating,
    generation-guarded manifest reads, stale-panel clearing.
- Gatefix (`1137a207`) updated test fixtures to new spec/seeding source and fixed guard
  truth; all originally failing files passed.
- Postgres unique-violation helper fixed to read `constraint_name` from postgres-js
  (`e0c7b416`).

## In flight

- None.

## Gates / evidence

- Final workspace typecheck: exit 0.
- Final production build: exit 0.
- Final full Vitest: **964 passed / 22 skipped; 6,508 tests passed / 77 skipped**.
- Migrations: `0017` applied to remote dev DB; 8 concurrent indexes built and verified.
- Registry seed: created/published **24 panels + 31 routes**; second run unchanged 24/31.
- Real-Postgres integration: five platform-admin tests pass (combined focused run 19/19).
- Live browser on remote-k3s-backed stack: **14/14 checks pass**:
  - platform operator `/admin` → Tenants console (not Loading);
  - `/admin/platform` resolves;
  - `/admin/platform/admin-routes` manager loads at 1440 and 700 without page overflow;
  - manager search and New route form work;
  - tenant admin Content loads through manifest, no Platform nav, `/admin/platform`
    unavailable, platform API 403, manifest has no platform routes.
- Exact evidence logs/screenshots: `.dsh/scratch/platform-admin-live-verify.log`, `.dsh/scratch/platform-admin-live/`.

## Deferred / out of scope

- Platform operators editing or browsing tenant content (owner decision; v1 excluded).
- Other platform ops UI candidates in RFC §11 (onboarding cockpit, quotas, health, etc).
- Manager UI does not expose migration-only optional fields `requiredAnyPermissions`,
  `nav`, `requiredExtension`; seeded values preserved. Capability registry contains only
  the currently renderable manager capability.
- Owner-deferred 1M pagination benchmark remains unrun.

## Resume

> Complete. See closure document and committed run-state snapshot. No implementation lane is active.
