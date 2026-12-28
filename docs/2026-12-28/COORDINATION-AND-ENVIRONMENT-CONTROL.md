# Coordination and environment control

**Status:** decided and implemented 2026-12-28 (owner approval). **Binds:** every lead, lane and reviewer on this
repository. **Companions:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) §7,
[AGENT-CONTROL-PLANE](../2026-12-04/AGENT-CONTROL-PLANE.md),
[COORDINATOR-CONTINUITY](../2026-12-04/COORDINATOR-CONTINUITY.md).

## 1. Why this exists

Multiple leads can use `/backlog-coordinator` and `/noname-backlog-coordinator` at the same time, each believing it
owns `main`, the stack and the browser. The 2026-12-28 state showed the consequence before this change:

- 6 lane directories on disk, 5 linked worktrees plus `main`; several state lanes pointed at the same worktree path.
- 8 run directories, 3 still marked `running`, two with stale heartbeats; the run state was never a lock.
- `scripts/dev.mjs` had no `status`/`stop`; any agent calling `bun run dev:stack` killed the previous stack and
  became the owner by accident.
- One commit carried another session's staged work (`95bf417b`).
- The reset+seed recipe existed only inside individual walk documents.

The disk still holds the evidence. The **live fences** are now two machine-local leases and one launcher.

## 2. Decisions

| # | Decision | Alternatives considered | Why |
|---|---|---|---|
| D1 | One active **environment lease** and one active **integration lease** per host, in the **primary checkout's** `.dsh/control/leases.json` (a command run from a lane worktree resolves the same host registry). The CLI machine-fences stack lifecycle and reset against the environment lease and enforces the worktree cap through its reservation registry; the integration lease, full gates, browser walks and `main` merge/push are protocol-fenced and checked with `bun run env lease check integration` before acting. | One lead as convention only; per-lead stacks/ports/DBs; a separate coordinator agent. | Convention was already violated. Per-lead environments need a second stack/database/browser on one 16 GB host. A separate coordinator adds a second source of truth (the continuity doc already rejected it). |
| D2 | The same lead holds both leases. A second lead remains a **worker/requester/analysis-only** agent until an explicit release/acquire handoff. Leases are authoritative until released or taken over with `--force`; `expiresAt` is a renewal-freshness marker, never a silent release. | Two leads sharing `main`; simultaneous environment holders; TTL-based automatic takeover. | Serialized integration preserves a single merge queue and one live environment; explicit handoff leaves a record. |
| D3 | **Solo run** is an explicit mode: one active agent executes a coherent slice sequentially, with no lane workers. It still uses the leases, progress file, gates and live walks. **Reviews are mandatory and uncapped**; solo mode may spawn as many review agents as the change needs. | Treating solo as "no reviews"; spawning lane workers for every tiny change. | Review independence is a contract gate, not a parallelism feature. The coordinator machinery should not be paid for work that has no disjoint parallel lanes. |
| D4 | **Analysis-only** agents are read-only and need no lease; they may run alongside anything. | Requiring a lease for reading. | Reading does not mutate the shared environment; blocking it wastes agent time. |
| D5 | **Worktree cap is 3**, enforced by explicit-release reservations in the same lease file (`bun run env worktree ...`). Git has no hard limit. One worktree = one branch and one active lane; release at merge/abandon. The lane's own owner/run reserves and releases its slot; the environment lease is not required for that. The path must already exist and be checked out on the named branch. | Allow unlimited worktrees; share worktrees between lanes; create a checkout per run; expiring slots. | Each checkout has `node_modules` and costs RAM/CPU; a second branch cannot be checked out in the same worktree; an expired slot would let a fourth lane exceed the cap while the directory remains. |
| D6 | `scripts/dev.mjs` is the single control entry point, exposed as `bun run dev:stack` (foreground) and `bun run env <command>`. No `packages/cli` change and no new package. | Product CLI `@noname/cli`; a daemon/PM2; a DSH plugin first. | The product CLI is published and user-facing; dev control is repo/machine-local operational tooling. A plugin cannot fence a non-DSH shell. |
| D7 | **No DSH plugin now.** The CLI control layer is enough; a later plugin may only be a thin tool/UI wrapper over the same commands and leases. | Build a DSH plugin first. | Enforcement must exist outside any one UI/session; the plugin would be sugar, not the fence. |
| D8 | **Reset+seed is explicit, not part of every live walk.** `bun run env reset --yes` is used for schema/seed/from-scratch claims, wave closure, or an owner request. A per-merge walk that touches neither schema nor seed may use the current stack and records `freshReset: false` plus generation/SHA. | Reset before every walk. | Reset is destructive and expensive; the normal product change does not require it. Any claim that depends on fresh seed/schema must say so and run it. |

## 3. Control CLI contract

`scripts/dev.mjs` resolves the primary checkout, reads its `.env`, owns api → edge → client lifecycle, and checks
the environment lease before any shared mutation. `scripts/dev-control.mjs` contains the pure lease/worktree/reset
helpers; `scripts/dev-control.test.mjs` proves the lock, lease, worktree-cap and reset-SQL rules. Host identity is
explicit: every mutating command requires `--owner` and `--run` (or `NONAME_OWNER`/`NONAME_RUN_ID`). JSON commands
write only JSON to stdout; human progress goes to stderr.

| Command | Behaviour |
|---|---|
| `bun run dev:stack` | Foreground launcher (existing interactive dev loop); stops the old launcher/ports, starts api → edge → client, waits for real readiness, keeps logs attached. |
| `bun run env start` / `up` | Detached supervisor; returns once `stack.json` says `running`. Logs in `.dsh/run/dev-stack.log`. |
| `bun run env ensure` | Same, but returns immediately when the stack is already healthy under this environment lease. |
| `bun run env status [--json]` | Leases, worktrees, stack state/generation/SHA/lease/pid, health and log path. Read-only. |
| `bun run env stop [--json]` | Stops the launcher tree and frees leftover ports; requires the environment lease. |
| `bun run env restart [--json]` | Requires the environment lease, stops, then starts detached (or foreground with `--foreground`). |
| `bun run env reset --yes [--dry-run] [--json]` | `--dry-run` is read-only (no lease); `--yes` requires the environment lease; refuses without `--yes`; refuses `NODE_ENV=production`; allowlists the database name (`app`, or `NONAME_RESET_DATABASE`); stops the stack and verifies it is down; drops only `public` + `drizzle` schemas in one transaction; runs `db:migrate`, `init:platform-accounts`, starts the stack for API-backed seeds, then `seed:demo:full`, `seed:admin-registry`, `seed:admin-language`; leaves the stack running. It never resets ClickHouse or infrastructure volumes. |
| `bun run env lease status\|check\|acquire\|renew\|release` | `--owner`, `--run`, `--generation`, `--ttl`; `--force` is an explicit handoff/takeover. `check` exits non-zero unless the caller holds the named lease (and generation when given). |
| `bun run env worktree status\|acquire\|release` | Explicit-release reservation pool; acquire validates the existing path/branch and lane, requires owner/run, active cap 3; release by the holder; `--force` is an explicit handoff. |
| `bun run env walk request\|list\|status\|session\|claim\|complete\|doc` | Shared live-walk queue: any lead/worker requests with details; only the environment lease holder claims/completes from a healthy stack at merged `main` SHA; a walk session groups combined walk IDs; results/evidence regenerate `docs/progress/LIVE-WALKS.md`. |

Machine state (always untracked, always under the primary checkout even when invoked from a lane):
`.dsh/control/leases.json`, `.dsh/run/stack.json`, `.dsh/run/dev-stack.pid`, `.dsh/run/dev-stack.log`. Run-scoped
`.dsh/runs/<run-id>/state.json` remains evidence; a stale run is not live.

Identity is never implicit: `--owner`/`--run` or `NONAME_OWNER`/`NONAME_RUN_ID` is required for mutations (the OS
user and `.dsh/current-run` are not shared fallbacks). A lease remains held until released or explicitly taken over;
`lease renew` (and the supervisor heartbeat) refresh freshness. `--force` is the recordable handoff path
(`lease acquire both --force`; a single-resource force does not split the host between two owners). The supervisor
stores the lease generation in `stack.json` and stops the stack if its lease is lost; `ensure` restarts a stack
whose lease owner/run/generation or SHA does not match.

## 4. Reset + seed runbook

Only the environment lease holder runs this, and only when the claim needs it:

1. `bun run env status --json` — confirm you hold the environment lease; stop other writers.
2. `bun run env reset --dry-run` — read-only inspection of the target, stack state and exact steps.
3. `bun run env reset --yes --owner <agent> --run <run-id>` — stop stack if running, verify it is down, drop
   `public`+`drizzle` in one transaction, migrate, platform
   accounts, start the stack once from the merged SHA, then run the API-backed full demo seed, admin registry and
   admin language; the stack is left running.
4. Run the walk with writers stopped; record `freshReset`, generation, SHA, URLs, actions and observed evidence.
5. `bun run env lease release --owner <agent> --run <run-id>` at closure after the run state and walk are recorded.

The reset reads root `.env` (`DATABASE_URL`); it does not use a package-local stale `.env`. A failed step stops the
sequence with its exit code; it never claims success. Infrastructure outages are environment findings, not product
verdicts.

## 5. Ownership at a glance

| Resource | Lease | Holder may |
|---|---|---|
| `main`, merges, push, hot files | integration | merge/push/rebase owner; no second integrator |
| API/edge/client stack, DB reset/migrate/seed, DSH browser, full gates, live walks | environment | start/stop/restart/reset/status; run final walks |
| lane worktree/branch | worktree reservation | that lane's owner/run only; release on merge/abandon |
| analysis, research, planning | none | read-only, concurrent |

If a lease holder disappears, use an explicit `--force` handoff recorded in the coordinator ledger; a stale
`expiresAt` is not authority to take over. Never copy an old state snapshot into the live files.

## 6. Live-walk queue and shared evidence

`bun run env walk` keeps the queue in the host control state (`.dsh/control/walks.json`, untracked, primary
checkout, lock-protected) and regenerates the common tracked document `docs/progress/LIVE-WALKS.md` on every
request, claim, complete and explicit `walk doc`. Every entry carries the same `America/New_York` date plus ISO
timestamps. `docs/progress/WALKS.md` remains historical evidence.

Commands:

- **Any lead or worker** (explicit `--owner`/`--run`, no environment lease needed):
  `bun run env walk request --row <id> --what <claim> --surface <area> --needs <env> [--fresh-reset] [--requester-session <dsh-session>]`.
- **Read-only**: `walk list [--json]`, `walk status <id> [--json]`, `walk session <session-id> [--json]`.
- **Environment lease holder only**: `walk claim <id>[,<id>] [--session <walk-session>] [--executor-session <dsh>] [--browser-tab <tab>] [--fresh-reset-actual]`
  and `walk complete <id>[,<id>] --session <walk-session> --result passed|failed|blocked --evidence <path> [--fresh-reset-actual]`.

Rules:

- Claim requires a running, healthy stack whose SHA equals current merged `main`; otherwise the coordinator first
  runs `env ensure/restart`.
- A **walk session** is the execution unit: one session can claim/complete several walk IDs, sharing one browser
  pass and evidence file. The session records executor owner/run, DSH session id, browser tab, stack SHA/generation,
  started/completed times, result and evidence. The requester's optional DSH session id is stored so the coordinator
  can message it; the common doc and `walk status` are the shared notification surface.
- Session completion requires the same session id and executor; a failed/blocked walk reopens its row/fix task and
  is never rewritten as passed.
- Fresh reset stays explicit: a walk requested with `--fresh-reset` needs `env reset --yes` before claim and
  `--fresh-reset-actual`; passing it without the actual reset is refused. The normal case records `not needed`.
- Only the environment lease holder claims/completes, so the DSH browser and stack remain serialized.

## 7. Adoption note

A stack started before this change has no lease and no `stack.json`; `bun run env status` reports it as
`running-untracked`, and the next coordinator should acquire the leases and restart it from the merged SHA to adopt
the tracked generation. Existing worktrees are not auto-registered in the reservation pool: the coordinator must
inventory them, release merged/free ones, and reserve at most three before dispatching new lanes. Stale run
directories remain evidence until their owner archives them; they are never treated as live leases.
