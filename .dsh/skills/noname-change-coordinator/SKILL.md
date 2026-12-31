---
name: noname-change-coordinator
description: >-
  Noname host overlay for the shared change-coordinator and its feature/debt playbooks: pinned inputs, lane worktree and stack paths, lead-service and plugin entry points, host budgets and Known Noname traps. Supplies local values only; contract and core skill are binding.
whenToUse: >-
  When coordinating any Noname change (feature/RFC, platform debt) in C:\Workspace\noname.
---

# Noname host overlay

Read `AGENTS.md` and the contract first; use this overlay with `change-coordinator` and the one work-type playbook.
The contract is binding; this file supplies local facts and entry points only. Detailed lead flags/artifacts live
in `scripts/README.md` and `.lead/service.json`; method/templates live in the `change-coordinator` references.

## Pinned inputs (per mode)

| Input | Noname value |
|---|---|
| Contract | `docs/AGENT-OPERATING-CONTRACT.md` |
| Lane ledger | `docs/progress/<lane>.md`; coordinator ledger `docs/progress/coordinator.md`; residual register `docs/progress/discoveries.md` |
| Feature input | the assigned RFC/backlog row and wave plan; backlog index `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md` when a backlog index is needed |
| Debt input | `D-nnn` row/theme in `docs/progress/discoveries.md` |
| Walk evidence | `docs/<date>/WALK-<row>.md` or the task-specified path; generated view `docs/progress/LIVE-WALKS.md` |
| State/status | service state `.dsh/control/lead/` (untracked); generated `docs/progress/COORDINATION-STATUS.md` |
| Worktrees | `bun run env worktree status --json` is the read-only reservation check (cap, active entries, paths); `git worktree list` also shows old/released directories, so never infer reservations from it. Paths `C:\Workspace\noname-lane-L<N>`; reuse before creating, ≤3 reserved (`bun run env worktree acquire <lane> --path <dir> --branch <branch> --owner <agent-id> --run <run-id>` / release); one worktree = one active lane/branch; never reuse a reserved/active lane or worktree; retarget only a merged/released slot: `git fetch origin; git checkout -B lane/L<N> origin/main; git reset --hard origin/main`. Never share/delete an active or unmerged lane. Gate checkout `../noname-gate` is service infrastructure, not a lane slot. |

## Lead service / plugin entry points

```powershell
bun run env worktree status --json      # read-only: active lane reservations cap/paths (not git worktree list)
bun run lead status --json               # read-only service/host/queue/stack state
bun run lead status --write-doc          # service/host ownership, stack, queue, walk window, maintenance/heartbeat, lanes
bun run lead request --kind merge --payload '{"branch":"lane/L<N>"}' --owner <agent-id> --run <run-id> --requester <session-id> --json
bun run lead request --kind wave_gate --json
bun run lead request --kind stack_ensure --json        # or stack_refresh; stack_reset needs payload {"confirm":true}
bun run lead request --kind walk_request --payload '{"row":"<id>","what":"<claim>","surface":"<area>","needs":"<env>"}' --requester <session-id> --json
bun run lead request --kind walk_claim --payload '{"ids":["W-..."],"browserTab":"<tab>"}' --requester <session-id> --json
bun run lead request --kind walk_complete --payload '{"result":"passed","evidence":"docs/<date>/WALK-<row>.md"}' --requester <session-id> --json
bun run lead wait <request-id> --json
bun run lead start --takeover            # explicit service handoff only; plugin ensure handles normal supervision
bun run lead pause --reason maintenance  # stop dispatch; resume; drain [--timeout seconds]
bun run lead stop                        # release host ownership when closing the host
```

- Pass the caller's `--owner <agent-id> --run <run-id> --requester <session-id>` on session-originated CLI
  requests; without them the request is recorded under the service identity. The plugin supplies caller identity.
- Plugins expose `lead_status`, `lead_request`, `lead_wait`, `lead_cancel`, `lead_projects`; async requests notify,
  do not poll. Request kinds/fields and failure fields are in `references/lead-service.md` and
  `references/structured-results.md` (core skill).
- The service owns stack/DB/`main`, merge train, gate profiles, `wave_gate`, walks, logs/JUnit and structured
  results. Sessions never acquire leases; a second lead is a requester/worker only. `scripts/dev.mjs` only controls
  stack processes; it does not run verify/build/tests.
- Remote `origin/main` push-right ruleset/scoped credential is **pending owner work**; single-integrator is
  protocol-fenced until then. The service queue is FIFO.

## Host infrastructure, stack and budget

- **Remote first:** dev infrastructure runs on the Debian k3s host; API/edge/client run locally. Use `bun run infra`
  and [the remote runbook](../../../docs/2026-12-17/REMOTE-K3S-INFRA.md); Rancher Desktop is fallback only on explicit
  owner request.
- Stack: API at `.env` `PORT` (currently 3300, `RUN_WORKERS=true`), edge 8787, client 5173 (`yogastore.localhost`);
  Postgres 30432 (`app`, `noname`/`noname_dev`), Redis 30379, ClickHouse 30124, S3 30900, ZITADEL 8080. Test
  accounts/seeded role matrix are in the `noname-dev` skill; platform surface uses the `platform_operator` service
  account (see `packages/seeding/src/profiles/platform/demo-users.ts`). API/edge boot takes 60–100 s; "down" is not
  a conclusion before that.
- **Compute:** only the lead service (requested by the coordinator) starts/restarts/stops API/edge/client/browser,
  runs migrations/reset/seed, full gates/build/benchmark and final walks. At most two scoped CPU-heavy lane commands
  globally; full-tree gates, build and walks are exclusive (no overlapping heavy command or walk). Do not treat the
  dev watcher as a stable acceptance environment while writers are active; never kill another lane's process/files.
- Browser: one shared DSH sidebar tab (≤3), hand back at `/login`; React inputs need the native-setter trick.

## Noname traps

- Hono first-match route shadowing (e.g. page-entry save vs page-tree) — use a distinct routing resource/specific-
  first registration.
- `@json-render/core` drops `null` action params — use an explicit command shape for clear/removal.
- Null-prototype object reaching Drizzle — copy to a plain object at the adapter boundary.
- Missing form `Content-Type` on pre-encoded Stripe requests.
- ESM registry cycle (aggregator imports registry first).
- Rename migrations drift from code (`pgTable` names vs live DB; DB-gated tests skip silently).
- Vocabulary scan flags ordinary English ("machine"); say host/state graph.
- Install-store hardlinks make lane deletion free little; prune store/caches when cleaning.
