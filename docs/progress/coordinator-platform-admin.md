# Coordinator — platform-owned admin panels and routes

**State:** implementing; Wave 1 merged; Wave 2 running.
**Base:** `main @ a6932c87`.
**Run:** `.dsh/runs/2026-12-17-platform-admin/state.json`.
**Spec:** `docs/2026-12-17/RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md`.
**Plan:** `docs/2026-12-17/LANE-PLAN-PLATFORM-ADMIN.md`.

## Done

- RFC written, owner-approved and clarified: separate platform-owned admin panel/route
  documents; tenant admins never receive platform metadata or write admin definitions;
  manual Add tenant in platform admin; tenant-content editing out of v1.
- Live audit established: tenant admin is denied platform APIs/UI; human platform operator
  API login works, but browser `/admin` and `/admin/platform` stay on Loading.
- Wave 1 dispatched in separate worktrees: `platform-boot` (human-operator browser boot bug)
  and `platform-admin-registry` (platform document model/API/permissions). The heavy budget
  is two scoped commands globally; coordinator alone runs full gates, stack, migrations,
  seed and live walks.
- Wave 1 merged at `a6932c87` after dual review rounds: boot fix root cause telemetry replay
  init awaiting; fixed with non-blocking telemetry plus cheap stable browser session ID and
  queued context replay, plus server-side platform admin_home remap. Registry lane adds
  platform-only admin_panel/admin_route docs, permissions, snapshot publication, atomic
  validation/CAS/audit under advisory lock, manifest API, capability registry, reserved type
  isolation, concurrent-safe migration 0017 and typed errors. Integrated workspace typecheck
  passed. Boot branch merged as `60b7cdc4`; registry merge `a6932c87` pushed.

## In flight

- `platform-admin-client` — worktree L30, branch lane/platform-admin-client: client manifest
  routing/nav, seed existing admin pages as platform docs, remove static route/nav fallback.
- `platform-admin-manager-ui` — worktree L31, branch lane/platform-admin-manager-ui:
  platform-only admin panel/route manager UI + panel capability registration.

## Next

1. Collect both Wave 2 lane reports; dual-review and merge sequentially behind scoped checks.
3. Dual Standards + Spec/DDD reviews per lane and final revision; fix and recheck findings.
4. Full typecheck/test/build, migration/seed rehearsal on remote infra, real-browser
   responsive/accessibility walk, closure. Benchmark stays deferred per owner.

## Gates

- Existing baseline before this run: full suite 6,400 passed / 72 skipped; build passed;
  remote-k3s live acceptance 22/22; platform guard/tenant directory tests 12/12; live
  tenant-admin platform API 403; human operator API login 200.
- No implementation gates run for the new run yet.
- Wave 1 review fixes: boot standards P1 session-id attribution fixed + P2 session boundary;
  registry findings (nontransactional locks, invalid manifest skip, semantic paths, unsafe
  raw throw, snapshot/audit bypass, static-catalogue capability, unsafe indexes) fixed and
  delta-reviewed. Both branches merged after typecheck 0.

## Resume

Read this ledger and lane plan, check `list_agents`, collect both Wave 1 results, then
integrate and continue Wave 2.
