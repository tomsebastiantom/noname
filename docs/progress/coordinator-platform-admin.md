# Coordinator — platform-owned admin panels and routes

**State:** implementing; owner approved RFC 2026-12-17.
**Base:** `main @ 31260ad1`.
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

## In flight

- `platform-boot` — fix current platform-operator browser boot path.
- `platform-admin-registry` — backend/contracts/permission foundation.

## Next

1. Collect both Wave 1 lane reports; review and merge sequentially behind scoped checks.
2. Dispatch Wave 2 client migration and manager UI (after prerequisites; disjoint paths).
3. Dual Standards + Spec/DDD reviews per lane and final revision; fix and recheck findings.
4. Full typecheck/test/build, migration/seed rehearsal on remote infra, real-browser
   responsive/accessibility walk, closure. Benchmark stays deferred per owner.

## Gates

- Existing baseline before this run: full suite 6,400 passed / 72 skipped; build passed;
  remote-k3s live acceptance 22/22; platform guard/tenant directory tests 12/12; live
  tenant-admin platform API 403; human operator API login 200.
- No implementation gates run for the new run yet.

## Resume

Read this ledger and lane plan, check `list_agents`, collect both Wave 1 results, then
integrate and continue Wave 2.
