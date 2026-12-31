# Stack keeper and integration coordinator — design proposal

**Status:** proposed 2026-12-30; documentation only. No code, CLI, lease or stack behaviour has been changed by this
document. Review policy is deliberately left open (§7).

**Owner request:** multiple DSH sessions (each with subagents) work on Noname; some sessions are compacted or
abandoned while holding the dev-stack lease; every session that needs to test tries to take the lease. The owner
wants one always-on owner for the dev stack, stack + DB reset + seeding only from `origin/main`, a way for any
session to land work on `origin/main` after local checks by requesting it, and a request path for testing the dev
stack. This document records the agreed direction and the alternatives considered.

**Companions:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) §7,
[COORDINATION-AND-ENVIRONMENT-CONTROL](../2026-12-28/COORDINATION-AND-ENVIRONMENT-CONTROL.md).

## 1. Findings — why the current model fails

1. **The lease is held by an ephemeral agent session.** A session must acquire the environment lease to test; a
   compacted, finished or abandoned session keeps it (leases are held until explicit release, and expiry is only a
   freshness marker). Other sessions then wait on ownership rather than on work.
2. **"Stack from main" is actually "stack from the primary checkout's working tree".** `scripts/dev.mjs` resolves
   `ROOT` to the primary checkout, records `git rev-parse --short HEAD` of that checkout when the stack starts, and
   launches the watching dev stack there. It never checks the branch, cleanliness or `origin/main`. `env reset` runs
   `db:migrate` and the seed scripts with `cwd: ROOT`, so reset/seed come from whatever is checked out there.
   Live-walk `claim` compares `stack.sha` with `status.head` — the same primary checkout's `HEAD` — not with a
   verified `origin/main`.
3. **Observed state at analysis (2026-12-30, ~10:51 ET).** Primary checkout on `main`, dirty (AGENTS.md, docs,
   untracked files), `HEAD 212c9495`, `origin/main 23191a34`, `[ahead 16]`; shared stack generation 49 at SHA
   `212c9495`; both leases and all three worktree reservations carried the same identity (`lead`, run
   `2026-12-26-admin-ux-rollout`).
4. **Subagents do not get their own worktree.** DSH's `subagent` tool has no `cwd` parameter; a new subagent
   captures the parent's current working directory. `enter_worktree` only enters worktrees inside DSH's own pool
   (default `.agents/worktrees`), not this repo's pre-existing `C:\Workspace\noname-lane-L*` directories. A lead
   session rooted in `main` that spawns lane subagents therefore spawns them into `main`.
5. **The integration lease is protocol-fenced only.** No mechanism stops any session from editing the primary
   checkout or pushing `origin/main`; shared `owner`/`run` strings do not distinguish sessions.

## 2. Recommended shape

Authority is split across two long-lived host services plus a thin DSH plugin surface. Sessions become clients.

### R1 — Stack keeper service (environment owner)

- One long-lived host process with a fixed identity permanently owns the **environment** lease. Sessions never
  acquire or release it and never run `env start/stop/restart/reset` directly.
- Owns API/edge/client lifecycle, DB reset, migrate and seeding, serialized through a durable request queue.
- Serves only a **clean, dedicated stack checkout at `origin/main`**: fetch, reset/checkout to the full SHA, verify
  branch/cleanliness, record full SHA + generation in `stack.json`, then start. `env reset` runs migrate + seed from
  that same verified checkout after the stack is restarted at that SHA.
- A stack whose SHA is not current `origin/main` (or whose checkout is dirty) is marked stale and cannot satisfy a
  walk claim.
- Singleton lock prevents two instances (two DSH profiles/apps) from both acting as keeper. State is on disk, under
  the primary checkout's `.dsh/` control area.
- Requests: `ensure`, `refresh to origin/main`, `reset+seed` (explicit/destructive), `status`, `wait`. Only one
  mutating request runs at a time; results report SHA, generation and health.

### R2 — Integration coordinator service (main owner)

- One long-lived host process is the **only** integrator and the only holder of the push right for `origin/main`
  (integration authority).
- Any session finishes in its own lane worktree, commits there, runs scoped local checks, then submits a **merge
  request** (branch, worktree, base SHA, requester session, local-check evidence). It never pushes `main`.
- Coordinator queues requests FIFO, rebases each onto current `origin/main`, resolves ordering, and on conflict
  returns the request to its owning session; nobody else resolves another lane's conflicts.
- Required reviews and gates run on the **combined merged tree** in a clean integration checkout before the push;
  only a green result is pushed. The owner's review policy is open (§7); the service must be able to apply whatever
  policy is decided without changing its role.
- After an accepted push, coordinator tells the stack keeper to refresh to the new `origin/main`, then records the
  merge in the coordinator ledger.
- A human/agent "lead" session becomes optional (operator, policy watcher, review dispatcher). Compaction or loss
  of any session does not stall the queue.

### R3 — Sessions and worktrees

- A lane session's working directory is its own reserved worktree; subagents inherit that directory, so a lane
  worker never spawns work into `main`.
- Sessions never write the primary checkout, never reset the DB and never push `origin/main`. They submit requests
  and wait/subscribe for state changes.
- Start a session in the lane directory (the Host chooses the cwd at start) rather than expecting a model tool to
  move it: the subagent tool has no `cwd`, and the repo's manual worktrees are outside the DSH worktree pool.
- Keep the existing reservation registry (cap 3, one worktree = one branch = one active lane, release on
  merge/abandon). Use unique per-session/agent identity in leases, requests and reservations — not a shared
  `lead` string.

### R4 — DSH plugin is the control surface, not the authority

- The plugin registers tools for sessions: e.g. `request_merge`, `coordinator_status`, `coordinator_wait`,
  `stack_request` (`ensure`/`reset+seed`/`status`), `walk_request`. It can notify requesting sessions when their
  request changes state.
- All authority, queue state and locks live in the host services and on disk. The plugin holds none in memory, so
  closing or restarting DSH loses nothing; the plugin reattaches to the services. The stack process itself is
  detached and keeps running.
- If the plugin is mounted in more than one Host instance/profile, the services' singleton locks (not the plugin)
  guarantee one keeper and one coordinator. This matches the existing decision D7 that a DSH plugin may only be a
  thin wrapper over a control layer that is enforceable outside any one session.

### R5 — Walk serialization

- The keeper retains stack ownership and grants a temporary **walk window/lock** to one walker at a time. The walk
  runs on the stack at the exact merged SHA (after the coordinator's push + keeper refresh); evidence, SHA,
  generation and `freshReset` are recorded. A fresh reset stays explicit. The window is a usage lock; ownership
  never moves.

### R6 — Shared stack tradeoff

- The one shared stack always serves `origin/main`. Unmerged work in a session worktree cannot be live-tested on
  it; lanes get scoped checks only, and live verification happens after integration. A live preview of a branch
  would need a second stack/database (or a preview mode) and is rejected for now on this 16 GB host.

## 3. Flow

1. Session works in its lane worktree, commits, runs scoped checks, submits a merge request.
2. Coordinator queues it and rebases onto current `origin/main`; conflicts bounce to the owning session.
3. Coordinator runs the required reviews/gates on the merged result; only green is pushed.
4. `origin/main` moves; coordinator notifies the stack keeper, which fetches and serves the new SHA (restart; reset +
   seed only when required/explicit).
5. A walk is claimed under a walk window/lock on the stack at that SHA; evidence is recorded.
6. Requesting sessions are notified (merged / rejected / conflict / stack ready at SHA / walk result).

## 4. Enforcement — what makes it real rather than convention

- **`origin/main` push right:** the coordinator holds the only credential that may push `main`, or the remote
  rejects `main` pushes that lack the coordinator's approval marker (pre-receive/update hook / branch protection).
  A plugin or protocol alone cannot stop a session with git access; without one of these, "single integrator"
  stays a promise.
- **Stack/DB write:** the keeper is the only holder of the environment lease and the only writer of the stack/DB.
- **Session placement:** only the coordinator/operator service (or a session the owner explicitly places there)
  works in the primary checkout; lane sessions are rooted in worktrees.
- Unique identities make stale or duplicate holders detectable.

## 5. Alternatives considered

| Option | Why not chosen |
|---|---|
| Status quo: session-held leases, handoff on demand | Compaction/death blocks everyone; every session queues on ownership; stack/reset source is an unverified working tree. |
| DSH plugin as the owner/coordinator | Lives with the DSH app/profile and its memory; lost on close/restart or multiple instances; a plugin is not a host daemon. |
| Per-lead or per-session stack/DB/ports | Second source of truth; 16 GB host cannot carry several stacks and databases; ports/browser conflicts. |
| Any session pushes `origin/main` directly after local checks | Concurrent integrators; combined result is untested; `main` can break for everyone. Replaced by a serialized queue with gates on the merged tree. |
| Dedicated stack checkout pinned to `origin/main` vs frozen primary checkout | Chosen: dedicated clean stack checkout at `origin/main`; the primary checkout stays for authoring/integration and is routinely dirty with progress ledgers. Cost: an additional checkout with its own dependencies, managed as host state. |
| Keeping a particular "lead" session alive to hold both leases | Ties authority to session lifetime and context; an optional operator session is fine, but not the owner. |

**Precedent:** Kubernetes controllers and leader-election leases (one desired-state owner, singleton lock, durable
state); Bors/Mergify/GitHub merge queues (serialized integration with gates on the combined result); Git
pre-receive hooks / branch protection (server-side enforcement of who may push a protected branch); process
supervisors (detached stack service).

## 6. What stays unchanged

- One stack, one database, one browser per host; the environment lease still fences the stack from the CLI until
  the keeper replaces that ownership.
- Worktree cap and reservation rules; disjoint lane ownership; reviews remain mandatory and follow
  [REVIEW-POLICY-AND-TEMPLATE](REVIEW-POLICY-AND-TEMPLATE.md).
- The progress/coordinator ledgers and live-walk evidence stay the record of truth.

## 7. Open items (not decided by this document)

- **Review policy and count** — decided 2026-12-30: see [REVIEW-POLICY-AND-TEMPLATE](REVIEW-POLICY-AND-TEMPLATE.md).
  Lane commit: Standards/Architecture (includes the DDD checklist) + Spec; docs-only one reviewer; fixes get a delta
  re-check; the merged tree does not repeat the dual review (combined gates + live walk, plus one integration-delta
  reviewer only when the merge changed code after review). The coordinator service must run this policy.
- **Accepted-residual and duplication tracking** — decided 2026-12-30: see
  [REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md). One register
  (`docs/progress/discoveries.md`), mandatory `D-nnn` row before review close, new duplication fixed by the lane,
  pre-existing duplication scheduled through a theme view and a wave-boundary platform-debt slice, ratchet after
  unification.
- **Status-document and session communication ownership** — decided 2026-12-30: see
  [STATUS-DOC-OWNERSHIP](STATUS-DOC-OWNERSHIP.md). Machine state is authoritative; generated shared views are never
  hand-edited; lane progress travels with the lane branch; only the coordinator writes `main`; sessions request and
  wait through the plugin instead of committing status.
- **Generic DSH plugin** — specification handed to a plugin-creator agent in
  [RFC-GENERIC-DSH-LEAD-PLUGIN](RFC-GENERIC-DSH-LEAD-PLUGIN.md); protocol v1 is the contract the lead service in
  this repo implements.
- Implementation mechanism for the two services (Windows service vs supervised Bun process, naming, state layout,
  request protocol) and the migration/adoption path from the current leases/CLI.
- Which push-enforcement mechanism (credential scoping, remote hook, branch protection) and how it is verified.
- Whether the live walk is delegated to a session under a walk window or automated inside the keeper.
- Test plan for the services (queue serialization, singleton lock, SHA pinning, refusal on dirty/non-main tree,
  queue conflict path).

## 8. Status of this round

- Written: this proposal, [REVIEW-POLICY-AND-TEMPLATE](REVIEW-POLICY-AND-TEMPLATE.md),
  [REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md),
  [STATUS-DOC-OWNERSHIP](STATUS-DOC-OWNERSHIP.md), [RFC-GENERIC-DSH-LEAD-PLUGIN](RFC-GENERIC-DSH-LEAD-PLUGIN.md) and
  a lead progress ledger. No code, config, script, contract, lease, stack or DB was modified by the documentation
  rounds. Evidence above comes from read-only inspection
  (`git status`, `git rev-parse`, `bun run env status --json`) and source reading on 2026-12-30.

## 9. Implementation status (2026-12-30)

- Implemented: `scripts/lead-core.mjs` (durable FIFO request store, terminal states, origin/main checkout checks),
  `scripts/lead.mjs` (protocol v1 CLI: `status`, `request`, `wait`, `cancel`, `serve`, `start`, `ensure`, `stop`,
  `pause`, `resume`, `drain`, `doctor`),
  `.lead/service.json` (identity `lead-service`/`host`, `bun scripts/dev.mjs` stack command, `bun run verify` merge
  gate, auto stack refresh after merge), `bun run lead` entry, tests in `scripts/lead-core.test.mjs`.
- The service owns both leases while running, serves only a clean `main` equal to `origin/main` (fetch + fast-forward
  or refuse), resets/seeds only through that verified checkout with an explicit `{"confirm":true}`, merges a request
  target with a gate on the merged tree and rolls back on gate/push failure, then enqueues a stack refresh.
- Walk flow: `walk_claim` opens one requester-bound window for a set of walk ids (browser tab, fresh-reset flag,
  executor session), calls the existing walk queue under the service identity and pins the stack SHA/generation;
  `walk_complete` is accepted only from the same requester for exactly those ids, records result/evidence and clears
  the window. Expiry (`walkWindowMinutes`, default 30) releases still-claimed entries back to `requested`, marks the
  session expired and regenerates `LIVE-WALKS.md`. `walk_request` queues a requested walk as before.
- Dev CLI shape: `dev.mjs` exposes stack process control (`start`/`ensure`/`restart`/`stop`/`reset`), read-only
  `status`, the worktree reservation pool and `walk request/list/doc`; stack mutations require the environment
  ownership already held by the lead service. Host ownership, reset authority, walk claims and the gated merge/push
  path live only in `bun run lead`.
- Generated co-ordination view: `docs/progress/COORDINATION-STATUS.md` is written by the service (startup, after
  each handled request, on walk-window expiry, on stop) and by `bun run lead status --write-doc`; it reports service,
  host ownership, stack, request queue, walk window, maintenance flag, heartbeat and active lane worktrees.
  `LIVE-WALKS.md` stays generated from the walk queue.
- Self-healing service: requests journal phases (`claimed`/`refreshing`/`running`/`merging`/`gates`/`pushing`); on
  startup the service reconciles `running` requests — a merge whose SHA is already on `origin/main` is completed, an
  unpushed local merge is rolled back to the journaled base and requeued, stack actions are requeued, other
  interrupted kinds fail so the requester retries. `service-state.json` carries pid/startedAt/heartbeatAt/maintenance;
  `pause` stops dispatch, `resume` re-enables, `drain` pauses and waits for the running request to finish.
  `status --requester <session-id>` returns that requester's requests (new session/compaction continuity), and
  `ensure` starts the detached service only if no live pid exists. Service lifecycle supervision is the DSH Host
  plugin's responsibility (RFC §3.1): timer calls `ensure` (auto-start, restart while Host alive, reattach on reload,
  never kill the service on dispose). No OS service is required for the single-DSH-app setup.
- Gate profiles + merge train: `.lead/service.json` defines `gate.profiles.merge` (contracts, workspace typecheck,
  lint/format, migration tests, affected tests via `scripts/gate-affected-tests.mjs`) and `gate.profiles.wave` (full
  `bun run verify` + `bun run build`). A request batch merges ready `merge` requests onto latest `origin/main` in a
  dedicated service-owned gate checkout (`gate.checkout`, own deps installed once via `gate.setup`), runs the merge
  profile once per batch, pushes atomically and binary-splits a failing batch; conflicts bounce to their requester
  before gates run. `wave_gate` runs the wave profile once on `origin/main`; gate evidence is cached by tree SHA +
  profile + config hash. Merge/wave/stack requests are deferred while a walk window is active, and a gate never runs
  during a walk; the single service loop is the one heavy-gate slot. Merge requests carry no full `verify`.
  Structured gate/JUnit failure reporting, the verify wrapper and artifact-path contract are specified in
  [RFC-STRUCTURED-GATE-RESULTS](RFC-STRUCTURED-GATE-RESULTS.md).
- Structured gate results implemented: `scripts/gate-verify.mjs` is the canonical `bun run verify` chain
  (contracts → lint → format → typecheck → test) and writes `LEAD_GATE_RESULT_FILE` JSON with failed step +
  diagnostics; `scripts/run-gate-tests.mjs` (shared `gate-test-runner.mjs` helper) adds Bun's native JUnit
  reporter only when the service sets `LEAD_JUNIT_FILE`; `gate-affected-tests.mjs` honors the same env and
  writes a valid zero-test report for a docs-only diff; `.lead/service.json` marks test/verify steps; the lead
  service allocates per-request/attempt artifact paths under `.dsh/control/lead/logs/...`, parses JUnit with
  `scripts/junit-report.mjs`, and stores compact `failedStep`/`failedTests`/`totals`/`diagnostics`/`logFile`
  fields in gate results and failed request results. Missing/invalid required reports fail closed; plugin
  rendering is a plugin-session follow-up.
- Not implemented here: the generic DSH plugin itself and its lifecycle supervision/`lead_status` requester pass
  (RFC §2.2/§3.1/§5 handed to the creator-permission agent), push-right enforcement (remote hook / scoped
  credential — until then single-integrator is still protocol-fenced), DSH session-cwd routing. Live dev-stack
  verification on this host was not run (starting the service requires `main == origin/main`; the shared checkout
  is ahead and other sessions are active).
